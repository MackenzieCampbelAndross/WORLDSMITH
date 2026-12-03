import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { SUPABASE_URL } from "@/lib/supabase-config";

export const PROJECT_FILES_BUCKET = "project-files";

export function createServiceSupabase(serviceKey: string): SupabaseClient {
  return createClient(SUPABASE_URL, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function createSignedDownloadUrls(
  sb: SupabaseClient,
  paths: string[],
  expiresInSeconds = 3600,
): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return {};
  const { data, error } = await sb.storage
    .from(PROJECT_FILES_BUCKET)
    .createSignedUrls(unique, expiresInSeconds);
  if (error || !data) return {};
  const out: Record<string, string> = {};
  for (const item of data) {
    if (item.path && item.signedUrl) {
      out[item.path] = item.signedUrl;
    }
  }
  return out;
}

export async function createSignedUploadUrlMap(
  sb: SupabaseClient,
  paths: string[],
): Promise<Record<string, { signedUrl: string; path: string; token: string }>> {
  const unique = [...new Set(paths.filter(Boolean))];
  const out: Record<string, { signedUrl: string; path: string; token: string }> = {};
  for (const path of unique) {
    const { data, error } = await sb.storage
      .from(PROJECT_FILES_BUCKET)
      .createSignedUploadUrl(path, { upsert: true });
    if (error || !data?.signedUrl) {
      throw new Error(
        `Failed to create signed upload URL for ${path}: ${error?.message ?? "unknown error"}`,
      );
    }
    out[path] = {
      signedUrl: data.signedUrl,
      path: data.path,
      token: data.token,
    };
  }
  return out;
}

export async function recordProjectActivity(
  sb: SupabaseClient,
  input: {
    ownerId: string;
    actorId?: string | null;
    projectId: string;
    projectName: string;
    message: string;
    eventType: string;
  },
): Promise<void> {
  await sb.from("activity").insert({
    owner_id: input.ownerId,
    actor_id: input.actorId ?? input.ownerId,
    project_id: input.projectId,
    project_name: input.projectName,
    message: input.message,
    event_type: input.eventType,
  });
}

export async function upsertProcessingJob(
  sb: SupabaseClient,
  input: {
    projectId: string;
    status: "queued" | "processing" | "review" | "completed" | "failed";
    currentStageKey?: string | null;
    progress?: number;
    startedAt?: string | null;
    completedAt?: string | null;
    errorMessage?: string | null;
  },
): Promise<void> {
  const row: Record<string, unknown> = {
    project_id: input.projectId,
    status: input.status,
    updated_at: new Date().toISOString(),
  };
  if (input.currentStageKey !== undefined) row.current_stage_key = input.currentStageKey;
  if (input.progress !== undefined) row.progress = Math.max(0, Math.min(100, Math.round(input.progress)));
  if (input.startedAt !== undefined) row.started_at = input.startedAt;
  if (input.completedAt !== undefined) row.completed_at = input.completedAt;
  if (input.errorMessage !== undefined) row.error_message = input.errorMessage;

  const { error } = await sb
    .from("processing_jobs")
    .upsert(row, { onConflict: "project_id" });
  if (error) {
    console.error("[processing_jobs] upsert warning:", error.message);
  }
}
