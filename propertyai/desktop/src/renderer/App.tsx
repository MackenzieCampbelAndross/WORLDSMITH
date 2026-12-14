import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BuildJob, LogLine, OpsDecisionProject, QualityResult, SceneVersion, Settings } from "../shared/types";
import type { UpdateStatus, VersionCheck } from "../preload/api";
import { publishState } from "./quality";
import { supabaseFor } from "./supabase";

type View = "jobs" | "decisions" | "settings" | "log";
const bridge = () => window.creston;

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [session, setSession] = useState<{ email: string; role: string } | null>(null);
  const [view, setView] = useState<View>("jobs");
  const [autoBuildSignal, setAutoBuildSignal] = useState(0);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);

  useEffect(() => {
    void bridge().settings.get().then(setSettings);
    void bridge().logs.get().then(setLogs);
    const offLog = bridge().on("log", (l) => setLogs((prev) => [...prev.slice(-999), l as LogLine]));
    const offUpdate = bridge().on("update", (u) => setUpdate(u as UpdateStatus));
    return () => {
      offLog();
      offUpdate();
    };
  }, []);

  const sb = settings ? supabaseFor(settings.supabaseUrl, settings.supabasePublishableKey) : null;

  // Keep the main process's access token in sync with Supabase, including
  // silent token refreshes. The subscription must live for the whole app
  // lifetime (not only while the sign-in screen is mounted), otherwise the
  // main process keeps using a stale JWT until it expires.
  useEffect(() => {
    if (!sb) return;
    let cancelled = false;
    const sync = (s: { access_token: string; user: { id: string; email?: string } } | null) => {
      if (cancelled) return;
      if (s) void bridge().auth.session({ accessToken: s.access_token, userId: s.user.id });
      else void bridge().auth.session(null);
    };
    void sb.auth.getSession().then(({ data }) => sync(data.session as any));
    const { data } = sb.auth.onAuthStateChange((_event, s) => {
      sync(s as any);
      if (!s) setSession(null);
    });
    return () => {
      cancelled = true;
      data.subscription.unsubscribe();
    };
  }, [sb]);

  if (!settings) return <main>Loading…</main>;

  return (
    <div className="shell">
      <nav>
        <strong style={{ marginBottom: 12 }}>Creston Admin</strong>
        {(["jobs", "decisions", "log", "settings"] as View[]).map((v) => (
          <button key={v} className={view === v ? "active" : ""} onClick={() => setView(v)}>
            {v === "jobs" ? "Jobs" : v === "decisions" ? "Decisions" : v === "log" ? "Progress log" : "Settings"}
          </button>
        ))}
        <div style={{ marginTop: "auto", fontSize: 12, opacity: 0.8 }}>
          {session ? `${session.email} (${session.role})` : "Signed out"}
          {session && sb && (
            <button
              onClick={async () => {
                await sb.auth.signOut();
                await bridge().auth.session(null);
                setSession(null);
              }}
            >
              Sign out
            </button>
          )}
        </div>
      </nav>
      <main>
        {update?.blocked && (
          <div className="banner bad">
            {update.message} {update.downloadUrl && <a href={update.downloadUrl}>Download</a>}
          </div>
        )}
        {view === "settings" ? (
          <SettingsView settings={settings} onSaved={setSettings} />
        ) : !sb ? (
          <div className="panel">Set the Supabase URL and publishable key in Settings first.</div>
        ) : !session ? (
          <SignIn sb={sb} onSignedIn={setSession} />
        ) : view === "jobs" ? (
          <JobsView blocked={!!update?.blocked} logs={logs} autoBuildSignal={autoBuildSignal} />
        ) : view === "decisions" ? (
          <DecisionsView
            onApprovedAndBuild={() => {
              setAutoBuildSignal((n) => n + 1);
              setView("jobs");
            }}
          />
        ) : (
          <LogView logs={logs} />
        )}
      </main>
    </div>
  );
}

function SignIn({ sb, onSignedIn }: { sb: NonNullable<ReturnType<typeof supabaseFor>>; onSignedIn: (s: { email: string; role: string }) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const adopt = useCallback(
    async (s: { access_token: string; user: { id: string; email?: string } } | null) => {
      if (!s) return;
      const res = await bridge().auth.session({ accessToken: s.access_token, userId: s.user.id });
      if (!res.ok || !res.role) {
        await sb.auth.signOut();
        setError(res.message ?? "Not an admin account.");
        return;
      }
      onSignedIn({ email: s.user.email ?? "", role: res.role });
    },
    [sb, onSignedIn],
  );

  useEffect(() => {
    void sb.auth.getSession().then(({ data }) => adopt(data.session));
    return undefined;
  }, [sb, adopt]);

  return (
    <div className="panel" style={{ maxWidth: 380 }}>
      <h2>Staff sign in</h2>
      <label>Email</label>
      <input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
      <label>Password</label>
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
      {error && <p className="problems">{error}</p>}
      <p>
        <button
          className="primary"
          onClick={async () => {
            setError(null);
            const { data, error: err } = await sb.auth.signInWithPassword({ email, password });
            if (err) setError(err.message);
            else await adopt(data.session);
          }}
        >
          Sign in
        </button>
      </p>
    </div>
  );
}

function statusPill(status: string) {
  const cls = status === "ready" ? "ok" : status === "failed" ? "bad" : status === "queued" ? "" : "warn";
  return <span className={`pill ${cls}`}>{status}</span>;
}

function JobsView({ blocked, logs, autoBuildSignal }: { blocked: boolean; logs: LogLine[]; autoBuildSignal: number }) {
  const [jobs, setJobs] = useState<BuildJob[]>([]);
  const [selected, setSelected] = useState<BuildJob | null>(null);
  const [building, setBuilding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setJobs(await bridge().jobs.list());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  const lastSignal = useRef(0);
  const runNextBuild = useCallback(async (renderer: "threejs" | "ue5" = "threejs") => {
    if (blocked) return;
    setBuilding(true);
    setMessage(null);
    const res = await bridge().build.next(renderer);
    setBuilding(false);
    setMessage(
      res.ok
        ? res.outcome
          ? renderer === "ue5"
            ? `Built a UE5 premium scene version for ${res.outcome.projectId}.`
            : `Built scene version for ${res.outcome.projectId}. Quality gate ${res.outcome.quality.passed ? "passed" : "failed"}.`
          : (res.message ?? (renderer === "ue5" ? "No premium jobs are waiting." : "Nothing to build."))
        : `${res.code}: ${res.message}`,
    );
    void refresh();
  }, [blocked, refresh]);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 15_000);
    const off = bridge().on("job", () => void refresh());
    return () => {
      clearInterval(t);
      off();
    };
  }, [refresh]);
  useEffect(() => {
    if (autoBuildSignal > lastSignal.current) {
      lastSignal.current = autoBuildSignal;
      void runNextBuild("threejs");
    }
  }, [autoBuildSignal, runNextBuild]);

  return (
    <>
      <div className="panel">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <h2 style={{ margin: 0, flex: 1 }}>Build queue</h2>
          <button
            className="primary"
            disabled={building || blocked}
            onClick={() => void runNextBuild("threejs")}
          >
            {building ? "Building…" : "Claim and build next"}
          </button>
          <button
            disabled={building || blocked}
            title="Claims the next approved UE5 premium job. Needs the pinned Unreal Engine on this machine."
            onClick={() => void runNextBuild("ue5")}
          >
            Build next premium (UE5)
          </button>
          {building && <button onClick={() => bridge().build.cancel()}>Cancel</button>}
        </div>
        {message && <p>{message}</p>}
        {error && <p className="problems">{error}</p>}
        <table>
          <thead>
            <tr>
              <th>Project</th><th>Status</th><th>Progress</th><th>Attempts</th><th>Drawing</th><th>Error</th><th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id} className={selected?.id === j.id ? "sel" : ""} onClick={() => setSelected(j)} style={{ cursor: "pointer" }}>
                <td>{j.project?.name ?? j.project_id.slice(0, 8)}</td>
                <td>{statusPill(j.status)}</td>
                <td>{j.progress}%</td>
                <td>{j.attempts}/{j.max_attempts}</td>
                <td>v{j.drawing_version}</td>
                <td>{j.error_code ?? ""}</td>
                <td>{new Date(j.updated_at).toLocaleString()}</td>
              </tr>
            ))}
            {!jobs.length && (
              <tr><td colSpan={7}>No build jobs yet. Approving a project on the website enqueues one.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {selected && <ProjectDetail job={selected} logs={logs.filter((l) => l.jobId === selected.id)} />}
    </>
  );
}

function DecisionsView({ onApprovedAndBuild }: { onApprovedAndBuild: () => void }) {
  const [rows, setRows] = useState<OpsDecisionProject[]>([]);
  const [selected, setSelected] = useState<OpsDecisionProject | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const all = await bridge().decisions.queue();
      setRows(all.filter((p) => p.workflowState === "PENDING_REVIEW" || p.workflowState === "FAILED"));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  return (
    <>
      <div className="panel">
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <h2 style={{ margin: 0, flex: 1 }}>Decisions</h2>
          <button onClick={() => void refresh()}>Refresh</button>
        </div>
        <p style={{ fontSize: 13, color: "var(--muted)" }}>
          Client submissions arrive here by themselves. Confirm the scale, approve, and the build queue takes it.
        </p>
        {error && <p className="problems">{error}</p>}
        <table>
          <thead>
            <tr>
              <th>Project</th><th>Client</th><th>State</th><th>Dimensions</th><th>Drawings</th><th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr
                key={p.id}
                className={selected?.id === p.id ? "sel" : ""}
                style={{ cursor: "pointer" }}
                onClick={() => setSelected(p)}
              >
                <td>{p.name}</td>
                <td>{p.owner?.companyName || p.owner?.email || "—"}</td>
                <td>
                  {p.workflowState === "FAILED" ? (
                    <span className="pill bad">failed build</span>
                  ) : (
                    <span className="pill warn">pending review</span>
                  )}
                </td>
                <td>
                  {p.planWidthMeters && p.planLengthMeters
                    ? `${p.planWidthMeters} × ${p.planLengthMeters} m`
                    : "not measured"}
                </td>
                <td>{p.sourceFileCount === 1 ? "1 file" : `${p.sourceFileCount} files`}</td>
                <td>{p.updatedAt ? new Date(p.updatedAt).toLocaleString() : ""}</td>
              </tr>
            ))}
            {!rows.length && (
              <tr><td colSpan={6}>Nothing is waiting for a decision.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {selected && <DecideForm project={selected} onDecided={refresh} onApprovedAndBuild={onApprovedAndBuild} />}
    </>
  );
}

function DecideForm({
  project,
  onDecided,
  onApprovedAndBuild,
}: {
  project: OpsDecisionProject;
  onDecided: () => void;
  onApprovedAndBuild: () => void;
}) {
  const [width, setWidth] = useState(project.planWidthMeters ? String(project.planWidthMeters) : "");
  const [length, setLength] = useState(project.planLengthMeters ? String(project.planLengthMeters) : "");
  const [floors, setFloors] = useState(String(project.floors ?? 1));
  const [floorHeight, setFloorHeight] = useState(
    project.ops?.approvedFloorToFloorMeters ? String(project.ops.approvedFloorToFloorMeters) : "",
  );
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const widthM = width.trim() ? Number(width) : null;
  const lengthM = length.trim() ? Number(length) : null;
  const floorsN = Number(floors);
  const floorHeightM = floorHeight.trim() ? Number(floorHeight) : null;
  // The endpoint refuses out-of-range values, so refuse them here first.
  const problems: string[] = [];
  if (widthM !== null && (!Number.isFinite(widthM) || widthM < 2 || widthM > 100)) {
    problems.push("Width must be between 2 and 100 m, or empty to keep the client's figure.");
  }
  if (lengthM !== null && (!Number.isFinite(lengthM) || lengthM < 2 || lengthM > 100)) {
    problems.push("Length must be between 2 and 100 m, or empty to keep the client's figure.");
  }
  if (!Number.isInteger(floorsN) || floorsN < 1 || floorsN > 5) {
    problems.push("Floors must be a whole number from 1 to 5.");
  }
  if (floorHeightM !== null && (!Number.isFinite(floorHeightM) || floorHeightM < 2.2 || floorHeightM > 6)) {
    problems.push("Storey height must be between 2.2 and 6 m, or empty for the engine default.");
  }

  return (
    <div className="panel">
      <h3>{project.name}</h3>
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        Confirm the outer scale the worker builds at. Empty width and length keep the client's figures.
      </p>
      <div className="grid2">
        <div>
          <label>Outer width (m)</label>
          <input type="number" step="0.1" value={width} onChange={(e) => setWidth(e.target.value)} placeholder="Auto / PDF" />
        </div>
        <div>
          <label>Outer length (m)</label>
          <input type="number" step="0.1" value={length} onChange={(e) => setLength(e.target.value)} placeholder="Auto / PDF" />
        </div>
        <div>
          <label>Floors</label>
          <input type="number" min={1} max={5} value={floors} onChange={(e) => setFloors(e.target.value)} />
        </div>
        <div>
          <label>Storey height (m)</label>
          <input type="number" step="0.05" min={2.2} max={6} value={floorHeight} onChange={(e) => setFloorHeight(e.target.value)} placeholder="Engine default" />
        </div>
      </div>
      <label>Review note (stored on the project)</label>
      <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional note for the worker run" />
      {problems.length > 0 && (
        <ul className="problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <p style={{ display: "flex", gap: 8 }}>
        {(
          [
            { buildNow: true, label: "Approve & build now", primary: true },
            { buildNow: false, label: "Approve & queue", primary: false },
          ] as const
        ).map((btn) => (
          <button
            key={btn.label}
            className={btn.primary ? "primary" : undefined}
            disabled={busy || problems.length > 0}
            onClick={async () => {
              setBusy(true);
              setResult(null);
              const res = await bridge().decisions.approve({
                projectId: project.id,
                decision: {
                  action: "approve",
                  planWidthMeters: widthM,
                  planLengthMeters: lengthM,
                  floors: floorsN,
                  floorToFloorMeters: floorHeightM,
                  notes: notes.trim(),
                  forceRequeue: project.workflowState === "FAILED",
                },
              });
              setBusy(false);
              if (!res.ok) {
                setResult(res.message ?? "The approval was refused.");
                return;
              }
              const jobId = res.result?.buildJobId;
              setResult(
                typeof jobId === "string"
                  ? `Approved. Build job ${jobId} is queued.`
                  : "Approved. The project is queued; click Claim and build next in Jobs.",
              );
              onDecided();
              if (btn.buildNow) onApprovedAndBuild();
            }}
          >
            {busy ? "Approving…" : btn.label}
          </button>
        ))}
      </p>
      {result && <p>{result}</p>}
    </div>
  );
}

function ProjectDetail({ job, logs }: { job: BuildJob; logs: LogLine[] }) {
  const [versions, setVersions] = useState<SceneVersion[]>([]);
  const load = useCallback(() => bridge().scenes.list(job.project_id).then(setVersions), [job.project_id]);
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="panel">
      <h3>{job.project?.name ?? job.project_id}</h3>
      <p style={{ color: "var(--muted)", fontSize: 13 }}>
        Job {job.id} · {job.renderer} · drawing v{job.drawing_version} · locked by {job.locked_by ?? "nobody"}
      </p>
      {job.error_code && (
        <div className="banner bad">
          {job.error_code}: {String((job.error_detail as { message?: string } | null)?.message ?? "")}
        </div>
      )}
      <h4>Scene versions</h4>
      {versions.length === 0 && <p>No scene versions yet.</p>}
      {versions.map((v) => (
        <SceneVersionCard key={v.id} scene={v} onPublished={load} />
      ))}
      {logs.length > 0 && (
        <>
          <h4>This job's log</h4>
          <LogView logs={logs} />
        </>
      )}
    </div>
  );
}

function SceneVersionCard({ scene, onPublished }: { scene: SceneVersion; onPublished: () => void }) {
  const [reason, setReason] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const quality = scene.quality as QualityResult;
  const state = useMemo(() => publishState(scene, reason), [scene, reason]);
  return (
    <div className="panel" style={{ background: "#fbfaf8" }}>
      <strong>Version {scene.version}</strong> {statusPill(scene.status)} <span className="pill">{scene.renderer}</span>{" "}
      {quality?.checks && (quality.passed ? <span className="pill ok">quality passed</span> : <span className="pill bad">quality failed</span>)}
      <p style={{ fontSize: 13, color: "var(--muted)" }}>
        Lighting {quality?.lighting_preset ?? "?"} · materials {quality?.material_pack ?? "?"} · tier {quality?.quality_tier ?? "?"}
      </p>
      {quality?.checks && (
        <table>
          <thead>
            <tr><th>Check</th><th>Result</th><th>Value</th><th>Limit</th><th>How</th></tr>
          </thead>
          <tbody>
            {quality.checks.map((c) => (
              <tr key={c.id}>
                <td>{c.label}{c.mandatory ? "" : " (advisory)"}</td>
                <td>{c.passed ? <span className="pill ok">pass</span> : <span className="pill bad">fail</span>}</td>
                <td>{fmt(c.value)}</td>
                <td>{fmt(c.threshold)}</td>
                <td>{c.automated}{c.reason ? ` · ${c.reason}` : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {scene.quality_override && <p className="problems">Published with override: {String(scene.quality_override.reason ?? "")}</p>}
      {scene.status === "candidate" && (
        <>
          {state.needsOverride && (
            <>
              <label>Override reason (stored on the scene version)</label>
              <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            </>
          )}
          <p style={{ fontSize: 13 }}>{state.hint}</p>
          <button
            className="primary"
            disabled={!state.enabled}
            onClick={async () => {
              const res = await bridge().publish({
                projectId: scene.project_id,
                sceneVersionId: scene.id,
                overrideReason: state.needsOverride ? reason.trim() : null,
              });
              setResult(res.ok ? "Published. The client viewer now loads this version." : `Publish refused: ${res.message}`);
              onPublished();
            }}
          >
            Publish to client
          </button>
          {result && <p>{result}</p>}
        </>
      )}
    </div>
  );
}

function fmt(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(3);
  if (typeof v === "object") return JSON.stringify(v).slice(0, 80);
  return String(v);
}

function LogView({ logs }: { logs: LogLine[] }) {
  return (
    <div className="log">
      {logs.slice(-500).map((l, i) => (
        <div key={i} className={l.level}>
          {l.at.slice(11, 19)} {l.jobId ? `[${l.jobId.slice(0, 8)}] ` : ""}
          {l.message}
        </div>
      ))}
      {!logs.length && <div>No log lines yet.</div>}
    </div>
  );
}

function SettingsView({ settings, onSaved }: { settings: Settings; onSaved: (s: Settings) => void }) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [problems, setProblems] = useState<string[]>([]);
  const [checks, setChecks] = useState<{ blender: VersionCheck; ue5: VersionCheck } | null>(null);
  const [ping, setPing] = useState<string | null>(null);
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setDraft({ ...draft, [k]: v });
  const field = (k: keyof Settings, label: string, type = "text") => (
    <>
      <label>{label}</label>
      <input type={type} value={String(draft[k] ?? "")} onChange={(e) => set(k, (type === "number" ? Number(e.target.value) : e.target.value) as never)} />
    </>
  );
  return (
    <div className="panel">
      <h2>Settings</h2>
      <div className="grid2">
        <div>
          {field("websiteUrl", "Website URL")}
          {field("supabaseUrl", "Supabase URL")}
          {field("supabasePublishableKey", "Supabase publishable key (never the service-role key)")}
          {field("workerId", "Worker id")}
          {field("leaseSeconds", "Lease (seconds)", "number")}
          <label>Lighting preset</label>
          <select value={draft.lightingPreset} onChange={(e) => set("lightingPreset", e.target.value as Settings["lightingPreset"])}>
            {["daylight", "overcast", "dusk", "evening"].map((p) => <option key={p}>{p}</option>)}
          </select>
          {field("materialPack", "Material pack")}
          <label>Quality tier</label>
          <select value={draft.qualityTier} onChange={(e) => set("qualityTier", e.target.value as Settings["qualityTier"])}>
            {["draft", "standard", "premium"].map((p) => <option key={p}>{p}</option>)}
          </select>
        </div>
        <div>
          {field("engineDir", "Engine folder (floor_plan_reconstruction)")}
          {field("pythonExecutable", "Python executable")}
          {field("workDir", "Work folder")}
          <label>Blender executable</label>
          <input value={draft.blender.executable} onChange={(e) => set("blender", { ...draft.blender, executable: e.target.value })} />
          <label>Blender pinned version</label>
          <input value={draft.blender.version} onChange={(e) => set("blender", { ...draft.blender, version: e.target.value })} />
          <label>UE5 UnrealEditor-Cmd executable (optional, premium)</label>
          <input value={draft.ue5.executable} onChange={(e) => set("ue5", { ...draft.ue5, executable: e.target.value })} />
          <label>UE5 pinned version</label>
          <input value={draft.ue5.version} onChange={(e) => set("ue5", { ...draft.ue5, version: e.target.value })} />
          <label>UE5 project template</label>
          <input value={draft.ue5.projectTemplate} onChange={(e) => set("ue5", { ...draft.ue5, projectTemplate: e.target.value })} />
        </div>
      </div>
      {problems.length > 0 && <ul className="problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <p style={{ display: "flex", gap: 8 }}>
        <button
          className="primary"
          onClick={async () => {
            const res = await bridge().settings.save(draft);
            setProblems(res);
            if (!res.length) onSaved(draft);
          }}
        >
          Save
        </button>
        <button onClick={async () => setChecks(await bridge().renderers.check())}>Check Blender / UE5 versions</button>
        <button
          onClick={async () => {
            try {
              const r = await bridge().engine.ping();
              setPing(`Engine OK: Python ${String(r.python)}, contracts ${JSON.stringify(r.contracts)}`);
            } catch (err) {
              setPing(`Engine not reachable: ${(err as Error).message}`);
            }
          }}
        >
          Test engine
        </button>
      </p>
      {checks && (
        <ul>
          <li className={checks.blender.ok ? "" : "problems"}>{checks.blender.message}</li>
          <li className={checks.ue5.ok ? "" : "problems"}>{checks.ue5.message} (UE5 is optional; Blender builds never wait on it.)</li>
        </ul>
      )}
      {ping && <p>{ping}</p>}
    </div>
  );
}
