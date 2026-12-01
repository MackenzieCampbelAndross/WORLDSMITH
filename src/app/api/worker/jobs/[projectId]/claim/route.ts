import { jsonNoStore, verifyWorkerSignature } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabaseRest";
import {
  extractOpsMetadata,
  isWorkerClaimable,
  mergeOpsMetadata,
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
    return jsonNoStore({ message: "Claim payload is not valid JSON." }, 400);
  }

  const workerId = String(body.workerId ?? "").trim() || "local-laptop-worker";
  const runId = String(body.runId ?? "").trim() || crypto.randomUUID();
  const leaseSeconds = Math.max(120, Math.min(3600, Number(body.leaseSeconds ?? 900) || 900));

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
  // Idempotent retry if the exact same run already holds the lease
  if (
    ops.runId === runId &&
    (ops.workflowState === "WORKER_CLAIMED" || ops.workflowState === "PROCESSING")
  ) {
    return jsonNoStore({
      ok: true,
      idempotent: true,
      projectId,
      runId,
      workerId,
      leaseExpiresAt: ops.leaseExpiresAt,
    });
  }

  if (!isWorkerClaimable(project.status, project.visualization_scope)) {
    return jsonNoStore(
      {
        message: `Project is not claimable in state '${ops.workflowState}' (${project.status}).`,
      },
      409,
    );
  }

  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
  const attemptCount = (ops.attemptCount ?? 0) + 1;

  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: "WORKER_CLAIMED",
      workerId,
      runId,
      attemptCount,
      leaseExpiresAt,
      lastHeartbeatAt: now.toISOString(),
      workerStage: "WORKER_CLAIMED",
      workerStageLabel: `Claimed by ${workerId} (attempt ${attemptCount})`,
      workerProgress: 10,
      workerError: null,
      workerLogs: [
        ...(ops.workerLogs ?? []),
        `[${now.toISOString()}] Worker '${workerId}' claimed run '${runId}' (attempt ${attemptCount}).`,
      ],
    },
    "ASSETS_RECEIVED",
  );

  const { error: updErr } = await sb
    .from("projects")
    .update({
      status: "ASSETS_RECEIVED",
      visualization_scope: nextScope,
      updated_at: now.toISOString(),
    })
    .eq("id", projectId);

  if (updErr) {
    return jsonNoStore({ message: "Failed to record job claim.", detail: updErr.message }, 502);
  }

  await upsertProcessingJob(sb, {
    projectId,
    status: "processing",
    currentStageKey: "WORKER_CLAIMED",
    progress: 10,
    startedAt: now.toISOString(),
    errorMessage: null,
  });

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: String(project.owner_id),
    projectId,
    projectName: String(project.name ?? ""),
    message: `PropertyAI worker started processing (run ${runId.slice(0, 8)}).`,
    eventType: "worker_claimed",
  });

  return jsonNoStore({
    ok: true,
    idempotent: false,
    projectId,
    runId,
    workerId,
    attemptCount,
    leaseExpiresAt,
  });
}
