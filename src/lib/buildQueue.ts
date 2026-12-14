import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Which build queue feeds the builders (DECISIONS.md D-003).
 *
 * - "legacy" (default): founder approval marks the project row; worker.py
 *   polls /api/worker/jobs and claims with compare-and-set. Nothing changes
 *   for a deployment that has not applied the build_jobs migration.
 * - "jobs": founder approval enqueues a row in public.build_jobs; the Electron
 *   admin app claims it with claim_next_build_job (FOR UPDATE SKIP LOCKED).
 *   /api/worker/jobs then returns an empty queue so the two can never build
 *   the same project.
 *
 * Exactly one is active. Switching back is setting BUILD_QUEUE=legacy.
 */
export type BuildQueueMode = "legacy" | "jobs";

export function buildQueueMode(): BuildQueueMode {
  return process.env.BUILD_QUEUE?.trim().toLowerCase() === "legacy" ? "legacy" : "jobs";
}

export const SCENES_BUCKET = "scenes";

/** Files a build may upload for one scene_version (target storage layout). */
export const SCENE_OUTPUT_FILES = [
  "scene.glb",
  "thumbnail.webp",
  "validation.json",
  "scene_spec.json",
  "plan.json",
  "collision.json",
  "regression.png",
  "ue5_build.zip",
  "ue5_stream.json",
  "ue5_flythrough.mp4",
] as const;

export type SceneOutputFile = (typeof SCENE_OUTPUT_FILES)[number];

export function isSceneOutputFile(name: string): name is SceneOutputFile {
  return (SCENE_OUTPUT_FILES as readonly string[]).includes(name);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** scenes/{org_id}/{project_id}/{scene_version}/{file} (bucket-relative). */
export function sceneObjectPath(
  orgId: string,
  projectId: string,
  sceneVersionId: string,
  file: SceneOutputFile,
): string {
  for (const part of [orgId, projectId, sceneVersionId]) {
    if (!isUuid(part)) throw new Error(`Not a uuid: ${part}`);
  }
  return `${orgId}/${projectId}/${sceneVersionId}/${file}`;
}

export interface BuildJobRow {
  id: string;
  project_id: string;
  org_id: string;
  drawing_version: number;
  renderer: "threejs" | "ue5";
  status: string;
  attempts: number;
  max_attempts: number;
  locked_by: string | null;
  lease_expires_at: string | null;
  scene_version_id: string | null;
  error_code: string | null;
  error_detail: Record<string, unknown> | null;
}

/** The job, if `workerId` currently holds a live lease on it. */
export async function leasedJob(
  sb: SupabaseClient,
  jobId: string,
  workerId: string,
): Promise<{ ok: true; job: BuildJobRow } | { ok: false; status: number; message: string }> {
  if (!isUuid(jobId)) return { ok: false, status: 400, message: "Invalid job id." };
  const { data, error } = await sb.from("build_jobs").select("*").eq("id", jobId).maybeSingle();
  if (error) return { ok: false, status: 502, message: `Could not read the job: ${error.message}` };
  if (!data) return { ok: false, status: 404, message: "Job not found." };
  const job = data as BuildJobRow;
  const live = job.lease_expires_at ? Date.parse(job.lease_expires_at) > Date.now() : false;
  if (job.locked_by !== workerId || !live || ["ready", "failed", "cancelled", "queued"].includes(job.status)) {
    return { ok: false, status: 409, message: `LEASE_LOST: job is not leased to ${workerId}.` };
  }
  return { ok: true, job };
}

/** Maps a build job status onto the existing project status / ops state so
 *  the client portal and admin dashboard keep working unchanged. */
export function projectStateForJob(status: string): {
  projectStatus: string;
  workflowState: string;
  progress: number;
} {
  switch (status) {
    case "queued":
      return { projectStatus: "REVIEWING", workflowState: "APPROVED_FOR_PROCESSING", progress: 5 };
    case "claimed":
      return { projectStatus: "ASSETS_RECEIVED", workflowState: "WORKER_CLAIMED", progress: 10 };
    case "ready":
      return { projectStatus: "INTERNAL_REVIEW", workflowState: "QUALITY_INSPECTION", progress: 95 };
    case "failed":
    case "cancelled":
      return { projectStatus: "REVIEWING", workflowState: "FAILED", progress: 0 };
    default: {
      const order = ["parsing", "reconstructing", "furnishing", "optimizing", "validating", "uploading"];
      const idx = Math.max(0, order.indexOf(status));
      return { projectStatus: "PROCESSING", workflowState: "PROCESSING", progress: 20 + idx * 12 };
    }
  }
}
