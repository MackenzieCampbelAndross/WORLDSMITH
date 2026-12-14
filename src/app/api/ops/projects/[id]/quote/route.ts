import { jsonNoStore, requireStaff } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
} from "@/lib/supabaseRest";
import { computeQuote, RATE_CARD, type AddOnKey } from "@/lib/pricing";
import { extractOpsMetadata } from "@/lib/workflow";

const ADD_ON_KEYS = Object.keys(RATE_CARD.addOns) as AddOnKey[];

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  let body: Record<string, unknown> = {};
  try {
    const text = await request.text();
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    return jsonNoStore({ message: "Invalid JSON body." }, 400);
  }

  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const { data: project, error } = await sb
    .from("projects")
    .select("*")
    .eq("id", projectId)
    .maybeSingle();

  if (error || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const ops = extractOpsMetadata(project.visualization_scope, project.status);
  const requestedAddOns = Array.isArray(body.addOns)
    ? (body.addOns.map(String).filter((key) => ADD_ON_KEYS.includes(key as AddOnKey)) as AddOnKey[])
    : [];

  const finishPresetId =
    typeof body.finishPresetId === "string" && body.finishPresetId.trim()
      ? body.finishPresetId.trim()
      : ops.approvedFinishPreset && typeof ops.approvedFinishPreset.id === "string"
        ? String(ops.approvedFinishPreset.id)
        : null;

  // A quote is only firm when a human confirmed the dimensions that drive it.
  const widthMeters =
    ops.approvedWidthMeters ?? (Number(project.plan_width_meters) || null);
  const lengthMeters =
    ops.approvedLengthMeters ?? (Number(project.plan_length_meters) || null);
  const storeys = ops.approvedNumFloors ?? (Number(project.floors) || null);
  const dimensionsConfirmed = Boolean(ops.scaleConfirmation && ops.approvedWidthMeters);

  const computed = computeQuote({
    widthMeters,
    depthMeters: lengthMeters,
    storeys,
    finishPresetId,
    addOns: requestedAddOns,
    dimensionsConfirmed,
    quantitySource: dimensionsConfirmed ? "confirmed_dimensions" : "project_fields",
  });

  const { data: latest } = await sb
    .from("quotes")
    .select("version")
    .eq("project_id", projectId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  const version = Number(latest?.version ?? 0) + 1;
  const now = new Date().toISOString();

  const { data: quote, error: insertErr } = await sb
    .from("quotes")
    .insert({
      project_id: projectId,
      version,
      currency: computed.currency,
      // Only an approved rate card with confirmed dimensions may be sent.
      status: computed.payable ? "sent" : "draft",
      subtotal_cents: computed.subtotalCents,
      tax_cents: computed.taxCents,
      total_cents: computed.totalCents,
      deposit_cents: computed.depositCents,
      line_items: computed.lineItems,
      basis: {
        ...computed.basis,
        blockers: computed.blockers,
        payable: computed.payable,
        rateCardStatus: computed.rateCardStatus,
      },
      rate_card_version: computed.rateCardVersion,
      issued_by: auth.ctx.userId,
      issued_at: now,
    })
    .select("*")
    .single();

  if (insertErr || !quote) {
    return jsonNoStore(
      { message: "Could not record the quote.", detail: insertErr?.message },
      502,
    );
  }

  await recordProjectActivity(sb, {
    ownerId: String(project.owner_id),
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message:
      computed.blockers.length > 0
        ? `Provisional quotation v${version} prepared (dimensions still unconfirmed).`
        : `Quotation v${version} issued for ${computed.currency} ${(computed.totalCents / 100).toFixed(2)}.`,
    eventType: "quote_issued",
  });

  return jsonNoStore({
    ok: true,
    quote,
    computation: computed,
    provisional: !computed.payable,
    message: computed.payable ? undefined : computed.blockers[0],
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireStaff(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  const sb = createServiceSupabase(auth.ctx.serviceKey);
  const [{ data: quotes }, { data: invoices }] = await Promise.all([
    sb
      .from("quotes")
      .select("*")
      .eq("project_id", projectId)
      .order("version", { ascending: false }),
    sb
      .from("invoices")
      .select("*")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false }),
  ]);

  return jsonNoStore({ ok: true, quotes: quotes ?? [], invoices: invoices ?? [] });
}
