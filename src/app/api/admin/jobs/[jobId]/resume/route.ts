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
    .select("id,status,approved_settings")
    .eq("id", jobId)
    .maybeSingle();
  if (fetchErr || !existing) return jsonNoStore({ message: "Job not found." }, 404);

  const settings = (existing.approved_settings as Record<string, unknown> | null) ?? {};
  const ctrl = (settings._control as Record<string, unknown> | undefined) ?? {};
  const nextSettings = {
    ...settings,
    _control: {
      ...ctrl,
      paused: false,
      pausedAt: null,
    },
  };

  const { data: updated, error: updErr } = await sb
    .from("build_jobs")
    .update({
      status: "queued",
      approved_settings: nextSettings,
    })
    .eq("id", jobId)
    .select("*,project:projects(id,name,status)")
    .single();

  if (updErr) return jsonNoStore({ message: `Could not resume job: ${updErr.message}` }, 502);
  return jsonNoStore({ ok: true, job: updated });
}
