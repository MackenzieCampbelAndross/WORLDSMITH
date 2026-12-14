import { JobError, type JobErrorCode, JOB_ERROR_CODES } from "../shared/errors";
import type { BuildJob, OpsDecision, OpsDecisionProject, SceneVersion } from "../shared/types";

/**
 * Talks to Supabase (RPCs, with the signed-in staff member's JWT and the
 * publishable key) and to the website's /api/admin/jobs routes (which hold the
 * service role server-side and hand back short-lived signed URLs). The desktop
 * app never sees a service-role key.
 */
export interface ApiConfig {
  websiteUrl: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
  workerId: string;
  leaseSeconds: number;
}

export type FetchFn = typeof fetch;

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly code: JobErrorCode | null) {
    super(message);
  }
}

/** Postgres exceptions from the RPCs start with an error code ("LEASE_LOST: ..."). */
/** Decode a JWT's exp claim without verifying it (diagnostic only). */
export function decodeJwtExpiry(token: string): string {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return "malformed-jwt";
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const payload = JSON.parse(json) as { exp?: number; iat?: number; sub?: string; role?: string };
    const now = Math.floor(Date.now() / 1000);
    const exp = payload.exp;
    if (!exp) return `no-exp(sub=${payload.sub ?? "?"})`;
    const delta = exp - now;
    return delta >= 0 ? `valid for ${delta}s (sub=${payload.sub ?? "?"})` : `EXPIRED ${-delta}s ago (sub=${payload.sub ?? "?"})`;
  } catch (e) {
    return `decode-failed: ${(e as Error).message}`;
  }
}

export function codeFromMessage(message: string): JobErrorCode | null {
  const m = /^([A-Z_]+):/.exec(message.trim());
  return m && m[1] in JOB_ERROR_CODES ? (m[1] as JobErrorCode) : null;
}

export class AdminApi {
  private token: string | null = null;

  constructor(private readonly cfg: () => ApiConfig, private readonly fetchFn: FetchFn = fetch) {}

  setAccessToken(token: string | null): void {
    this.token = token;
    console.log(`[api] setAccessToken: ${token ? decodeJwtExpiry(token) : "null (signed out)"}`);
  }

  get signedIn(): boolean {
    return !!this.token;
  }

  private authHeaders(): Record<string, string> {
    if (!this.token) throw new JobError("INTERNAL", "Sign in first.");
    return { Authorization: `Bearer ${this.token}`, apikey: this.cfg().supabasePublishableKey };
  }

  private async call<T>(url: string, init: RequestInit): Promise<T> {
    const method = (init.method ?? "GET").toUpperCase();
    let res: Response;
    try {
      res = await this.fetchFn(url, { ...init, signal: init.signal ?? AbortSignal.timeout(60_000) });
    } catch (err) {
      const e = err as Error;
      console.error(`[api] NETWORK ERROR ${method} ${url}`, { message: e.message, name: e.name, stack: e.stack });
      throw new ApiError(`Network error: ${e.message} (url=${url})`, 0, null);
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!res.ok) {
      const b = (body ?? {}) as { message?: string; errorCode?: string };
      const message = b.message ?? (typeof body === "string" ? body : res.statusText);
      const code = (b.errorCode && b.errorCode in JOB_ERROR_CODES ? (b.errorCode as JobErrorCode) : null) ?? codeFromMessage(message);
      // Decode the JWT's exp (no verification) so we can tell "expired" from "wrong audience".
      const tokenInfo = this.token ? decodeJwtExpiry(this.token) : "no-token";
      console.error(`[api] HTTP ${res.status} ${method} ${url}`, {
        status: res.status,
        code,
        message,
        body: typeof body === "string" ? body.slice(0, 500) : body,
        token: tokenInfo,
      });
      throw new ApiError(`${message} (HTTP ${res.status}, url=${url}, token=${tokenInfo})`, res.status, code);
    }
    return body as T;
  }

  rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const base = this.cfg().supabaseUrl.replace(/\/$/, "");
    return this.call<T>(`${base}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { ...this.authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
  }

  private rest<T>(pathAndQuery: string): Promise<T> {
    const base = this.cfg().supabaseUrl.replace(/\/$/, "");
    return this.call<T>(`${base}/rest/v1/${pathAndQuery}`, { headers: this.authHeaders() });
  }

  private siteHeaders(json = false): Record<string, string> {
    if (!this.token) throw new JobError("INTERNAL", "Sign in first.");
    return json
      ? { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" }
      : { Authorization: `Bearer ${this.token}` };
  }

  private site<T>(path: string, body: unknown): Promise<T> {
    const base = this.cfg().websiteUrl.replace(/\/$/, "");
    return this.call<T>(`${base}${path}`, {
      method: "POST",
      headers: this.siteHeaders(true),
      body: JSON.stringify(body),
    });
  }

  /** GET on the website; the signed-in staff member's JWT is the only credential. */
  private siteGet<T>(path: string): Promise<T> {
    const base = this.cfg().websiteUrl.replace(/\/$/, "");
    return this.call<T>(`${base}${path}`, {
      headers: this.siteHeaders(false),
    });
  }

  /** Role of the signed-in user; resolved server-side by the website's staff check. */
  async myRole(_userId: string): Promise<string | null> {
    const res = await this.siteGet<{ role?: string | null; isStaff?: boolean }>("/api/ops/session");
    return res.role ?? null;
  }

  async listJobs(): Promise<BuildJob[]> {
    const res = await this.siteGet<{ jobs?: BuildJob[] }>("/api/admin/jobs");
    return res.jobs ?? [];
  }

  async sceneVersions(projectId: string): Promise<SceneVersion[]> {
    const res = await this.siteGet<{ scenes?: SceneVersion[] }>(
      `/api/admin/jobs?projectId=${encodeURIComponent(projectId)}&scenes=1`,
    );
    return res.scenes ?? [];
  }

  async claimNext(renderer: "threejs" | "ue5" | null = "threejs", jobId?: string): Promise<BuildJob | null> {
    const { workerId, leaseSeconds } = this.cfg();
    const res = await this.site<{ job?: BuildJob | null }>("/api/admin/jobs/claim", {
      workerId,
      leaseSeconds,
      renderer,
      ...(jobId ? { jobId } : {}),
    });
    return res.job ?? null;
  }

  async cancelJob(jobId: string): Promise<BuildJob> {
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/cancel`, {});
    return res.job;
  }

  async pauseJob(jobId: string): Promise<BuildJob> {
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/pause`, {});
    return res.job;
  }

  async resumeJob(jobId: string): Promise<BuildJob> {
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/resume`, {});
    return res.job;
  }

  async setJobPriority(jobId: string, priority: number): Promise<BuildJob> {
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/priority`, { priority });
    return res.job;
  }

  async advance(jobId: string, status: string, progress: number, message: string): Promise<BuildJob> {
    const { workerId, leaseSeconds } = this.cfg();
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/advance`, {
      workerId,
      status,
      progress: Math.round(progress),
      message: message.slice(0, 500),
      leaseSeconds,
    });
    return res.job;
  }

  async fail(jobId: string, code: JobErrorCode, detail: Record<string, unknown>): Promise<BuildJob> {
    const res = await this.site<{ job: BuildJob }>(`/api/admin/jobs/${encodeURIComponent(jobId)}/fail`, {
      workerId: this.cfg().workerId,
      code,
      detail,
    });
    return res.job;
  }

  async complete(args: {
    jobId: string;
    sceneVersionId: string;
    paths: Record<string, string>;
    validationReport: Record<string, unknown>;
    sceneSpecVersion: string | null;
    quality: Record<string, unknown>;
    ue5Delivery?: string | null;
  }): Promise<SceneVersion> {
    const res = await this.site<{ sceneVersion: SceneVersion }>(
      `/api/admin/jobs/${encodeURIComponent(args.jobId)}/complete`,
      {
        workerId: this.cfg().workerId,
        sceneVersionId: args.sceneVersionId,
        paths: args.paths,
        validationReport: args.validationReport,
        sceneSpecVersion: args.sceneSpecVersion,
        quality: args.quality,
        ue5Delivery: args.ue5Delivery ?? null,
      },
    );
    return res.sceneVersion;
  }

  sources(jobId: string): Promise<{
    payload: {
      files?: Array<{ name: string; signedUrl: string }>;
      project?: Record<string, unknown>;
      interiorOverrides?: Record<string, unknown> | null;
    };
  }> {
    return this.site(`/api/admin/jobs/${jobId}/sources`, { workerId: this.cfg().workerId });
  }

  uploadUrls(jobId: string, sceneVersionId: string, files: string[]): Promise<{ uploads: Record<string, { signedUrl: string; path: string }> }> {
    return this.site(`/api/admin/jobs/${jobId}/upload-urls`, { workerId: this.cfg().workerId, sceneVersionId, files });
  }

  mirror(jobId: string): Promise<unknown> {
    return this.site(`/api/admin/jobs/${jobId}/mirror`, {});
  }

  publish(projectId: string, sceneVersionId: string, overrideReason: string | null): Promise<unknown> {
    return this.site(`/api/ops/projects/${projectId}/publish`, {
      action: "publish",
      sceneVersionId,
      overrideReason: overrideReason || undefined,
    });
  }

  /** Projects that wait for a founder decision: pending review and failed builds. */
  async decisionQueue(): Promise<OpsDecisionProject[]> {
    const body = await this.siteGet<{ projects?: OpsDecisionProject[] }>("/api/ops/projects");
    return body.projects ?? [];
  }

  /** The website's own approval endpoint; it stamps the scale the worker builds at. */
  decide(projectId: string, decision: OpsDecision): Promise<Record<string, unknown>> {
    return this.site(`/api/ops/projects/${encodeURIComponent(projectId)}/decision`, decision);
  }

  async desktopVersionPolicy(): Promise<{ minimumVersion: string; latestVersion?: string; downloadUrl?: string }> {
    const base = this.cfg().websiteUrl.replace(/\/$/, "");
    return this.call(`${base}/api/admin/desktop-version`, { method: "GET" });
  }

  /** PUT a file to a Supabase signed upload URL (never upserts). */
  async putSigned(signedUrl: string, bytes: Uint8Array, contentType: string): Promise<"uploaded" | "exists"> {
    let res: Response;
    try {
      res = await this.fetchFn(signedUrl, {
        method: "PUT",
        headers: { "Content-Type": contentType, "x-upsert": "false" },
        body: bytes,
        signal: AbortSignal.timeout(10 * 60_000),
      });
    } catch (err) {
      throw new ApiError(`Network error: ${(err as Error).message}`, 0, "UPLOAD_FAILED");
    }
    if (res.ok) return "uploaded";
    const text = await res.text();
    // Storage answers 400/409 "Duplicate"/"already exists" when the object is there.
    if ((res.status === 409 || res.status === 400) && /duplicate|already exists/i.test(text)) return "exists";
    throw new ApiError(`Upload failed (${res.status}): ${text.slice(0, 200)}`, res.status, "UPLOAD_FAILED");
  }

  async download(url: string): Promise<Uint8Array> {
    const res = await this.fetchFn(url, { signal: AbortSignal.timeout(10 * 60_000) }).catch((err: Error) => {
      throw new JobError("SOURCE_DOWNLOAD_FAILED", `Download failed: ${err.message}`);
    });
    if (!res.ok) throw new JobError("SOURCE_DOWNLOAD_FAILED", `Download failed (${res.status}).`);
    return new Uint8Array(await res.arrayBuffer());
  }
}
