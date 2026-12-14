import { siteBase } from "@/lib/delivery";
import { authenticateRequest, jsonNoStore } from "@/lib/serverAuth";
import {
  createServiceSupabase,
  recordProjectActivity,
} from "@/lib/supabaseRest";
import { createCheckoutSession, stripeSecretKey } from "@/lib/stripe";

/**
 * Starts payment for a project's deposit invoice.
 *
 * The invoice is recorded first, so a missing payment provider never loses the
 * commercial record: the caller always receives an invoice id and a clear
 * message that the studio will invoice directly instead.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth.response;

  const { id: projectId } = await context.params;
  const sb = createServiceSupabase(auth.ctx.serviceKey);

  const [{ data: project, error: projErr }, { data: profile }] = await Promise.all([
    sb.from("projects").select("*").eq("id", projectId).maybeSingle(),
    sb.from("profiles").select("email").eq("id", auth.ctx.userId).maybeSingle(),
  ]);

  if (projErr || !project) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }
  if (String(project.owner_id) !== auth.ctx.userId) {
    return jsonNoStore({ message: "Project not found." }, 404);
  }

  const { data: quote } = await sb
    .from("quotes")
    .select("*")
    .eq("project_id", projectId)
    .in("status", ["sent", "accepted"])
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!quote) {
    return jsonNoStore(
      {
        message:
          "There is no issued quotation for this project yet. Your studio contact will issue one before payment.",
      },
      409,
    );
  }

  // A quote priced from unapproved rates must never reach a payment provider.
  const basis = (quote.basis ?? {}) as Record<string, unknown>;
  if (basis.payable !== true) {
    return jsonNoStore(
      {
        message:
          "This quotation is not yet payable. Creston issues a formal quote once the " +
          "commercial rates and building dimensions are approved.",
        quoteId: quote.id,
      },
      409,
    );
  }

  const amountCents = Number(quote.deposit_cents ?? 0);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return jsonNoStore(
      { message: "This quotation has no payable deposit yet." },
      409,
    );
  }

  const now = new Date().toISOString();
  const { data: existing } = await sb
    .from("invoices")
    .select("*")
    .eq("project_id", projectId)
    .eq("kind", "deposit")
    .eq("status", "open")
    .maybeSingle();

  let invoice = existing;
  if (!invoice) {
    const { data: created, error: createErr } = await sb
      .from("invoices")
      .insert({
        project_id: projectId,
        quote_id: quote.id,
        kind: "deposit",
        status: "open",
        currency: String(quote.currency ?? "USD"),
        amount_cents: amountCents,
        description: `Deposit for ${project.name ?? "reconstruction"} (quotation v${quote.version})`,
        due_at: new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString(),
      })
      .select("*")
      .single();
    if (createErr || !created) {
      return jsonNoStore(
        { message: "Could not create the deposit invoice.", detail: createErr?.message },
        502,
      );
    }
    invoice = created;
  }

  if (!stripeSecretKey()) {
    return jsonNoStore(
      {
        ok: false,
        configured: false,
        invoiceId: invoice.id,
        amountCents: Number(invoice.amount_cents ?? amountCents),
        currency: String(invoice.currency ?? "USD"),
        message:
          "Card payments are not configured on this deployment. Your invoice has been raised and the studio will send payment instructions.",
      },
      503,
    );
  }

  const origin = siteBase(request);
  const session = await createCheckoutSession({
    amountCents: Number(invoice.amount_cents ?? amountCents),
    currency: String(invoice.currency ?? "USD"),
    description: String(invoice.description ?? "Creston Labs deposit"),
    customerEmail: profile?.email ?? auth.ctx.email,
    successUrl: `${origin}/projects/${projectId}?payment=success`,
    cancelUrl: `${origin}/projects/${projectId}?payment=cancelled`,
    metadata: {
      invoiceId: String(invoice.id),
      projectId,
      quoteId: String(quote.id),
      kind: "deposit",
    },
  });

  if (!session.ok) {
    return jsonNoStore(
      { message: session.message, invoiceId: invoice.id, configured: true },
      502,
    );
  }

  await sb
    .from("invoices")
    .update({
      provider_session_id: session.session.id,
      hosted_url: session.session.url,
      updated_at: now,
    })
    .eq("id", invoice.id);

  if (quote.status !== "accepted") {
    await sb
      .from("quotes")
      .update({ status: "accepted", accepted_at: now, updated_at: now })
      .eq("id", quote.id);
  }

  await recordProjectActivity(sb, {
    ownerId: auth.ctx.userId,
    actorId: auth.ctx.userId,
    projectId,
    projectName: String(project.name ?? ""),
    message: "Deposit checkout opened.",
    eventType: "checkout_started",
  });

  return jsonNoStore({
    ok: true,
    configured: true,
    invoiceId: invoice.id,
    checkoutUrl: session.session.url,
    amountCents: Number(invoice.amount_cents ?? amountCents),
    currency: String(invoice.currency ?? "USD"),
  });
}
