import { isUuid } from "@/lib/buildQueue";
import { mirrorJobStateToProject, rpcErrorResponseMeta } from "@/lib/jobMirror";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;
  if (!isUuid(jobId)) return jsonNoStore({ message: "Invalid job id." }, 400);

  const body = (await request.json().catch(() => ({}))) as {
    workerId?: unknown;
    status?: unknown;
    progress?: unknown;
    message?: unknown;
    leaseSeconds?: unknown;
    mirror?: unknown;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  const status = typeof body.status === "string" ? body.status.trim() : "";
  if (!workerId || !status) {
    return jsonNoStore({ message: "workerId and status are required." }, 400);
  }
  const progress = Math.max(0, Math.min(100, Math.round(Number(body.progress ?? 0) || 0)));
  const message = typeof body.message === "string" ? body.message.slice(0, 500) : "";
  const leaseSeconds = Math.max(120, Math.min(3600, Number(body.leaseSeconds ?? 900) || 900));

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data, error } = await sb.rpc("advance_build_job", {
    p_job_id: jobId,
    p_worker: workerId,
    p_status: status,
    p_progress: progress,
    p_message: message,
    p_lease_seconds: leaseSeconds,
  });
  if (error) {
    const meta = rpcErrorResponseMeta(error.message);
    return jsonNoStore({ message: error.message, errorCode: meta.errorCode }, meta.status);
  }

  if (body.mirror === true) {
    await mirrorJobStateToProject(sb, jobId).catch(() => undefined);
  }
  return jsonNoStore({ ok: true, job: data });
}
