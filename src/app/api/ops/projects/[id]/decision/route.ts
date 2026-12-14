import { buildProductionPayload } from "@/lib/productionPayload";
import { buildQueueMode } from "@/lib/buildQueue";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabaseRest";
import { extractOpsMetadata, mergeOpsMetadata } from "@/lib/workflow";

type Row = Record<string, unknown>;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonNoStore({ message: "Invalid JSON body." }, 400);
  }

  const action = String(body.action ?? "").trim().toLowerCase();
  if (!["approve", "reject", "request_changes"].includes(action)) {
    return jsonNoStore(
      { message: "Action must be 'approve', 'request_changes', or 'reject'." },
      400,
    );
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project, error: projErr } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (projErr || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const currentOps = extractOpsMetadata(project.visualization_scope, project.status);
  const now = new Date().toISOString();

  if (action === "approve") {
    if (
      (currentOps.workflowState === "WORKER_CLAIMED" || currentOps.workflowState === "PROCESSING") &&
      body.forceRequeue !== true
    ) {
      return jsonNoStore(
        { message: "A worker is currently processing this project." },
        409,
      );
    }

    // A value the founder typed must either be used or refused: silently
    // falling back to the client's figures would build the wrong model.
    const invalid = (
      [
        ["planWidthMeters", "Width", 2, 100],
        ["planLengthMeters", "Length", 2, 100],
        ["floors", "Floors", 1, 5],
        ["floorToFloorMeters", "Storey height", 2.2, 6],
      ] as const
    ).find(([key, , min, max]) => {
      const value = body[key];
      if (value === undefined || value === null || value === "") return false;
      return typeof value !== "number" || !Number.isFinite(value) || value < min || value > max;
    });
    if (invalid) {
      const [, label, min, max] = invalid;
      return jsonNoStore(
        { message: `${label} must be a number between ${min} and ${max}. Nothing was saved.` },
        400,
      );
    }

    const widthOverride =
      typeof body.planWidthMeters === "number" &&
      Number.isFinite(body.planWidthMeters) &&
      body.planWidthMeters >= 2 &&
      body.planWidthMeters <= 100
        ? body.planWidthMeters
        : null;
    const lengthOverride =
      typeof body.planLengthMeters === "number" &&
      Number.isFinite(body.planLengthMeters) &&
      body.planLengthMeters >= 2 &&
      body.planLengthMeters <= 100
        ? body.planLengthMeters
        : null;
    const styleOverride =
      typeof body.furnishingStyle === "string" && body.furnishingStyle.trim()
        ? body.furnishingStyle.trim().toLowerCase()
        : null;
    const floorsOverride =
      typeof body.floors === "number" && Number.isFinite(body.floors) && body.floors >= 1 && body.floors <= 5
        ? Math.round(body.floors)
        : null;
    const floorToFloorOverride =
      typeof body.floorToFloorMeters === "number" &&
      Number.isFinite(body.floorToFloorMeters) &&
      body.floorToFloorMeters >= 2.2 &&
      body.floorToFloorMeters <= 6.0
        ? body.floorToFloorMeters
        : null;
    const finishPreset =
      body.finishPreset && typeof body.finishPreset === "object"
        ? (body.finishPreset as Record<string, unknown>)
        : null;
    const variantOverride =
      typeof body.furnishingVariant === "number" &&
      Number.isFinite(body.furnishingVariant) &&
      body.furnishingVariant >= 0 &&
      body.furnishingVariant <= 3
        ? Math.round(body.furnishingVariant)
        : null;
    const notes = typeof body.notes === "string" ? body.notes.trim() : null;

    const checkProject: Row = {
      ...(project as Row),
      plan_width_meters: widthOverride ?? project.plan_width_meters,
      plan_length_meters: lengthOverride ?? project.plan_length_meters,
    };

    const built = await buildProductionPayload(
      checkProject,
      {
        apikey: auth.ctx.serviceKey,
        Authorization: `Bearer ${auth.ctx.serviceKey}`,
      },
      { allowUnmeasuredScale: true },
    );
    if (!built.ok) {
      return jsonNoStore({ message: built.message }, built.status);
    }

    const nextScope = mergeOpsMetadata(
      project.visualization_scope,
      {
        workflowState: "APPROVED_FOR_PROCESSING",
        reviewedBy: auth.ctx.userId,
        reviewedByEmail: auth.ctx.email,
        reviewedAt: now,
        decisionNotes: notes,
        rejectionReason: null,
        approvedWidthMeters: widthOverride ?? (project.plan_width_meters as number | null),
        approvedLengthMeters: lengthOverride ?? (project.plan_length_meters as number | null),
        approvedFurnishingStyle: styleOverride ?? String(project.furnishing_style ?? "modern"),
        approvedNumFloors: floorsOverride ?? Math.max(1, Number(project.floors ?? 1) || 1),
        approvedFloorToFloorMeters:
          floorToFloorOverride ?? currentOps.approvedFloorToFloorMeters ?? null,
        approvedFinishPreset: finishPreset ?? currentOps.approvedFinishPreset ?? null,
        furnishingVariant: variantOverride ?? currentOps.furnishingVariant ?? 0,
        // The proposal has now been replaced by an explicitly confirmed value.
        scaleProposal: null,
        scaleConfirmation: {
          source: "operations",
          by: auth.ctx.userId,
          email: auth.ctx.email,
          at: now,
          widthMeters: widthOverride ?? (project.plan_width_meters as number | null),
          lengthMeters: lengthOverride ?? (project.plan_length_meters as number | null),
          floorToFloorMeters: floorToFloorOverride ?? null,
          numFloors: floorsOverride ?? Math.max(1, Number(project.floors ?? 1) || 1),
        },
        // A new approval gets a fresh retry budget (WORKER_MAX_ATTEMPTS).
        attemptCount: 0,
        workerErrorCode: null,
        workerId: null,
        runId: null,
        leaseExpiresAt: null,
        workerStage: "APPROVED_FOR_WORKER",
        workerStageLabel: "Approved for local PropertyAI worker",
        workerProgress: 5,
        workerError: null,
      },
      "REVIEWING",
    );

    const patch: Record<string, unknown> = {
      status: "REVIEWING",
      visualization_scope: nextScope,
      updated_at: now,
    };
    if (widthOverride !== null) patch.plan_width_meters = widthOverride;
    if (lengthOverride !== null) patch.plan_length_meters = lengthOverride;
    if (styleOverride !== null) patch.furnishing_style = styleOverride;
    if (floorsOverride !== null) patch.floors = floorsOverride;

    const { error: updErr } = await sb.from("projects").update(patch).eq("id", projectId);
    if (updErr) {
      return jsonNoStore({ message: "Could not approve project.", detail: updErr.message }, 502);
    }

    // BUILD_QUEUE=jobs: the approval also becomes a build_jobs row that the
    // desktop admin app claims atomically. Idempotent per approval stamp.
    let buildJobId: string | null = null;
    if (buildQueueMode() === "jobs") {
      const { data: job, error: enqueueErr } = await sb.rpc("enqueue_build_job", {
        p_project_id: projectId,
        p_renderer: body.renderer === "ue5" ? "ue5" : "threejs",
        p_approval_stamp: now,
        p_settings: (nextScope as { ops?: unknown }).ops ?? {},
      });
      if (enqueueErr) {
        console.error("[ops/decision] enqueue_build_job failed", { projectId, detail: enqueueErr.message, code: enqueueErr.code });
        return jsonNoStore(
          {
            message:
              "Approved, but the build queue refused the job. Is the build_jobs migration applied, and is another build of this project still running?",
            detail: enqueueErr.message,
          },
          502,
        );
      }
      buildJobId = (job as { id?: string } | null)?.id ?? null;
      console.log("[ops/decision] approved", { projectId, buildJobId, buildQueueMode: buildQueueMode() });
    }

    await upsertProcessingJob(sb, {
      projectId,
      status: "queued",
      currentStageKey: "APPROVED_FOR_WORKER",
      progress: 5,
      errorMessage: null,
    });

    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: auth.ctx.userId,
      projectId,
      projectName: String(project.name ?? ""),
      message: "Project approved by operations team and queued for 3D reconstruction.",
      eventType: "ops_approved",
    });

    return jsonNoStore({
      ok: true,
      projectId,
      status: "REVIEWING",
      workflowState: "APPROVED_FOR_PROCESSING",
      buildJobId,
    });
  }

  // reject or request_changes
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!reason) {
    return jsonNoStore(
      { message: "Provide a clear reason or correction note for the client." },
      400,
    );
  }

  const workflowState = action === "reject" ? "REJECTED" : "CHANGES_REQUESTED";
  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState,
      reviewedBy: auth.ctx.userId,
      reviewedByEmail: auth.ctx.email,
      reviewedAt: now,
      rejectionReason: reason,
      decisionNotes: reason,
      workerError: null,
      leaseExpiresAt: null,
    },
    "DRAFT",
  );

  // Returning status to 'DRAFT' allows the client to upload revised PDFs cleanly
  // both before and after ops-worker-lifecycle.sql is executed.
  const { error: updErr } = await sb
    .from("projects")
    .update({
      status: "DRAFT",
      visualization_scope: nextScope,
      updated_at: now,
    })
    .eq("id", projectId);

  if (updErr) {
    return jsonNoStore({ message: "Could not update project.", detail: updErr.message }, 502);
  }

  await upsertProcessingJob(sb, {
    projectId,
    status: "failed",
    currentStageKey: workflowState,
    progress: 0,
    errorMessage: reason,
  });

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message:
      action === "reject"
        ? `Submission rejected: ${reason}`
        : `Revision requested: ${reason}`,
    eventType: action === "reject" ? "ops_rejected" : "ops_changes_requested",
  });

  return jsonNoStore({
    ok: true,
    projectId,
    status: "DRAFT",
    workflowState,
    reason,
  });
}
