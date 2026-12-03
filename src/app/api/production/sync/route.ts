import { authenticateRequest, jsonNoStore } from "@/lib/server-auth";
import { createServiceSupabase } from "@/lib/supabase-rest";
import { extractOpsMetadata, OPS_STATE_LABELS } from "@/lib/workflow";

/**
 * Polls authoritative production state directly from Supabase (shared database),
 * never attempting inbound connections to the founder's laptop behind NAT.
 */
export async function POST(request: Request) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  let projectId = "";
  try {
    const body = (await request.json()) as { projectId?: unknown };
    projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
  } catch {
    return jsonNoStore({ message: "Invalid sync request." }, 400);
  }
  if (!projectId) {
    return jsonNoStore({ message: "Project ID is required." }, 400);
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project, error } = await sb
    .from("projects")
    .select("id, owner_id, status, visualization_scope, updated_at")
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project) {
    return jsonNoStore({ message: "You don't have access to this project." }, 404);
  }
  if (project.owner_id !== auth.ctx.userId && !auth.ctx.isStaff) {
    return jsonNoStore({ message: "You don't have access to this project." }, 404);
  }

  const [{ data: job }, { data: world }] = await Promise.all([
    sb.from("processing_jobs").select("*").eq("project_id", projectId).maybeSingle(),
    sb.from("worlds").select("status").eq("project_id", projectId).maybeSingle(),
  ]);

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const stage =
    ops.workerStageLabel ||
    (job?.current_stage_key ? String(job.current_stage_key).replaceAll("_", " ") : null) ||
    OPS_STATE_LABELS[ops.workflowState];

  const published = project.status === "COMPLETED" && world?.status === "ready";

  return jsonNoStore({
    ok: true,
    synced: true,
    status: project.status,
    workflowState: ops.workflowState,
    stage,
    progress: typeof ops.workerProgress === "number" ? ops.workerProgress : (job?.progress ?? 0),
    delivered: published,
    error: ops.rejectionReason || ops.workerError || job?.error_message || null,
  });
}
