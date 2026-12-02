import {
  SCENES_BUCKET,
  isSceneOutputFile,
  isUuid,
  leasedJob,
  sceneObjectPath,
} from "@/lib/buildQueue";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

/**
 * Signed upload URLs for one immutable scene_version folder:
 *   scenes/{org_id}/{project_id}/{scene_version_id}/{file}
 *
 * The desktop app picks the scene_version id (a fresh uuid per build) and
 * passes it to complete_build_job afterwards. Upload URLs are created without
 * upsert, so an object that already exists can never be replaced.
 */
export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    workerId?: unknown;
    sceneVersionId?: unknown;
    files?: unknown;
  };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  const sceneVersionId = body.sceneVersionId;
  const files = Array.isArray(body.files) ? body.files.map(String) : [];
  if (!workerId || !isUuid(sceneVersionId)) {
    return jsonNoStore({ message: "workerId and a uuid sceneVersionId are required." }, 400);
  }
  if (files.length === 0 || files.length > 12 || !files.every(isSceneOutputFile)) {
    return jsonNoStore({ message: "files must be 1-12 known scene output names." }, 400);
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const leased = await leasedJob(sb, jobId, workerId);
  if (!leased.ok) return jsonNoStore({ message: leased.message, errorCode: "LEASE_LOST" }, leased.status);
  const { job } = leased;

  // A scene_version id that already exists belongs to a finished build.
  const { data: existing } = await sb
    .from("scene_versions")
    .select("id")
    .eq("id", sceneVersionId)
    .maybeSingle();
  if (existing) return jsonNoStore({ message: "That scene version is already published." }, 409);

  const uploads: Record<string, { signedUrl: string; path: string; token: string }> = {};
  for (const file of files) {
    const path = sceneObjectPath(job.org_id, job.project_id, sceneVersionId, file);
    const { data, error } = await sb.storage
      .from(SCENES_BUCKET)
      .createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.signedUrl) {
      return jsonNoStore(
        { message: `Could not sign ${file}: ${error?.message ?? "unknown"}`, errorCode: "UPLOAD_FAILED" },
        502,
      );
    }
    uploads[file] = { signedUrl: data.signedUrl, path: data.path, token: data.token };
  }
  return jsonNoStore({ ok: true, jobId, sceneVersionId, bucket: SCENES_BUCKET, uploads });
}
