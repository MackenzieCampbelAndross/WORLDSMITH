import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid, projectStateForJob, type BuildJobRow } from "@/lib/buildQueue";
import { recordProjectActivity, upsertProcessingJob } from "@/lib/supabaseRest";
import { mergeOpsMetadata } from "@/lib/workflow";

export type MirrorOutcome =
  | { ok: true; jobId: string; projectStatus: string; workflowState: string; progress: number }
  | { ok: false; status: number; message: string; detail?: string };

/**
 * Copies a build job's state onto the project row (status + ops metadata +
 * processing_jobs) so the client portal and ops views stay in sync while
 * build_jobs remains the source of truth.
 */
export async function mirrorJobStateToProject(sb: SupabaseClient, jobId: string): Promise<MirrorOutcome> {
  if (!isUuid(jobId)) return { ok: false, status: 400, message: "Invalid job id." };

  const { data: jobData } = await sb.from("build_jobs").select("*").eq("id", jobId).maybeSingle();
  if (!jobData) return { ok: false, status: 404, message: "Job not found." };
  const job = jobData as BuildJobRow;

  const { data: project } = await sb.from("projects").select("*").eq("id", job.project_id).maybeSingle();
  if (!project) return { ok: false, status: 404, message: "Project not found." };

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
  if (error) return { ok: false, status: 502, message: "Could not mirror job state.", detail: error.message };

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
  return { ok: true, jobId, ...mapped };
}

export function rpcErrorResponseMeta(message: string): { status: number; errorCode: string | null } {
  const m = /^([A-Z_]+):/.exec(message.trim());
  const errorCode = m ? m[1] : null;
  const status = errorCode === "LEASE_LOST" ? 409 : errorCode ? 400 : 502;
  return { status, errorCode };
}
