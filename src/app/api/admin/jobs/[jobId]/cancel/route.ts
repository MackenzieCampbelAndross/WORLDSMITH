import { isUuid } from "@/lib/buildQueue";
import { mirrorJobStateToProject } from "@/lib/jobMirror";
import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

export async function POST(request: Request, ctx: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const { jobId } = await ctx.params;
  if (!isUuid(jobId)) return jsonNoStore({ message: "Valid jobId is required." }, 400);

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: existing, error: fetchErr } = await sb
    .from("build_jobs")
    .select("id,status,approved_settings")
    .eq("id", jobId)
    .maybeSingle();
  if (fetchErr || !existing) return jsonNoStore({ message: "Job not found." }, 404);

  if (existing.status === "ready") {
    return jsonNoStore({ message: "Completed jobs cannot be cancelled." }, 409);
  }

  const settings = (existing.approved_settings as Record<string, unknown> | null) ?? {};
  const ctrl = (settings._control as Record<string, unknown> | undefined) ?? {};
  const nextSettings = {
    ...settings,
    _control: { ...ctrl, paused: false },
  };

  const { data: updated, error: updErr } = await sb
    .from("build_jobs")
    .update({
      status: "cancelled",
      locked_at: null,
      locked_by: null,
      lease_expires_at: null,
      approved_settings: nextSettings,
      error_detail: { message: "Cancelled by admin" },
    })
    .eq("id", jobId)
    .select("*,project:projects(id,name,status)")
    .single();

  if (updErr) return jsonNoStore({ message: `Could not cancel job: ${updErr.message}` }, 502);
  await mirrorJobStateToProject(sb, jobId).catch(() => undefined);
  return jsonNoStore({ ok: true, job: updated });
}
