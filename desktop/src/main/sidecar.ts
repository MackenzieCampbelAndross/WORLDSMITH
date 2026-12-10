import { spawn, type ChildProcess } from "node:child_process";
import { JobError, type JobErrorCode, JOB_ERROR_CODES } from "../shared/errors";
import { track } from "./processes";

/**
 * Client for floor_plan_reconstruction/sidecar.py: newline-delimited JSON over
 * the child's stdin/stdout. No port is opened, so nothing else on the machine
 * can drive the engine. The sidecar is a separate Python process; if it dies
 * it is restarted on the next request and in-flight requests fail with
 * RENDERER_FAILED-style INTERNAL errors rather than hanging.
 */
export interface SidecarProgress {
  stage: string;
  label: string;
  progress: number;
  message: string;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (p: SidecarProgress) => void;
  resetIdle?: () => void;
}

export type SpawnFn = (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcess;

export interface SidecarOptions {
  python: string;
  engineDir: string;
  onLog?: (line: string) => void;
  spawnFn?: SpawnFn;
  readyTimeoutMs?: number;
  /** Idle timeout: if the sidecar emits no progress/result for this long, the request fails. Default 90000. */
  requestIdleTimeoutMs?: number;
  /** How many times to retry a request that timed out (dropped line). Default 1. */
  requestRetries?: number;
}

export class Sidecar {
  private child: ChildProcess | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<string, Pending>();
  private nextId = 1;
  private buffer = "";

  constructor(private readonly opts: SidecarOptions) {}

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && !this.child.killed;
  }

  start(): Promise<void> {
    if (this.ready && this.running) return this.ready;
    const spawnFn: SpawnFn =
      this.opts.spawnFn ?? ((cmd, args, o) => spawn(cmd, args, { ...o, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }));
    const child = track(
      spawnFn(this.opts.python, ["-u", "sidecar.py"], {
        cwd: this.opts.engineDir,
        env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
      }),
    );
    this.child = child;
    this.buffer = "";
    this.ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new JobError("INTERNAL", "Engine sidecar did not start in time."));
        child.kill();
      }, this.opts.readyTimeoutMs ?? 60_000);
      const onReady = () => {
        clearTimeout(timer);
        resolve();
      };
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(new JobError("INTERNAL", `Could not start the engine sidecar: ${err.message}`));
      });
      this.onReadyOnce = onReady;
    });
    child.stdout?.on("data", (chunk: Buffer) => this.feed(chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split(/\r?\n/)) if (line) this.opts.onLog?.(line);
    });
    child.once("exit", (code) => {
      const err = new JobError("INTERNAL", `Engine sidecar exited (code ${code}).`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      if (this.child === child) {
        this.child = null;
        this.ready = null;
      }
    });
    return this.ready;
  }

  private onReadyOnce: (() => void) | null = null;

  private feed(text: string): void {
    this.buffer += text;
    const lines = this.buffer.split("\n");
    this.buffer = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line);
      } catch {
        this.opts.onLog?.(`[sidecar stdout] ${line}`);
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: Record<string, unknown>): void {
    if (msg.event === "ready") {
      this.onReadyOnce?.();
      this.onReadyOnce = null;
      return;
    }
    const id = msg.id == null ? "" : String(msg.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    if (msg.event === "progress") {
      pending.onProgress?.({
        stage: String(msg.stage ?? ""),
        label: String(msg.label ?? ""),
        progress: Number(msg.progress ?? 0),
        message: String(msg.message ?? ""),
      });
      return;
    }
    this.pending.delete(id);
    if (msg.event === "result") pending.resolve(msg.result);
    else {
      const code = String(msg.error_code ?? "INTERNAL");
      const known = (code in JOB_ERROR_CODES ? code : "INTERNAL") as JobErrorCode;
      pending.reject(new JobError(known, String(msg.message ?? "Engine error"), (msg.detail as Record<string, unknown>) ?? {}));
    }
  }

  async request<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    onProgress?: (p: SidecarProgress) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    const idleMs = this.opts.requestIdleTimeoutMs ?? 180_000;
    const retries = this.opts.requestRetries ?? 1;
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw new JobError("INTERNAL", "Build cancelled by the operator.");
      try {
        return await this.requestOnce<T>(method, params, onProgress, signal, idleMs);
      } catch (err) {
        lastErr = err as Error;
        const isTimeout = err instanceof JobError && /did not respond/i.test(err.message);
        if (signal?.aborted || !isTimeout || attempt === retries) throw err;
        // Reset the sidecar for the retry: kill it and wait for the exit handler to clear state.
        try { this.child?.kill(); } catch { /* ignore */ }
        await new Promise<void>((r) => setTimeout(r, 250));
      }
    }
    throw lastErr ?? new JobError("INTERNAL", "Engine request failed.");
  }

  private requestOnce<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    onProgress: ((p: SidecarProgress) => void) | undefined,
    signal: AbortSignal | undefined,
    idleMs: number,
  ): Promise<T> {
    return new Promise<T>((outerResolve, outerReject) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
      const succeed = (v: unknown) => {
        if (settled) return;
        settled = true;
        clearTimer();
        if (abortHandler) signal?.removeEventListener("abort", abortHandler);
        outerResolve(v as T);
      };
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        clearTimer();
        if (abortHandler) signal?.removeEventListener("abort", abortHandler);
        outerReject(e);
      };
      let abortHandler: (() => void) | null = (signal?.aborted)
        ? () => fail(new JobError("INTERNAL", "Build cancelled by the operator."))
        : null;
      if (signal?.aborted) {
        fail(new JobError("INTERNAL", "Build cancelled by the operator."));
        return;
      }
      abortHandler = () => {
        try { this.child?.kill(); } catch { /* ignore */ }
        fail(new JobError("INTERNAL", "Build cancelled by the operator."));
      };
      signal?.addEventListener("abort", abortHandler, { once: true });

      this.start()
        .then(() => {
          if (settled) return;
          const child = this.child;
          if (!child?.stdin) {
            fail(new JobError("INTERNAL", "Engine sidecar is not running."));
            return;
          }
          const id = String(this.nextId++);
          const resetTimer = () => {
            clearTimer();
            timer = setTimeout(() => {
              if (this.pending.has(id)) {
                this.pending.delete(id);
                try { child.kill(); } catch { /* ignore */ }
                fail(new JobError("INTERNAL", `Engine sidecar did not respond within ${idleMs}ms (no progress).`));
              }
            }, idleMs);
          };
          const wrappedProgress = (p: SidecarProgress) => {
            onProgress?.(p);
            resetTimer();
          };
          this.pending.set(id, {
            resolve: succeed,
            reject: fail,
            onProgress: wrappedProgress,
            resetIdle: resetTimer,
          });
          resetTimer();
          try {
            child.stdin.write(JSON.stringify({ id, method, params }) + "\n", (err) => {
              if (err && !settled) {
                this.pending.delete(id);
                fail(new JobError("INTERNAL", `Failed to write to engine sidecar: ${err.message}`));
              }
            });
          } catch (err) {
            this.pending.delete(id);
            fail(err as Error);
          }
        })
        .catch((err) => {
          if (!settled) fail(err as Error);
        });
    });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 10_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.stdin?.write(JSON.stringify({ id: "bye", method: "shutdown" }) + "\n");
        child.stdin?.end();
      } catch {
        child.kill();
      }
    });
  }
}
