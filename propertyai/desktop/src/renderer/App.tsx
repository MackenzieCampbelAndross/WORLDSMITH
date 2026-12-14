import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  Layers,
  LogOut,
  PanelRight,
  Pause,
  Play,
  RotateCcw,
  Settings as SettingsIcon,
  ShieldCheck,
  Terminal,
  X,
} from "lucide-react";
import type { BuildJob, LogLine, OpsDecisionProject, QualityResult, SceneVersion, Settings } from "../shared/types";
import type { UpdateStatus, VersionCheck } from "../preload/api";
import { publishState } from "./quality";
import { supabaseFor } from "./supabase";
import { MorphingSquare } from "./MorphingSquare";
import crstLogo from "./assets/crst-logo.png";

type View = "jobs" | "decisions" | "settings";
const bridge = () => window.creston;

type ControlMeta = { paused?: boolean; priority?: number };
function jobControl(job: BuildJob): ControlMeta {
  const settings = (job.approved_settings as Record<string, unknown> | null) ?? {};
  return ((settings._control as ControlMeta | undefined) ?? {}) as ControlMeta;
}
function isJobPaused(job: BuildJob): boolean {
  return jobControl(job).paused === true && job.status === "queued";
}
function jobPriority(job: BuildJob): number {
  return Number(jobControl(job).priority ?? 0);
}
const ACTIVE_STATUSES = new Set(["claimed", "parsing", "reconstructing", "furnishing", "optimizing", "validating", "uploading"]);

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [session, setSession] = useState<{ email: string; role: string } | null>(null);
  const [view, setView] = useState<View>("jobs");
  const [autoBuildSignal, setAutoBuildSignal] = useState(0);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [selectedJob, setSelectedJob] = useState<BuildJob | null>(null);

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

  const navItems: Array<{ id: View; label: string; icon: typeof Layers }> = [
    { id: "jobs", label: "Build Queue", icon: Layers },
    { id: "decisions", label: "Decisions", icon: ShieldCheck },
    { id: "settings", label: "Settings", icon: SettingsIcon },
  ];

  return (
    <div className="shell shell-top">
      <div className="titlebar">
        <img src={crstLogo} alt="CRST" className="titlebar-logo" />
        <span className="titlebar-brand">CRESTION.</span>
      </div>
      <header className="topbar">
        <div className="topbar-left">
          <nav className="topnav" aria-label="Primary">
            {navItems.map((item) => {
              const NavIcon = item.icon;
              return (
                <button
                  key={item.id}
                  className={`tab-btn ${view === item.id ? "active" : ""}`}
                  onClick={() => setView(item.id)}
                >
                  <NavIcon size={15} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
        <div className="topbar-right">
          <div className="user-pill">
            {session ? `${session.email} (${session.role})` : "Signed out"}
          </div>
          {session && sb && (
            <button
              className="ghost-btn"
              onClick={async () => {
                await sb.auth.signOut();
                await bridge().auth.session(null);
                setSession(null);
              }}
              title="Sign out"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          )}
          <button
            className={`ghost-btn ${inspectorOpen ? "active" : ""}`}
            onClick={() => {
              setInspectorOpen((v) => {
                if (v) setSelectedJob(null);
                return !v;
              });
            }}
            title={inspectorOpen ? "Hide Inspector" : "Show Inspector"}
          >
            <PanelRight size={15} />
            <span>Logs</span>
          </button>
        </div>
      </header>

      <div className="workspace">
        <main
          className="main-content"
          onClick={(e) => {
            if (!(e.target as HTMLElement).closest("tbody tr, button, a, input, select, textarea")) {
              setSelectedJob(null);
            }
          }}
        >
          {update?.blocked && (
            <div className="banner bad">
              {update.message} {update.downloadUrl && <a href={update.downloadUrl}>Download</a>}
            </div>
          )}
          <motion.div
            key={view + (session ? "-in" : "-out")}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.12, ease: [0.23, 1, 0.32, 1] }}
          >
            {view === "settings" ? (
              <SettingsView settings={settings} onSaved={setSettings} />
            ) : !sb ? (
              <div className="panel">Set the Supabase URL and publishable key in Settings first.</div>
            ) : !session ? (
              <SignIn sb={sb} onSignedIn={setSession} />
            ) : view === "jobs" ? (
              <JobsView
                blocked={!!update?.blocked}
                logs={logs}
                autoBuildSignal={autoBuildSignal}
                selectedJobId={selectedJob?.id ?? null}
                onSelectJob={(job) => {
                  setSelectedJob(job);
                  if (job) setInspectorOpen(true);
                }}
              />
            ) : (
              <DecisionsView
                onApprovedAndBuild={() => {
                  setAutoBuildSignal((n) => n + 1);
                  setView("jobs");
                }}
              />
            )}
          </motion.div>
        </main>

        <AnimatePresence initial={false}>
          {inspectorOpen && (
            <motion.aside
              className="inspector-drawer"
              aria-label="Job Inspector"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 340, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
              style={{ overflow: "hidden" }}
            >
            <div className="inspector-header">
              <div className="inspector-title">
                <Terminal size={14} />
                <span>{selectedJob ? selectedJob.project_name || "Job Inspector" : "Job Inspector"}</span>
              </div>
              <button
                className="icon-btn"
                onClick={() => {
                  setInspectorOpen(false);
                  setSelectedJob(null);
                }}
                title="Close"
              >
                <X size={14} />
              </button>
            </div>
            {selectedJob ? (
              <div className="inspector-split">
                <div className="inspector-top">
                  <div className="inspector-meta">
                    <div className="inspector-kv">
                      <span>Status</span>
                      <strong className="pill-badge">{selectedJob.status}</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Progress</span>
                      <strong>{Math.round(selectedJob.progress ?? 0)}%</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Drawing</span>
                      <strong>v{selectedJob.drawing_version}</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Job ID</span>
                      <strong style={{ fontFamily: "monospace", fontSize: 11 }}>{selectedJob.id.slice(0, 8)}…</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Project ID</span>
                      <strong style={{ fontFamily: "monospace", fontSize: 11 }}>{selectedJob.project_id.slice(0, 8)}…</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Attempts</span>
                      <strong>{selectedJob.attempts ?? 1}</strong>
                    </div>
                    <div className="inspector-kv">
                      <span>Updated</span>
                      <strong>{new Date(selectedJob.updated_at).toLocaleString()}</strong>
                    </div>
                    {selectedJob.error_code && (
                      <div className="inspector-kv">
                        <span>Error</span>
                        <strong style={{ color: "#dc2626" }}>{selectedJob.error_code}</strong>
                      </div>
                    )}
                  </div>
                  {(selectedJob.status === "queued" ||
                    selectedJob.status === "paused" ||
                    ACTIVE_STATUSES.has(selectedJob.status)) && (
                    <div className="inspector-publish" style={{ display: "flex", gap: 8 }}>
                      {selectedJob.status === "paused" ? (
                        <button
                          className="primary"
                          style={{ flex: 1, borderRadius: 999 }}
                          onClick={async () => {
                            await bridge().jobs.resume(selectedJob.id);
                            setSelectedJob({ ...selectedJob, status: "queued" });
                          }}
                        >
                          Resume
                        </button>
                      ) : (
                        <button
                          className="secondary"
                          style={{ flex: 1, borderRadius: 999 }}
                          onClick={async () => {
                            await bridge().jobs.pause(selectedJob.id);
                            setSelectedJob({ ...selectedJob, status: "paused" });
                          }}
                        >
                          Pause
                        </button>
                      )}
                      <button
                        className="secondary"
                        style={{ flex: 1, borderRadius: 999, color: "#fca5a5" }}
                        onClick={async () => {
                          await bridge().jobs.cancel(selectedJob.id);
                          setSelectedJob({ ...selectedJob, status: "cancelled" });
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {selectedJob.scene_version_id && (
                    <div className="inspector-publish">
                      <button
                        className="primary"
                        style={{ width: "100%", borderRadius: 999 }}
                        onClick={async () => {
                          const res = await bridge().publish({
                            sceneVersionId: selectedJob.scene_version_id!,
                            overrideReason: undefined,
                          });
                          alert(res.ok ? "Published. The client viewer now loads this version." : `Publish refused: ${res.message}`);
                        }}
                      >
                        Publish to client
                      </button>
                    </div>
                  )}
                </div>
                <div className="inspector-bottom">
                  <div className="inspector-logs">
                    {(() => {
                      const jobLogs = logs.filter((l) => l.jobId === selectedJob.id);
                      if (jobLogs.length === 0) {
                        return <div className="inspector-empty">No logs recorded for this job.</div>;
                      }
                      return jobLogs.slice(-100).map((l, idx) => (
                        <div key={`${l.at}-${idx}`} className={`inspector-log-line ${l.level || "info"}`}>
                          <span className="log-ts">{new Date(l.at).toLocaleTimeString()}</span>
                          <span className="log-msg">{l.message}</span>
                        </div>
                      ));
                    })()}
                  </div>
                </div>
              </div>
            ) : (
              <div className="inspector-logs">
                <div className="inspector-empty">Click any row in the Build Queue to inspect its details and logs.</div>
              </div>
            )}
            </motion.aside>
          )}
        </AnimatePresence>
      </div>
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
    void sb.auth.getSession().then(async ({ data }) => {
      if (data.session) {
        await adopt(data.session);
        return;
      }
      const autoEmail = (import.meta as { env?: Record<string, string> }).env?.VITE_AUTO_STAFF_EMAIL?.trim();
      const autoPass = (import.meta as { env?: Record<string, string> }).env?.VITE_AUTO_STAFF_PASSWORD;
      if (autoEmail && autoPass) {
        const { data: signed, error: err } = await sb.auth.signInWithPassword({ email: autoEmail, password: autoPass });
        if (err) setError(err.message);
        else await adopt(signed.session);
      }
    });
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

function statusPill(job: BuildJob) {
  if (isJobPaused(job)) return <span className="pill paused">paused</span>;
  const cls = job.status === "ready" ? "ok" : job.status === "failed" || job.status === "cancelled" ? "bad" : job.status === "queued" ? "" : "warn";
  return <span className={`pill ${cls}`}>{job.status}</span>;
}

function JobsView({
  blocked,
  logs,
  autoBuildSignal,
  selectedJobId,
  onSelectJob,
}: {
  blocked: boolean;
  logs: LogLine[];
  autoBuildSignal: number;
  selectedJobId?: string | null;
  onSelectJob?: (job: BuildJob | null) => void;
}) {
  const [jobs, setJobs] = useState<BuildJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<BuildJob | null>(null);
  const [draggedJobId, setDraggedJobId] = useState<string | null>(null);
  const [dragOverJobId, setDragOverJobId] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast((cur) => (cur === text ? null : cur)), 3000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setJobs(await bridge().jobs.list());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  const lastSignal = useRef(0);
  const runNextBuild = useCallback(async (renderer: "threejs" | "ue5" = "threejs", targetJobId?: string) => {
    if (blocked) return;
    setBuilding(true);
    const res = await bridge().build.next(targetJobId ? { renderer, jobId: targetJobId } : renderer);
    setBuilding(false);
    showToast(
      res.ok
        ? res.outcome
          ? res.outcome.sceneVersionId
            ? `Built scene version for ${res.outcome.projectId}.`
            : `Paused build ${res.outcome.jobId.slice(0, 8)}.`
          : (res.message ?? (renderer === "ue5" ? "No premium jobs are waiting." : "Nothing to build."))
        : `${res.code}: ${res.message}`,
    );
    void refresh();
  }, [blocked, refresh, showToast]);

  useEffect(() => {
    void refresh();
    const t = setInterval(refresh, 8_000);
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

  const sortedJobs = useMemo(() => {
    const rankGroup = (j: BuildJob) => {
      if (ACTIVE_STATUSES.has(j.status)) return 0;
      if (j.status === "queued" && !isJobPaused(j)) return 1;
      if (isJobPaused(j)) return 2;
      return 3;
    };
    return [...jobs].sort((a, b) => {
      const ga = rankGroup(a);
      const gb = rankGroup(b);
      if (ga !== gb) return ga - gb;
      if (ga === 1 || ga === 2) {
        const pa = jobPriority(a);
        const pb = jobPriority(b);
        if (pb !== pa) return pb - pa;
        return a.created_at.localeCompare(b.created_at);
      }
      return b.updated_at.localeCompare(a.updated_at);
    });
  }, [jobs]);

  const activeJob = useMemo(() => sortedJobs.find((j) => ACTIVE_STATUSES.has(j.status)) ?? null, [sortedJobs]);
  const queuedJobs = useMemo(() => sortedJobs.filter((j) => j.status === "queued"), [sortedJobs]);

  const movePriority = async (job: BuildJob, delta: number) => {
    try {
      const idx = queuedJobs.findIndex((q) => q.id === job.id);
      const neighbor = queuedJobs[idx + delta];
      const currentP = jobPriority(job);
      const nextP = neighbor ? (delta < 0 ? Math.max(currentP + 1, jobPriority(neighbor) + 1) : Math.min(currentP - 1, jobPriority(neighbor) - 1)) : currentP + (delta < 0 ? 1 : -1);
      await bridge().jobs.priority(job.id, nextP);
      showToast(`Updated priority for ${job.project?.name ?? job.id.slice(0, 8)}`);
      void refresh();
    } catch (err) {
      showToast(`Priority error: ${(err as Error).message}`);
    }
  };

  return (
    <>
      <AnimatePresence>
        {activeJob && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="active-banner"
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16 }}>
              <div>
                <div style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.14em", opacity: 0.75 }}>
                  Active Build · {activeJob.status}
                </div>
                <div style={{ fontSize: 18, fontWeight: 600, marginTop: 3 }}>
                  {activeJob.project?.name ?? activeJob.project_id.slice(0, 8)}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 600, marginRight: 6 }}>{activeJob.progress}%</span>
                <button
                  className="secondary"
                  onClick={async () => {
                    await bridge().jobs.pause(activeJob.id);
                    showToast("Pausing active build…");
                    void refresh();
                  }}
                >
                  <Pause size={14} /> Pause
                </button>
                <button
                  className="secondary"
                  style={{ color: "#b3261e" }}
                  onClick={async () => {
                    await bridge().jobs.cancel(activeJob.id);
                    showToast("Cancelled active build");
                    void refresh();
                  }}
                >
                  <X size={14} /> Cancel
                </button>
              </div>
            </div>
            <div className="progress-track dark" style={{ marginTop: 12 }}>
              <div className="progress-fill light" style={{ width: `${activeJob.progress}%` }} />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="panel">
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 14 }}>
          <div style={{ flex: 1 }}>
            <h2 style={{ margin: 0, fontSize: 20 }}>Build queue</h2>
            <p style={{ margin: "2px 0 0", fontSize: 12.5, color: "var(--muted)" }}>
              Reorder by priority, pause/resume builds, or launch any queued job immediately.
            </p>
          </div>
          <button
            className="primary"
            disabled={building || blocked}
            onClick={() => void runNextBuild("threejs")}
          >
            <Play size={14} /> {building ? "Building…" : "Build next"}
          </button>

        </div>

        {error && <p className="problems">{error}</p>}

        <table>
          <thead>
            <tr>
              <th>Priority</th><th>Project</th><th>Status</th><th>Progress</th><th>Drawing</th><th>Actions</th><th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {sortedJobs.map((j) => {
              const paused = isJobPaused(j);
              const isQueued = j.status === "queued";
              const isActive = ACTIVE_STATUSES.has(j.status);
              const canCancel = isQueued || isActive;
              const prio = jobPriority(j);
              const jobLogs = logs.filter((l) => l.jobId === j.id);
              const isExpanded = selectedJobId !== undefined ? selectedJobId === j.id : selected?.id === j.id;
              return (
                <>
                  <tr
                    key={j.id}
                    className={`${isExpanded ? "sel" : ""}${dragOverJobId === j.id ? " drag-over" : ""}`}
                    draggable={isQueued}
                    onDragStart={() => setDraggedJobId(j.id)}
                    onDragEnd={() => {
                      setDraggedJobId(null);
                      setDragOverJobId(null);
                    }}
                    onDragOver={(e) => {
                      if (isQueued && draggedJobId && draggedJobId !== j.id) {
                        e.preventDefault();
                        setDragOverJobId(j.id);
                      }
                    }}
                    onDrop={async (e) => {
                      e.preventDefault();
                      if (!isQueued || !draggedJobId || draggedJobId === j.id) return;
                      const draggedIdx = sortedJobs.findIndex((x) => x.id === draggedJobId);
                      const targetIdx = sortedJobs.findIndex((x) => x.id === j.id);
                      const targetPrio = jobPriority(j);
                      const nextPrio = draggedIdx > targetIdx ? targetPrio + 1 : targetPrio - 1;
                      setDraggedJobId(null);
                      setDragOverJobId(null);
                      try {
                        await bridge().jobs.priority(draggedJobId, nextPrio);
                        void refresh();
                      } catch (err) {
                        showToast(`Reorder error: ${(err as Error).message}`);
                      }
                    }}
                    onClick={() => {
                      const next = isExpanded ? null : j;
                      setSelected(next);
                      onSelectJob?.(next);
                    }}
                    style={{ cursor: isQueued ? "grab" : "pointer" }}
                  >
                    <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: "nowrap" }}>
                      {isQueued ? (
                        <div style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--muted)", cursor: "grab" }} title="Drag to reorder">
                          <GripVertical size={14} />
                          {prio !== 0 && <span style={{ fontSize: 11 }}>P{prio}</span>}
                        </div>
                      ) : (
                        <span style={{ color: "var(--muted)", fontSize: 11 }}>—</span>
                      )}
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span>{j.project?.name ?? j.project_id.slice(0, 8)}</span>
                      </div>
                    </td>
                    <td>{statusPill(j)}</td>
                    <td style={{ minWidth: 110 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <div className="progress-track" style={{ width: 64 }}>
                          <div className="progress-fill" style={{ width: `${j.progress}%` }} />
                        </div>
                        <span style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>{j.progress}%</span>
                      </div>
                    </td>
                    <td>v{j.drawing_version}</td>
                    <td onClick={(e) => e.stopPropagation()} style={{ whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 6 }}>
                        {isQueued && (
                          <button
                            className="icon-btn"
                            disabled={building || blocked}
                            title="Build this job now"
                            onClick={() => void runNextBuild(j.renderer, j.id)}
                          >
                            <Play size={12} /> Build
                          </button>
                        )}
                        {isQueued && !paused && (
                          <button
                            className="icon-btn"
                            title="Pause job"
                            onClick={async () => {
                              try {
                                await bridge().jobs.pause(j.id);
                                showToast("Job paused");
                                void refresh();
                              } catch (err) {
                                showToast(`Pause error: ${(err as Error).message}`);
                              }
                            }}
                          >
                            <Pause size={12} />
                          </button>
                        )}
                        {paused && (
                          <button
                            className="icon-btn"
                            title="Resume job"
                            onClick={async () => {
                              try {
                                await bridge().jobs.resume(j.id);
                                showToast("Job resumed");
                                void refresh();
                              } catch (err) {
                                showToast(`Resume error: ${(err as Error).message}`);
                              }
                            }}
                          >
                            <RotateCcw size={12} /> Resume
                          </button>
                        )}
                        {isActive && (
                          <button
                            className="icon-btn"
                            title="Pause active build"
                            onClick={async () => {
                              try {
                                await bridge().jobs.pause(j.id);
                                showToast("Pausing build…");
                                void refresh();
                              } catch (err) {
                                showToast(`Pause error: ${(err as Error).message}`);
                              }
                            }}
                          >
                            <Pause size={12} /> Pause
                          </button>
                        )}
                        {canCancel && (
                          <button
                            className="icon-btn danger"
                            title="Cancel build"
                            onClick={async () => {
                              try {
                                await bridge().jobs.cancel(j.id);
                                showToast("Job cancelled");
                                void refresh();
                              } catch (err) {
                                showToast(`Cancel error: ${(err as Error).message}`);
                              }
                            }}
                          >
                            <X size={12} /> Cancel
                          </button>
                        )}
                      </div>
                    </td>
                    <td style={{ fontSize: 12, color: "var(--muted)" }}>{new Date(j.updated_at).toLocaleString()}</td>
                  </tr>
                </>
              );
            })}
            {loading && !sortedJobs.length ? (
              <tr>
                <td colSpan={7}>
                  <MorphingSquare message="Loading build queue…" />
                </td>
              </tr>
            ) : !sortedJobs.length ? (
              <tr><td colSpan={7}>No build jobs yet. Approving a project on the website enqueues one.</td></tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {selected && <ProjectDetail job={selected} logs={logs.filter((l) => l.jobId === selected.id)} />}

      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            className="toast"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function DecisionsView({ onApprovedAndBuild }: { onApprovedAndBuild: () => void }) {
  const [rows, setRows] = useState<OpsDecisionProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<OpsDecisionProject | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const all = await bridge().decisions.queue();
      setRows(all.filter((p) => p.workflowState === "PENDING_REVIEW" || p.workflowState === "FAILED"));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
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
            {loading && !rows.length ? (
              <tr>
                <td colSpan={6}>
                  <MorphingSquare message="Loading decisions…" />
                </td>
              </tr>
            ) : !rows.length ? (
              <tr><td colSpan={6}>Nothing is waiting for a decision.</td></tr>
            ) : null}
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
