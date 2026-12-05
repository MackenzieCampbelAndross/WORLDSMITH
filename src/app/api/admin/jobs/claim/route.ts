import { mirrorJobStateToProject, rpcErrorResponseMeta } from "@/lib/jobMirror";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

export async function POST(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as {
    workerId?: unknown;
    leaseSeconds?: unknown;
    renderer?: unknown;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  if (!workerId) return jsonNoStore({ message: "workerId is required." }, 400);
  const leaseSeconds = Math.max(120, Math.min(3600, Number(body.leaseSeconds ?? 900) || 900));
  const renderer = body.renderer === "ue5" ? "ue5" : body.renderer === "threejs" ? "threejs" : null;

  const sb = createServiceSupabase(auth.ctx.serviceKey);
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
