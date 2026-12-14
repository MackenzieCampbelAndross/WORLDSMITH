import { isUuid } from "@/lib/buildQueue";
import { mirrorJobStateToProject, rpcErrorResponseMeta } from "@/lib/jobMirror";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

type ControlMeta = { paused?: boolean; priority?: number };

function controlOf(row: { approved_settings?: unknown }): ControlMeta {
  const settings = (row.approved_settings as Record<string, unknown> | null) ?? {};
  return ((settings._control as ControlMeta | undefined) ?? {}) as ControlMeta;
}

export async function POST(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as {
    workerId?: unknown;
    leaseSeconds?: unknown;
    renderer?: unknown;
    jobId?: unknown;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  if (!workerId) return jsonNoStore({ message: "workerId is required." }, 400);
  const leaseSeconds = Math.max(120, Math.min(3600, Number(body.leaseSeconds ?? 900) || 900));
  const renderer = body.renderer === "ue5" ? "ue5" : body.renderer === "threejs" ? "threejs" : null;
  const targetJobId = typeof body.jobId === "string" && isUuid(body.jobId) ? body.jobId : null;

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const nowIso = new Date().toISOString();
  const leaseExpiresAt = new Date(Date.now() + leaseSeconds * 1000).toISOString();

  // Direct targeted claim (e.g. "Build Now" on a specific row) or priority-ordered claim
  let candidateQuery = sb
    .from("build_jobs")
    .select("*")
    .in("status", ["queued", "paused"])
    .order("created_at", { ascending: true })
    .limit(50);

  if (targetJobId) {
    candidateQuery = sb.from("build_jobs").select("*").eq("id", targetJobId).limit(1);
  } else if (renderer) {
    candidateQuery = candidateQuery.eq("renderer", renderer);
  }

  const { data: candidates, error: candErr } = await candidateQuery;
  if (!candErr && Array.isArray(candidates) && candidates.length > 0) {
    const eligible = targetJobId
      ? candidates.filter((r) => ["queued", "paused"].includes(String(r.status)))
      : candidates
          .filter((r) => String(r.status) === "queued" && controlOf(r).paused !== true)
          .sort((a, b) => {
            const pa = Number(controlOf(a).priority ?? 0);
            const pb = Number(controlOf(b).priority ?? 0);
            if (pb !== pa) return pb - pa;
            return String(a.created_at).localeCompare(String(b.created_at));
          });

    const pick = eligible[0];
    if (pick) {
      const settings = (pick.approved_settings as Record<string, unknown> | null) ?? {};
      const ctrl = controlOf(pick);
      const { data: claimed, error: updErr } = await sb
        .from("build_jobs")
        .update({
          status: "parsing",
          locked_at: nowIso,
          locked_by: workerId,
          lease_expires_at: leaseExpiresAt,
          attempts: Number(pick.attempts ?? 0) + 1,
          approved_settings: { ...settings, _control: { ...ctrl, paused: false } },
        })
        .eq("id", pick.id)
        .in("status", ["queued", "paused"])
        .select("*")
        .maybeSingle();

      if (!updErr && claimed) {
        await mirrorJobStateToProject(sb, String(claimed.id)).catch(() => undefined);
        return jsonNoStore({ ok: true, job: claimed });
      }
    } else if (targetJobId) {
      return jsonNoStore({ ok: true, job: null });
    } else {
      // Only paused jobs exist; do not let the RPC claim a paused job
      const hasAnyUnpaused = candidates.some((r) => controlOf(r).paused !== true);
      if (!hasAnyUnpaused) return jsonNoStore({ ok: true, job: null });
    }
  }

  const { data, error } = await sb.rpc("claim_next_build_job", {
    p_worker: workerId,
    p_lease_seconds: leaseSeconds,
    p_renderer: renderer,
  });
  if (error) {
    const meta = rpcErrorResponseMeta(error.message);
    return jsonNoStore({ message: error.message, errorCode: meta.errorCode }, meta.status);
  }

  const rows = Array.isArray(data) ? data : data ? [data] : [];
  const job = (rows[0] as { id?: string } | undefined) ?? null;
  if (job?.id) {
    await mirrorJobStateToProject(sb, job.id).catch(() => undefined);
  }
  return jsonNoStore({ ok: true, job });
}
