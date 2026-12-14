import { mirrorJobStateToProject } from "@/lib/jobMirror";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

/**
 * Copies a build job's state onto the project row (status + ops metadata +
 * processing_jobs) so the unchanged client portal and the admin dashboard show
 * the same progress they always did.
 */
export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const res = await mirrorJobStateToProject(sb, jobId);
  if (!res.ok) {
    return jsonNoStore({ message: res.message, ...(res.detail ? { detail: res.detail } : {}) }, res.status);
  }
  return jsonNoStore(res);
}
