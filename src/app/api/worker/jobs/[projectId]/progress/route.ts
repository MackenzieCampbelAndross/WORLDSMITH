import { jsonNoStore, verifyWorkerSignature } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabaseRest";
import { normaliseJobErrorCode } from "@/lib/jobErrors";
import { extractOpsMetadata, mergeOpsMetadata } from "@/lib/workflow";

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
    return jsonNoStore({ message: "Progress payload is not valid JSON." }, 400);
  }

  const runId = String(body.runId ?? "").trim();
  const workerId = String(body.workerId ?? "").trim();
  const status = String(body.status ?? "processing").trim().toLowerCase();
  const stage = String(body.stage ?? "PROCESSING").trim();
  const stageLabel = String(body.stageLabel ?? stage).trim();
  const progress = Math.max(0, Math.min(99, Number(body.progress ?? 20) || 20));
  const message = typeof body.message === "string" ? body.message.trim() : null;
  const errorText = typeof body.error === "string" ? body.error.trim() : null;
  const appendLogs = Array.isArray(body.logs) ? body.logs.map(String) : [];
  // Structured code (src/lib/jobErrors.ts). Older workers send none: INTERNAL.
  const errorCode = normaliseJobErrorCode(body.errorCode);

  const sb = createServiceSupabase(auth.serviceKey);
  const { data: project, error } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  if (ops.runId && runId && ops.runId !== runId) {
    return jsonNoStore(
      { message: `Run mismatch: active run is '${ops.runId}', got '${runId}'.` },
      409,
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const logs = [...(ops.workerLogs ?? [])];
  for (const line of appendLogs) {
    logs.push(line.startsWith("[") ? line : `[${nowIso}] ${line}`);
  }
  if (message && appendLogs.length === 0) {
    logs.push(`[${nowIso}] ${stageLabel}: ${message}`);
  }

  if (status === "needs_scale_confirmation" || stage === "NEEDS_SCALE_CONFIRMATION") {
    const reason =
      errorText || message || "The building dimensions could not be verified from the drawings.";
    const rawProposal =
      body.proposal && typeof body.proposal === "object"
        ? (body.proposal as Record<string, unknown>)
        : {};
    const proposal = {
      ...rawProposal,
      message: reason,
      receivedAt: nowIso,
    };

    const nextScope = mergeOpsMetadata(
      project.visualization_scope,
      {
        workflowState: "NEEDS_SCALE_CONFIRMATION",
        workerId: workerId || ops.workerId,
        runId: runId || ops.runId,
        leaseExpiresAt: null,
        lastHeartbeatAt: nowIso,
        workerStage: "NEEDS_SCALE_CONFIRMATION",
        workerStageLabel: "Awaiting verified building dimensions",
        workerProgress: 40,
        workerError: null,
        workerErrorCode: "SCALE_UNCONFIRMED",
        workerMessage: reason,
        scaleProposal: proposal,
        workerLogs: [
          ...logs,
          `[${nowIso}] Paused: ${reason}`,
        ],
      },
      "REVIEWING",
    );

    await sb
      .from("projects")
      .update({
        status: "REVIEWING",
        visualization_scope: nextScope,
        updated_at: nowIso,
      })
      .eq("id", projectId);

    await upsertProcessingJob(sb, {
      projectId,
      status: "review",
      currentStageKey: "NEEDS_SCALE_CONFIRMATION",
      progress: 40,
      errorMessage: null,
    });

    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: String(project.owner_id),
      projectId,
      projectName: String(project.name ?? ""),
      message: `Reconstruction paused so the building dimensions can be confirmed: ${reason}`,
      eventType: "scale_confirmation_required",
    });

    return jsonNoStore({
      ok: true,
      projectId,
      status: "REVIEWING",
      workflowState: "NEEDS_SCALE_CONFIRMATION",
      proposal,
    });
  }

  if (status === "failed") {
    const reason = errorText || message || "Worker failed during reconstruction.";
    const nextScope = mergeOpsMetadata(
      project.visualization_scope,
      {
        workflowState: "FAILED",
        workerId: workerId || ops.workerId,
        runId: runId || ops.runId,
        leaseExpiresAt: null,
        lastHeartbeatAt: nowIso,
        workerStage: "FAILED",
        workerStageLabel: "Processing failed",
        workerProgress: ops.workerProgress ?? 0,
        workerError: reason,
        workerErrorCode: errorCode,
        workerLogs: [...logs, `[${nowIso}] ERROR ${errorCode}: ${reason}`],
      },
      "REVIEWING",
    );

    await sb
      .from("projects")
      .update({
        status: "REVIEWING",
        visualization_scope: nextScope,
        updated_at: nowIso,
      })
      .eq("id", projectId);

    await upsertProcessingJob(sb, {
      projectId,
      status: "failed",
      currentStageKey: "FAILED",
      progress: ops.workerProgress ?? 0,
      errorMessage: reason,
    });

    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: String(project.owner_id),
      projectId,
      projectName: String(project.name ?? ""),
      message: `Processing error recorded for internal review: ${reason}`,
      eventType: "worker_failed",
    });

    return jsonNoStore({
      ok: true,
      projectId,
      status: "REVIEWING",
      workflowState: "FAILED",
      errorCode,
    });
  }

  const leaseExpiresAt = new Date(now.getTime() + 15 * 60 * 1000).toISOString();
  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: "PROCESSING",
      workerId: workerId || ops.workerId,
      runId: runId || ops.runId,
      leaseExpiresAt,
      lastHeartbeatAt: nowIso,
      workerStage: stage,
      workerStageLabel: stageLabel,
      workerProgress: progress,
      workerMessage: message,
      workerError: null,
      workerErrorCode: null,
      workerLogs: logs,
    },
    "PROCESSING",
  );

  await sb
    .from("projects")
    .update({
      status: "PROCESSING",
      visualization_scope: nextScope,
      updated_at: nowIso,
    })
    .eq("id", projectId);

  await upsertProcessingJob(sb, {
    projectId,
    status: "processing",
    currentStageKey: stage,
    progress,
    errorMessage: null,
  });

  return jsonNoStore({
    ok: true,
    projectId,
    status: "PROCESSING",
    workflowState: "PROCESSING",
    progress,
    leaseExpiresAt,
  });
}
