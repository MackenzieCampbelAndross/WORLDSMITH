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
    sceneVersionId?: unknown;
    paths?: Record<string, string | null | undefined>;
    validationReport?: Record<string, unknown>;
    sceneSpecVersion?: string | null;
    quality?: Record<string, unknown>;
    ue5Delivery?: string | null;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  const sceneVersionId = body.sceneVersionId;
  if (!workerId || !isUuid(sceneVersionId)) {
    return jsonNoStore({ message: "workerId and a valid uuid sceneVersionId are required." }, 400);
  }
  const paths = body.paths ?? {};

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data, error } = await sb.rpc("complete_build_job", {
    p_job_id: jobId,
    p_worker: workerId,
    p_scene_version_id: sceneVersionId,
    p_glb_path: paths["scene.glb"] ?? null,
    p_thumbnail_path: paths["thumbnail.webp"] ?? null,
    p_validation_path: paths["validation.json"] ?? null,
    p_validation_report: body.validationReport ?? {},
    p_scene_spec_path: paths["scene_spec.json"] ?? null,
    p_scene_spec_version: body.sceneSpecVersion ?? null,
    p_quality: body.quality ?? {},
    p_ue5_artifact_path: paths["ue5_build.zip"] ?? paths["ue5_stream.json"] ?? null,
    p_ue5_delivery: body.ue5Delivery ?? null,
  });
  if (error) {
    const meta = rpcErrorResponseMeta(error.message);
    return jsonNoStore({ message: error.message, errorCode: meta.errorCode }, meta.status);
  }

  await mirrorJobStateToProject(sb, jobId).catch(() => undefined);
  return jsonNoStore({ ok: true, sceneVersion: data });
}
