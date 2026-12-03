import { buildProductionPayload } from "@/lib/production-payload";
import { authenticateRequest, jsonNoStore } from "@/lib/server-auth";
import { createServiceSupabase, recordProjectActivity, upsertProcessingJob } from "@/lib/supabase-rest";
import { mergeOpsMetadata } from "@/lib/workflow";

type Row = Record<string, unknown>;

/**
 * Client submission endpoint.
 * Stores submitted status and puts the project into the internal /ops review
 * queue. Incoming submissions NEVER trigger automatic worker processing.
 */
export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  let projectId = "";
  try {
    const body = (await request.json()) as { projectId?: unknown };
    projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
  } catch {
    return jsonNoStore({ message: "Invalid submission request." }, 400);
  }
  if (!projectId) {
    return jsonNoStore({ message: "Project ID is required." }, 400);
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project, error: projErr } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (projErr || !project) {
    return jsonNoStore({ message: "You don't have access to this project." }, 404);
  }
  if (project.owner_id !== auth.ctx.userId && !auth.ctx.isStaff) {
    return jsonNoStore({ message: "You don't have access to this project." }, 404);
  }

  const status = String(project.status ?? "");
  if (status !== "DRAFT" && status !== "REVISION_REQUESTED") {
    return jsonNoStore({ message: "This project has already been submitted." }, 409);
  }

  const built = await buildProductionPayload(project as Row, {
    apikey: auth.ctx.serviceKey,
    Authorization: `Bearer ${auth.ctx.serviceKey}`,
  });
  if (!built.ok) {
    return jsonNoStore({ message: built.message }, built.status);
  }

  const now = new Date().toISOString();
  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: "PENDING_REVIEW",
      submittedAt: now,
      rejectionReason: null,
      workerError: null,
    },
    "SUBMITTED",
  );

  const { error: updateErr } = await sb
    .from("projects")
    .update({
      status: "SUBMITTED",
      submitted_at: now,
      visualization_scope: nextScope,
      updated_at: now,
    })
    .eq("id", projectId);

  if (updateErr) {
    return jsonNoStore(
      { message: "The submission could not be recorded.", detail: updateErr.message },
      502,
    );
  }

  await upsertProcessingJob(sb, {
    projectId,
    status: "queued",
    currentStageKey: "PENDING_INTERNAL_REVIEW",
    progress: 0,
    errorMessage: null,
  });

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message: "Project documents submitted for internal Crestion Labs review.",
    eventType: "project_submitted",
  });

  return jsonNoStore({
    ok: true,
    projectId,
    status: "SUBMITTED",
    workflowState: "PENDING_REVIEW",
  });
}
