import { leasedJob } from "@/lib/buildQueue";
import { buildProductionPayload } from "@/lib/productionPayload";
import { jsonNoStore, requireStaff, serviceHeaders } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";

/**
 * Short-lived signed download URLs for a leased job's source drawings.
 * Called by the Electron admin app with the signed-in staff member's JWT; the
 * service role never leaves this server.
 */
export async function POST(request: Request, context: { params: Promise<{ jobId: string }> }) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;
  const { jobId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as { workerId?: unknown };
  const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
  if (!workerId) return jsonNoStore({ message: "workerId is required." }, 400);

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const leased = await leasedJob(sb, jobId, workerId);
  if (!leased.ok) return jsonNoStore({ message: leased.message, errorCode: "LEASE_LOST" }, leased.status);

  const { data: project, error } = await sb
    .from("projects")
    .select("*")
    .eq("id", leased.job.project_id)
    .maybeSingle();
  if (error || !project) return jsonNoStore({ message: "Project not found." }, 404);

  const built = await buildProductionPayload(project, serviceHeaders(auth.ctx.serviceKey), {
    allowUnmeasuredScale: true,
  });
  if (!built.ok) return jsonNoStore({ message: built.message, errorCode: "SOURCE_MISSING" }, built.status);

  return jsonNoStore({ ok: true, jobId, payload: built.payload });
}
