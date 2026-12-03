import { siteBase } from "@/lib/delivery";
import { jsonNoStore, requireStaff } from "@/lib/server-auth";
import {
  createServiceSupabase,
  PROJECT_FILES_BUCKET,
  recordProjectActivity,
  upsertProcessingJob,
} from "@/lib/supabase-rest";
import { extractOpsMetadata, mergeOpsMetadata } from "@/lib/workflow";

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
  if (!["publish", "reject_output", "requeue"].includes(action)) {
    return jsonNoStore(
      { message: "Action must be 'publish', 'reject_output', or 'requeue'." },
      400,
    );
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const [{ data: project, error: projErr }, { data: world }] = await Promise.all([
    sb.from("projects").select("*").eq("id", projectId).maybeSingle(),
    sb.from("worlds").select("*").eq("project_id", projectId).maybeSingle(),
  ]);

  if (projErr || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  const now = new Date().toISOString();

  if (action === "publish") {
    const glbPath = ops.assetManifest?.glbPath || world?.glb_path || "";
    if (!glbPath) {
      return jsonNoStore(
        { message: "Cannot publish: no reconstructed scene.glb asset has been uploaded yet." },
        422,
      );
    }

    // Verify GLB exists in private project-files storage bucket
    const { data: signed, error: signErr } = await sb.storage
      .from(PROJECT_FILES_BUCKET)
      .createSignedUrl(glbPath, 60);
    if (signErr || !signed?.signedUrl) {
      return jsonNoStore(
        { message: "Cannot publish: reconstructed scene.glb is missing from storage." },
        422,
      );
    }

    const origin = siteBase(request);
    const slug =
      world?.share_slug && String(world.share_slug).length >= 8
        ? String(world.share_slug)
        : crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    const shareUrl = `${origin}/share/${slug}`;
    const embedUrl = `${origin}/embed/${slug}`;

    const worldValues = {
      project_id: projectId,
      status: "ready",
      glb_path: glbPath,
      share_slug: slug,
      world_url: shareUrl,
      embed_url: embedUrl,
      source_available: true,
      updated_at: now,
    };

    const worldRes = world?.id
      ? await sb.from("worlds").update(worldValues).eq("id", world.id)
      : await sb.from("worlds").insert(worldValues);
    if (worldRes.error) {
      return jsonNoStore(
        { message: "Failed to mark world ready.", detail: worldRes.error.message },
        502,
      );
    }

    const nextScope = mergeOpsMetadata(
      project.visualization_scope,
      {
        workflowState: "PUBLISHED",
        qaReviewedBy: auth.ctx.userId,
        qaReviewedByEmail: auth.ctx.email,
        qaReviewedAt: now,
        qaNotes: notes || null,
        publishedBy: auth.ctx.userId,
        publishedByEmail: auth.ctx.email,
        publishedAt: now,
        workerStage: "PUBLISHED",
        workerStageLabel: "Published to client portal",
        workerProgress: 100,
      },
      "COMPLETED",
    );

    const { error: updErr } = await sb
      .from("projects")
      .update({
        status: "COMPLETED",
        world_url: shareUrl,
        visualization_scope: nextScope,
        updated_at: now,
      })
      .eq("id", projectId);

    if (updErr) {
      return jsonNoStore(
        { message: "World published but project status update failed.", detail: updErr.message },
        502,
      );
    }

    await upsertProcessingJob(sb, {
      projectId,
      status: "completed",
      currentStageKey: "PUBLISHED",
      progress: 100,
      completedAt: now,
      errorMessage: null,
    });

    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: auth.ctx.userId,
      projectId,
      projectName: String(project.name ?? ""),
      message: "Your 3D world passed quality review and is ready to enter.",
      eventType: "world_ready",
    });

    return jsonNoStore({
      ok: true,
      projectId,
      status: "COMPLETED",
      workflowState: "PUBLISHED",
      world: worldValues,
    });
  }

  // reject_output or requeue
  const reason = notes || "Output failed internal quality inspection.";
  if (world?.id) {
    await sb.from("worlds").update({ status: "failed", updated_at: now }).eq("id", world.id);
  }

  const isRequeue = action === "requeue";
  const nextProjectStatus = isRequeue ? "REVIEWING" : "DRAFT";
  const nextWorkflowState = isRequeue ? "APPROVED_FOR_PROCESSING" : "QA_FAILED";

  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: nextWorkflowState,
      qaReviewedBy: auth.ctx.userId,
      qaReviewedByEmail: auth.ctx.email,
      qaReviewedAt: now,
      qaNotes: reason,
      rejectionReason: isRequeue ? null : reason,
      leaseExpiresAt: null,
      workerStage: isRequeue ? "APPROVED_FOR_WORKER" : "QA_FAILED",
      workerStageLabel: isRequeue
        ? "Re-queued for local PropertyAI worker"
        : "Quality check failed",
      workerProgress: isRequeue ? 5 : 0,
    },
    nextProjectStatus,
  );

  await sb
    .from("projects")
    .update({
      status: nextProjectStatus,
      visualization_scope: nextScope,
      updated_at: now,
    })
    .eq("id", projectId);

  await upsertProcessingJob(sb, {
    projectId,
    status: isRequeue ? "queued" : "failed",
    currentStageKey: nextWorkflowState,
    progress: isRequeue ? 5 : 0,
    errorMessage: isRequeue ? null : reason,
  });

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message: isRequeue
      ? `Operations re-queued reconstruction: ${reason}`
      : `Quality review requested revised plans: ${reason}`,
    eventType: isRequeue ? "ops_requeued" : "ops_qa_failed",
  });

  return jsonNoStore({
    ok: true,
    projectId,
    status: nextProjectStatus,
    workflowState: nextWorkflowState,
  });
}
