import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";
import { extractOpsMetadata } from "@/lib/workflow";

export async function GET(request: Request) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const sb = createServiceSupabase(auth.ctx.serviceKey);

  const [{ data: projects, error: projErr }, { data: profiles }, { data: files }, { data: jobs }, { data: worlds }] =
    await Promise.all([
      sb.from("projects").select("*").order("updated_at", { ascending: false }).limit(200),
      sb.from("profiles").select("id, email, first_name, last_name, company_name, phone"),
      sb.from("project_files").select("id, project_id, name, kind, category, size_bytes, storage_path, created_at"),
      sb.from("processing_jobs").select("*"),
      sb.from("worlds").select("id, project_id, status, share_slug, glb_path, updated_at"),
    ]);

  if (projErr) {
    console.error("[ops/projects] Supabase projects query failed", { message: projErr.message, code: (projErr as { code?: string }).code, details: (projErr as { details?: string }).details, hint: (projErr as { hint?: string }).hint });
    return jsonNoStore({ message: "Failed to load operations queue.", detail: projErr.message }, 502);
  }

  const profileById = new Map((profiles ?? []).map((p) => [String(p.id), p]));
  const jobByProject = new Map((jobs ?? []).map((j) => [String(j.project_id), j]));
  const worldByProject = new Map((worlds ?? []).map((w) => [String(w.project_id), w]));
  const filesByProject = new Map<string, Array<Record<string, unknown>>>();

  for (const f of files ?? []) {
    const pid = String(f.project_id);
    const list = filesByProject.get(pid) ?? [];
    list.push(f);
    filesByProject.set(pid, list);
  }

  const enriched = (projects ?? []).map((project) => {
    const pid = String(project.id);
    const owner = profileById.get(String(project.owner_id)) ?? null;
    const projectFiles = filesByProject.get(pid) ?? [];
    const sourceFiles = projectFiles.filter((f) => {
      const sp = String(f.storage_path ?? "");
      return !sp.includes("/worker/") && !sp.includes("/world/");
    });
    const ops = extractOpsMetadata(project.visualization_scope, project.status);

    return {
      id: pid,
      ownerId: project.owner_id,
      name: project.name,
      type: project.type,
      location: project.location,
      status: project.status,
      workflowState: ops.workflowState,
      ops,
      planWidthMeters: project.plan_width_meters,
      planLengthMeters: project.plan_length_meters,
      furnishingStyle: project.furnishing_style,
      floors: project.floors,
      submittedAt: project.submitted_at,
      createdAt: project.created_at,
      updatedAt: project.updated_at,
      owner: owner
        ? {
            id: owner.id,
            email: owner.email,
            firstName: owner.first_name,
            lastName: owner.last_name,
            companyName: owner.company_name,
            phone: owner.phone,
          }
        : null,
      sourceFileCount: sourceFiles.length,
      totalFileCount: projectFiles.length,
      processingJob: jobByProject.get(pid) ?? null,
      world: worldByProject.get(pid) ?? null,
    };
  });

  return jsonNoStore({
    ok: true,
    staff: {
      userId: auth.ctx.userId,
      email: auth.ctx.email,
      role: auth.ctx.role,
    },
    projects: enriched,
  });
}
