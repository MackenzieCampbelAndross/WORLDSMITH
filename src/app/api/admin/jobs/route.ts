import { isUuid } from "@/lib/buildQueue";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

/**
 * Unified Desktop Application read endpoint:
 * - GET /api/admin/jobs -> lists build_jobs with project info
 * - GET /api/admin/jobs?projectId=<uuid>&scenes=1 -> lists scene_versions for a project
 */
export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const projectId = url.searchParams.get("projectId")?.trim() ?? "";
  const wantScenes = url.searchParams.get("scenes") === "1";

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  if (wantScenes) {
    if (!isUuid(projectId)) return jsonNoStore({ message: "Valid projectId is required." }, 400);
    const { data, error } = await sb
      .from("scene_versions")
      .select("*")
      .eq("project_id", projectId)
      .order("version", { ascending: false })
      .limit(20);
    if (error) return jsonNoStore({ message: `Could not read scene versions: ${error.message}` }, 502);
    return jsonNoStore({ ok: true, scenes: data ?? [] });
  }

  const { data, error } = await sb
    .from("build_jobs")
    .select("*,project:projects(id,name,status)")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return jsonNoStore({ message: `Could not list build jobs: ${error.message}` }, 502);
  return jsonNoStore({ ok: true, jobs: data ?? [] });
}
