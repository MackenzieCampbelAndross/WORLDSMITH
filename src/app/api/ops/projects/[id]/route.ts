import { jsonNoStore, requireStaff } from "@/lib/server-auth";
import { createServiceSupabase, createSignedDownloadUrls } from "@/lib/supabase-rest";
import { extractOpsMetadata } from "@/lib/workflow";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  const sb = createServiceSupabase(auth.ctx.serviceKey);

  const { data: project, error: projErr } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (projErr || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const [{ data: owner }, { data: company }, { data: files }, { data: job }, { data: world }, { data: activity }] =
    await Promise.all([
      sb.from("profiles").select("*").eq("id", project.owner_id).maybeSingle(),
      project.company_id
        ? sb.from("companies").select("*").eq("id", project.company_id).maybeSingle()
        : Promise.resolve({ data: null }),
      sb
        .from("project_files")
        .select("*")
        .eq("project_id", projectId)
        .order("created_at", { ascending: true }),
      sb.from("processing_jobs").select("*").eq("project_id", projectId).maybeSingle(),
      sb.from("worlds").select("*").eq("project_id", projectId).maybeSingle(),
      sb
        .from("activity")
        .select("*")
        .eq("project_id", projectId)
        .order("created_at", { ascending: false })
        .limit(40),
    ]);

  let stages: Array<Record<string, unknown>> = [];
  if (job?.id) {
    const { data: stageRows } = await sb
      .from("processing_stages")
      .select("*")
      .eq("job_id", job.id)
      .order("sort_order", { ascending: true });
    stages = stageRows ?? [];
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const manifest = ops.assetManifest;

  const pathsToSign: string[] = [];
  for (const f of files ?? []) {
    if (f.storage_path) pathsToSign.push(String(f.storage_path));
  }
  if (world?.glb_path) {
    pathsToSign.push(String(world.glb_path));
    pathsToSign.push(String(world.glb_path).replace(/scene\.glb$/, "collision.json"));
  }
  if (manifest) {
    for (const p of [
      manifest.glbPath,
      manifest.collisionPath,
      manifest.roomGraphPath,
      manifest.houseModelPath,
      manifest.furniturePath,
      manifest.metadataPath,
      manifest.validationReportPath,
      manifest.documentManifestPath,
      manifest.floorPlanDebugPath,
    ]) {
      if (p) pathsToSign.push(p);
    }
  }

  const signedUrls = await createSignedDownloadUrls(sb, pathsToSign, 3600);

  const sourceDocuments = (files ?? [])
    .filter((f) => {
      const sp = String(f.storage_path ?? "");
      return !sp.includes("/worker/") && !sp.includes("/world/") && f.category !== "models";
    })
    .map((f) => ({
      ...f,
      signedUrl: signedUrls[String(f.storage_path)] ?? null,
    }));

  const artifactFiles = (files ?? [])
    .filter((f) => {
      const sp = String(f.storage_path ?? "");
      return sp.includes("/worker/") || sp.includes("/world/") || f.category === "models";
    })
    .map((f) => ({
      ...f,
      signedUrl: signedUrls[String(f.storage_path)] ?? null,
    }));

  const previewGlbPath = manifest?.glbPath || world?.glb_path || null;
  const previewCollisionPath =
    manifest?.collisionPath ||
    (previewGlbPath ? previewGlbPath.replace(/scene\.glb$/, "collision.json") : null);

  return jsonNoStore({
    ok: true,
    project: {
      ...project,
      ops,
    },
    owner,
    company,
    sourceDocuments,
    artifactFiles,
    processingJob: job,
    processingStages: stages,
    world,
    previewAssets: {
      glbUrl: previewGlbPath ? signedUrls[previewGlbPath] ?? null : null,
      collisionUrl: previewCollisionPath ? signedUrls[previewCollisionPath] ?? null : null,
      validationReportUrl: manifest?.validationReportPath
        ? signedUrls[manifest.validationReportPath] ?? null
        : null,
      metadataUrl: manifest?.metadataPath ? signedUrls[manifest.metadataPath] ?? null : null,
      roomGraphUrl: manifest?.roomGraphPath ? signedUrls[manifest.roomGraphPath] ?? null : null,
      documentManifestUrl: manifest?.documentManifestPath
        ? signedUrls[manifest.documentManifestPath] ?? null
        : null,
      floorPlanDebugUrl: manifest?.floorPlanDebugPath
        ? signedUrls[manifest.floorPlanDebugPath] ?? null
        : null,
    },
    activity: activity ?? [],
  });
}
