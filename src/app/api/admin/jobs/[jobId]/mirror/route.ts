import { isUuid, projectStateForJob, type BuildJobRow } from "@/lib/buildQueue";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase, recordProjectActivity, upsertProcessingJob } from "@/lib/supabaseRest";
import { mergeOpsMetadata } from "@/lib/workflow";

/**
 * Copies a build job's state onto the project row (status + ops metadata +
 * processing_jobs) so the unchanged client portal and the admin dashboard show
 * the same progress they always did. The job row stays the source of truth;
 * this route only reads it. Called by the desktop app after each transition.
 */
export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;
  if (!isUuid(jobId)) return jsonNoStore({ message: "Invalid job id." }, 400);

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: jobData } = await sb.from("build_jobs").select("*").eq("id", jobId).maybeSingle();
  if (!jobData) return jsonNoStore({ message: "Job not found." }, 404);
  const job = jobData as BuildJobRow;

  const { data: project } = await sb.from("projects").select("*").eq("id", job.project_id).maybeSingle();
  if (!project) return jsonNoStore({ message: "Project not found." }, 404);

  const mapped = projectStateForJob(job.status);
  const now = new Date().toISOString();
  const errorMessage =
    job.status === "failed"
      ? String((job.error_detail as { message?: string } | null)?.message ?? job.error_code ?? "failed")
      : null;
  const nextScope = mergeOpsMetadata(
    project.visualization_scope,
    {
      workflowState: mapped.workflowState as never,
      workerId: job.locked_by,
      runId: job.id,
      attemptCount: job.attempts,
      leaseExpiresAt: job.lease_expires_at,
      lastHeartbeatAt: now,
      workerStage: job.status.toUpperCase(),
      workerStageLabel: `Desktop build: ${job.status}`,
      workerProgress: mapped.progress,
      workerError: errorMessage,
      workerErrorCode: job.error_code,
    },
    mapped.projectStatus,
  );
  const { error } = await sb
    .from("projects")
    .update({ status: mapped.projectStatus, visualization_scope: nextScope, updated_at: now })
    .eq("id", job.project_id);
  if (error) return jsonNoStore({ message: "Could not mirror job state.", detail: error.message }, 502);

  await upsertProcessingJob(sb, {
    projectId: job.project_id,
    status:
      job.status === "ready" ? "review" : job.status === "failed" ? "failed" : job.status === "queued" ? "queued" : "processing",
    currentStageKey: job.status.toUpperCase(),
    progress: mapped.progress,
    errorMessage,
  });
  if (job.status === "ready") {
    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: String(project.owner_id),
      projectId: job.project_id,
      projectName: String(project.name ?? ""),
      message: "3D reconstruction complete. Awaiting quality inspection before publication.",
      eventType: "worker_completed",
    });
  }
  return jsonNoStore({ ok: true, jobId, ...mapped });
}
