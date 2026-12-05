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
    code?: unknown;
    detail?: unknown;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  const code = typeof body.code === "string" ? body.code.trim() : "INTERNAL";
  if (!workerId) return jsonNoStore({ message: "workerId is required." }, 400);

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data, error } = await sb.rpc("fail_build_job", {
    p_job_id: jobId,
    p_worker: workerId,
    p_error_code: code,
    p_error_detail: body.detail && typeof body.detail === "object" ? body.detail : {},
  });
  if (error) {
    const meta = rpcErrorResponseMeta(error.message);
    return jsonNoStore({ message: error.message, errorCode: meta.errorCode }, meta.status);
  }

  await mirrorJobStateToProject(sb, jobId).catch(() => undefined);
  return jsonNoStore({ ok: true, job: data });
}
