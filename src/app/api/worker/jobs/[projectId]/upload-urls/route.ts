import { jsonNoStore, verifyWorkerSignature } from "@/lib/serverAuth";
import { createServiceSupabase, createSignedUploadUrlMap } from "@/lib/supabaseRest";
import { extractOpsMetadata, workerAssetPath } from "@/lib/workflow";

const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]{1,80}$/;

export async function POST(
  request: Request,
  context: { params: Promise<{ projectId: string }> },
) {
  const raw = Buffer.from(await request.arrayBuffer());
  const auth = await verifyWorkerSignature(request, raw);
  if (!auth.ok) return auth.response;

  const { projectId } = await context.params;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
  } catch {
    return jsonNoStore({ message: "Upload request payload is not valid JSON." }, 400);
  }

  const runId = String(body.runId ?? "").trim();
  const requestedFiles = Array.isArray(body.files)
    ? body.files.map((item) => String(item).trim()).filter(Boolean)
    : [];

  if (!runId || !/^[a-zA-Z0-9_-]{8,64}$/.test(runId)) {
    return jsonNoStore({ message: "Valid runId is required." }, 400);
  }
  if (requestedFiles.length === 0 || requestedFiles.length > 25) {
    return jsonNoStore({ message: "Specify between 1 and 25 output filenames." }, 400);
  }

  for (const filename of requestedFiles) {
    if (!SAFE_FILENAME_RE.test(filename) || filename.includes("..")) {
      return jsonNoStore({ message: `Unsafe filename '${filename}'.` }, 400);
    }
  }

  const sb = createServiceSupabase(auth.serviceKey);
  const { data: project, error } = await sb
    .from("projects")
    .select("id, status, visualization_scope")
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  if (ops.runId && ops.runId !== runId) {
    return jsonNoStore(
      { message: `Run mismatch: active run is '${ops.runId}', got '${runId}'.` },
      409,
    );
  }

  const storagePaths = requestedFiles.map((f) => workerAssetPath(projectId, runId, f));
  try {
    const signedMap = await createSignedUploadUrlMap(sb, storagePaths);
    const uploads = Object.fromEntries(
      requestedFiles.map((filename) => {
        const path = workerAssetPath(projectId, runId, filename);
        return [filename, signedMap[path]];
      }),
    );
    return jsonNoStore({ ok: true, projectId, runId, uploads });
  } catch (err) {
    return jsonNoStore(
      { message: err instanceof Error ? err.message : "Could not generate signed upload URLs." },
      502,
    );
  }
}
