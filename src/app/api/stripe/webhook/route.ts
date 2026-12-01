import { jsonNoStore } from "@/lib/serverAuth";
import { createServiceSupabase, recordProjectActivity } from "@/lib/supabaseRest";
import { verifyStripeWebhook } from "@/lib/stripe";

/**
 * Marks a deposit invoice paid once Stripe confirms the payment.
 *
 * The signature is verified before anything is read from the body, and the
 * invoice is only updated from the Stripe session id recorded at checkout time,
 * never from a value supplied by the browser.
 */
export async function POST(request: Request) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceKey) {
    return jsonNoStore({ message: "Server is not configured." }, 503);
  }

  const rawBody = await request.text();
  const verified = verifyStripeWebhook(rawBody, request.headers.get("stripe-signature"));
  if (!verified.ok) {
    return jsonNoStore({ message: verified.message }, 400);
  }

  const event = verified.event;
  const type = String(event.type ?? "");
  if (type !== "checkout.session.completed" && type !== "checkout.session.async_payment_succeeded") {
    return jsonNoStore({ ok: true, ignored: type || "unknown" });
  }

  const session = (event.data?.object ?? {}) as Record<string, unknown>;
  const sessionId = typeof session.id === "string" ? session.id : "";
  const paymentStatus = String(session.payment_status ?? "");
  if (!sessionId) {
    return jsonNoStore({ ok: true, ignored: "session_without_id" });
  }
  if (paymentStatus && paymentStatus !== "paid" && paymentStatus !== "no_payment_required") {
    return jsonNoStore({ ok: true, ignored: `payment_status:${paymentStatus}` });
  }

  const sb = createServiceSupabase(serviceKey);
  const { data: invoice } = await sb
    .from("invoices")
    .select("*")
    .eq("provider_session_id", sessionId)
    .maybeSingle();

  if (!invoice) {
    return jsonNoStore({ ok: true, ignored: "unknown_session" });
  }
  if (invoice.status === "paid") {
    return jsonNoStore({ ok: true, idempotent: true });
  }

  const now = new Date().toISOString();
  const { error } = await sb
    .from("invoices")
    .update({
      status: "paid",
      paid_at: now,
      provider_invoice_id:
        typeof session.payment_intent === "string" ? session.payment_intent : null,
      updated_at: now,
    })
    .eq("id", invoice.id);

  if (error) {
    return jsonNoStore({ message: "Could not record the payment.", detail: error.message }, 502);
  }

  const { data: project } = await sb
    .from("projects")
    .select("id, owner_id, name")
    .eq("id", invoice.project_id)
    .maybeSingle();

  if (project) {
    await recordProjectActivity(sb, {
      ownerId: String(project.owner_id),
      actorId: String(project.owner_id),
      projectId: String(project.id),
      projectName: String(project.name ?? ""),
      message: `Deposit received — ${String(invoice.currency)} ${(Number(invoice.amount_cents) / 100).toFixed(2)}. Thank you.`,
      eventType: "payment_received",
    });
  }

  return jsonNoStore({ ok: true, invoiceId: invoice.id, status: "paid" });
}
