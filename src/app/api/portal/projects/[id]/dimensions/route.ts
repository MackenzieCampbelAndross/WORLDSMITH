import { authenticateRequest, jsonNoStore } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabaseRest";
import { extractOpsMetadata, mergeOpsMetadata, type OpsWorkflowState } from "@/lib/workflow";

/**
 * Records the building dimensions a client confirms for their own project.
 *
 * This is only accepted while the project is paused waiting for that exact
 * information (`NEEDS_SCALE_CONFIRMATION`). A client can never use it to push a
 * draft or a submitted project into processing, and it never bypasses founder
 * approval: the founder approval already happened before the worker claimed the
 * project, and the job paused solely because the drawings did not state a
 * verifiable scale.
 */
const BLOCKED_STATES: readonly OpsWorkflowState[] = [
  "WORKER_CLAIMED",
  "PROCESSING",
  "QUALITY_INSPECTION",
  "PUBLISHED",
];

const numberInRange = (value: unknown, min: number, max: number): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return Math.round(value * 100) / 100;
};

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonNoStore({ message: "Invalid JSON body." }, 400);
  }

  const widthMeters = numberInRange(body.widthMeters, 2, 120);
  const lengthMeters = numberInRange(body.lengthMeters, 2, 120);
  const floors = numberInRange(body.floors, 1, 8);
  const floorToFloorMeters = numberInRange(body.floorToFloorMeters, 2.2, 6);

  if (widthMeters === null || lengthMeters === null) {
    return jsonNoStore(
      {
        message:
          "Enter the building's outer width and depth in metres (between 2 m and 120 m).",
      },
      400,
    );
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project, error } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }
  if (String(project.owner_id) !== auth.ctx.userId) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  if (BLOCKED_STATES.includes(ops.workflowState)) {
    return jsonNoStore(
      {
        message:
          "This project is currently being processed. Dimensions can be updated once processing pauses or finishes.",
      },
      409,
    );
  }
  if (ops.workflowState !== "NEEDS_SCALE_CONFIRMATION") {
    return jsonNoStore(
      {
        message:
          "Dimensions can only be confirmed here when the studio has asked you for them.",
      },
      409,
    );
  }

  const now = new Date().toISOString();
  const resolvedFloors = floors === null ? Math.max(1, Number(project.floors ?? 1) || 1) : Math.round(floors);

  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: "APPROVED_FOR_PROCESSING",
      scaleProposal: null,
      scaleConfirmation: {
        source: "client",
        by: auth.ctx.userId,
        email: auth.ctx.email,
        at: now,
        widthMeters,
        lengthMeters,
        floorToFloorMeters: floorToFloorMeters ?? undefined,
        numFloors: resolvedFloors,
      },
      approvedWidthMeters: widthMeters,
      approvedLengthMeters: lengthMeters,
      approvedNumFloors: resolvedFloors,
      approvedFloorToFloorMeters:
        floorToFloorMeters ?? ops.approvedFloorToFloorMeters ?? null,
      workerId: null,
      attemptCount: 0,
      workerErrorCode: null,
      runId: null,
      leaseExpiresAt: null,
      workerStage: "APPROVED_FOR_WORKER",
      workerStageLabel: "Dimensions confirmed — queued for reconstruction",
      workerProgress: 5,
      workerError: null,
      workerMessage: null,
      workerLogs: [
        ...(ops.workerLogs ?? []),
        `[${now}] Client confirmed outer dimensions ${widthMeters} m x ${lengthMeters} m (${resolvedFloors} storey).`,
      ],
    },
    "REVIEWING",
  );

  const { error: updErr } = await sb
    .from("projects")
    .update({
      status: "REVIEWING",
      plan_width_meters: widthMeters,
      plan_length_meters: lengthMeters,
      floors: resolvedFloors,
      visualization_scope: nextScope,
      updated_at: now,
    })
    .eq("id", projectId);

  if (updErr) {
    return jsonNoStore(
      { message: "Could not record the confirmed dimensions.", detail: updErr.message },
      502,
    );
  }

  await upsertProcessingJob(sb, {
    projectId,
    status: "queued",
    currentStageKey: "APPROVED_FOR_WORKER",
    progress: 5,
    errorMessage: null,
  });

  await recordProjectActivity(sb, {
    ownerId: auth.ctx.userId,
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message: `Dimensions confirmed by the client (${widthMeters} m × ${lengthMeters} m). Reconstruction is queued.`,
    eventType: "scale_confirmed_by_client",
  });

  return jsonNoStore({
    ok: true,
    projectId,
    status: "REVIEWING",
    workflowState: "APPROVED_FOR_PROCESSING",
    approvedWidthMeters: widthMeters,
    approvedLengthMeters: lengthMeters,
  });
}
