import { isUuid } from "@/lib/buildQueue";
import { resolveReadyScenes } from "@/lib/sceneDelivery";
import { authenticateRequest, jsonNoStore } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

/**
 * The published scene for a project the caller owns (or any project, for
 * staff). Only `ready` scene_versions are returned, with short-lived signed
 * URLs from the private `scenes` bucket. `scene: null` means the project has
 * no published scene_version yet, and the page falls back to the legacy
 * worlds.glb_path delivery.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;
  const { id: projectId } = await context.params;
  if (!isUuid(projectId)) return jsonNoStore({ message: "Project not found." }, 404);

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project } = await sb.from("projects").select("id,owner_id").eq("id", projectId).maybeSingle();
  if (!project || (!auth.ctx.isStaff && String(project.owner_id) !== auth.ctx.userId)) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const delivery = await resolveReadyScenes(sb, projectId);
  return jsonNoStore({ scene: delivery.primary, ue5: delivery.ue5 });
}
