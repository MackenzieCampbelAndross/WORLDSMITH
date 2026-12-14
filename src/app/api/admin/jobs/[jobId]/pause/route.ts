import { isUuid } from "@/lib/buildQueue";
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
    .select("id,status,progress,approved_settings")
    .eq("id", jobId)
    .maybeSingle();
  if (fetchErr || !existing) return jsonNoStore({ message: "Job not found." }, 404);

  if (["ready", "failed", "cancelled"].includes(String(existing.status))) {
    return jsonNoStore({ message: `Cannot pause a ${existing.status} job.` }, 409);
  }

  const settings = (existing.approved_settings as Record<string, unknown> | null) ?? {};
  const ctrl = (settings._control as Record<string, unknown> | undefined) ?? {};
  const nextSettings = {
    ...settings,
    _control: {
      ...ctrl,
      paused: true,
      pausedAt: new Date().toISOString(),
      pausedProgress: existing.progress ?? 0,
    },
  };

  // Keep DB status 'queued' (compatible with all DB check constraints) while
  // _control.paused = true prevents auto-claim until resumed.
  const { data: updated, error: updErr } = await sb
    .from("build_jobs")
    .update({
      status: "queued",
      locked_at: null,
      locked_by: null,
      lease_expires_at: null,
      approved_settings: nextSettings,
    })
    .eq("id", jobId)
    .select("*,project:projects(id,name,status)")
    .single();

  if (updErr) return jsonNoStore({ message: `Could not pause job: ${updErr.message}` }, 502);
  return jsonNoStore({ ok: true, job: updated });
}
