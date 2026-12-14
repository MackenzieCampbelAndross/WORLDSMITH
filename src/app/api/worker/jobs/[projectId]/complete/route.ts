import { jsonNoStore, verifyWorkerSignature } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  PROJECT_FILES_BUCKET,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabaseRest";
import {
  extractOpsMetadata,
  mergeOpsMetadata,
  type WorkerAssetManifest,
} from "@/lib/workflow";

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
    return jsonNoStore({ message: "Completion payload is not valid JSON." }, 400);
  }

  const runId = String(body.runId ?? "").trim();
  const workerId = String(body.workerId ?? "").trim();
  const manifest = (body.assetManifest ?? {}) as Partial<WorkerAssetManifest>;
  const validationReport =
    body.validationReport && typeof body.validationReport === "object"
      ? (body.validationReport as Record<string, unknown>)
      : {};
  const glbBytes = Number(body.glbSizeBytes ?? 0) || 0;
  const appendLogs = Array.isArray(body.logs) ? body.logs.map(String) : [];

  const expectedPrefix = `${projectId}/worker/${runId}/`;
  const glbPath = String(manifest.glbPath ?? "").trim();
  const collisionPath = String(manifest.collisionPath ?? "").trim();

  if (!runId || !glbPath.startsWith(expectedPrefix) || !collisionPath.startsWith(expectedPrefix)) {
    return jsonNoStore(
      {
        message:
          "assetManifest must specify glbPath and collisionPath inside the project worker run directory.",
      },
      400,
    );
  }

  const sb = createServiceSupabase(auth.serviceKey);
  const [{ data: project, error }, { data: existingWorld }] = await Promise.all([
    sb.from("projects").select("*").eq("id", projectId).maybeSingle(),
    sb.from("worlds").select("*").eq("project_id", projectId).maybeSingle(),
  ]);

  if (error || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  if (ops.workflowState === "QUALITY_INSPECTION" && ops.runId === runId) {
    return jsonNoStore({
      ok: true,
      idempotent: true,
      projectId,
      runId,
      status: project.status,
      workflowState: ops.workflowState,
    });
  }

  if (ops.runId && ops.runId !== runId) {
    return jsonNoStore(
      { message: `Run mismatch: active run is '${ops.runId}', got '${runId}'.` },
      409,
    );
  }

  // Verify uploaded GLB exists in private storage before accepting completion
  const { data: signedGlb, error: signErr } = await sb.storage
    .from(PROJECT_FILES_BUCKET)
    .createSignedUrl(glbPath, 60);

  if (signErr || !signedGlb?.signedUrl) {
    return jsonNoStore(
      { message: `Uploaded GLB asset was not found at '${glbPath}'.` },
      422,
    );
  }

  const nowIso = new Date().toISOString();
  const normalizedManifest: WorkerAssetManifest = {
    runId,
    workerId: workerId || ops.workerId || undefined,
    generatedAt: nowIso,
    glbPath,
    collisionPath,
    roomGraphPath: manifest.roomGraphPath || null,
    houseModelPath: manifest.houseModelPath || null,
    furniturePath: manifest.furniturePath || null,
    metadataPath: manifest.metadataPath || null,
    validationReportPath: manifest.validationReportPath || null,
    documentManifestPath: manifest.documentManifestPath || null,
    floorPlanDebugPath: manifest.floorPlanDebugPath || null,
  };

  // Stage world as 'review' so client dashboard CANNOT access it before founder QA approval.
  const worldValues = {
    project_id: projectId,
    status: "review",
    glb_path: glbPath,
    source_available: true,
    updated_at: nowIso,
  };
  const worldRes = existingWorld?.id
    ? await sb.from("worlds").update(worldValues).eq("id", existingWorld.id)
    : await sb.from("worlds").insert(worldValues);
  if (worldRes.error) {
    return jsonNoStore(
      { message: "Could not stage reconstructed world for QA.", detail: worldRes.error.message },
      502,
    );
  }

  // Record uploaded model artifact in project_files (ignore duplicates)
  await sb.from("project_files").upsert(
    {
      project_id: projectId,
      name: `scene-${runId.slice(0, 8)}.glb`,
      storage_path: glbPath,
      size_bytes: glbBytes,
      kind: "file",
      category: "models",
      mime_type: "model/gltf-binary",
      uploaded_by: project.owner_id,
      processing_status: "complete",
    },
    { onConflict: "storage_path" },
  );

  const logs = [...(ops.workerLogs ?? [])];
  for (const line of appendLogs) {
    logs.push(line.startsWith("[") ? line : `[${nowIso}] ${line}`);
  }
  logs.push(`[${nowIso}] Reconstruction completed and staged for founder quality inspection.`);

  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: "QUALITY_INSPECTION",
      workerId: workerId || ops.workerId,
      runId,
      leaseExpiresAt: null,
      lastHeartbeatAt: nowIso,
      workerStage: "QUALITY_INSPECTION",
      workerStageLabel: "Ready for founder quality inspection",
      workerProgress: 95,
      workerMessage: "GLB validated and uploaded",
      workerError: null,
      workerLogs: logs,
      validationReport,
      assetManifest: normalizedManifest,
    },
    "INTERNAL_REVIEW",
  );

  const { error: updErr } = await sb
    .from("projects")
    .update({
      status: "INTERNAL_REVIEW",
      plans_processed: Math.max(1, Number(project.plans_processed ?? 0) || 1),
      visualization_scope: nextScope,
      updated_at: nowIso,
    })
    .eq("id", projectId);

  if (updErr) {
    return jsonNoStore(
      { message: "Could not move project to internal review.", detail: updErr.message },
      502,
    );
  }

  await upsertProcessingJob(sb, {
    projectId,
    status: "review",
    currentStageKey: "QUALITY_INSPECTION",
    progress: 95,
    completedAt: nowIso,
    errorMessage: null,
  });

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: String(project.owner_id),
    projectId,
    projectName: String(project.name ?? ""),
    message: "3D reconstruction complete. Awaiting founder quality inspection before publication.",
    eventType: "worker_completed",
  });

  return jsonNoStore({
    ok: true,
    idempotent: false,
    projectId,
    runId,
    status: "INTERNAL_REVIEW",
    workflowState: "QUALITY_INSPECTION",
  });
}
