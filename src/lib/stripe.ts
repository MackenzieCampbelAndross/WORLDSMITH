import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Minimal Stripe REST client.
 *
 * The platform only needs two things from Stripe: a hosted Checkout Session and
 * webhook verification. Using the REST API directly keeps the dependency
 * surface small. Nothing here fabricates a payment: without a configured secret
 * key the caller receives a clear "not configured" error.
 */

const STRIPE_API = "https://api.stripe.com/v1";
const WEBHOOK_TOLERANCE_SECONDS = 300;

export function stripeSecretKey(): string | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  return key ? key : null;
}

export function stripeWebhookSecret(): string | null {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  return secret ? secret : null;
}

export interface CheckoutSessionInput {
  amountCents: number;
  currency: string;
  description: string;
  customerEmail?: string | null;
  successUrl: string;
  cancelUrl: string;
  metadata: Record<string, string>;
}

export interface CheckoutSession {
  id: string;
  url: string;
  amountTotal: number | null;
  currency: string | null;
}

function encodeForm(input: Record<string, string | number | null | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined || value === "") continue;
    params.append(key, String(value));
  }
  return params.toString();
}

export async function createCheckoutSession(
  input: CheckoutSessionInput,
): Promise<{ ok: true; session: CheckoutSession } | { ok: false; message: string }> {
  const key = stripeSecretKey();
  if (!key) {
    return {
      ok: false,
      message:
        "Card payments are not configured for this deployment yet (STRIPE_SECRET_KEY is missing).",
    };
  }
  if (!Number.isFinite(input.amountCents) || input.amountCents <= 0) {
    return { ok: false, message: "The invoice amount must be greater than zero." };
  }
  if (input.amountCents < 50) {
    return {
      ok: false,
      message: "Stripe requires a charge of at least 0.50 in the invoice currency.",
    };
  }

  const body = encodeForm({
    mode: "payment",
    "payment_method_types[0]": "card",
    customer_email: input.customerEmail ?? undefined,
    client_reference_id: input.metadata.invoiceId,
    "line_items[0][quantity]": 1,
    "line_items[0][price_data][currency]": input.currency.toLowerCase(),
    "line_items[0][price_data][unit_amount]": input.amountCents,
    "line_items[0][price_data][product_data][name]": input.description,
    success_url: input.successUrl,
    cancel_url: input.cancelUrl,
    ...Object.fromEntries(
      Object.entries(input.metadata).map(([key, value]) => [`metadata[${key}]`, value]),
    ),
  });

  const response = await fetch(`${STRIPE_API}/checkout/sessions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2025-03-31.basil",
    },
    body,
    signal: AbortSignal.timeout(20_000),
  });

  const payload = (await response.json().catch(() => null)) as
    | { id?: string; url?: string; amount_total?: number; currency?: string; error?: { message?: string } }
    | null;

  if (!response.ok || !payload?.id || !payload.url) {
    return {
      ok: false,
      message:
        payload?.error?.message ||
        `Stripe rejected the checkout session (HTTP ${response.status}).`,
    };
  }

  return {
    ok: true,
    session: {
      id: payload.id,
      url: payload.url,
      amountTotal: payload.amount_total ?? null,
      currency: payload.currency ?? null,
    },
  };
}

/**
 * Verifies a Stripe webhook signature: `t=<unix>,v1=<hex hmac of "t.payload">`.
 * Returns the parsed event only when the signature is valid and recent.
 */
export function verifyStripeWebhook(
  rawBody: string,
  signatureHeader: string | null,
): { ok: true; event: { id?: string; type?: string; data?: { object?: Record<string, unknown> } } } | { ok: false; message: string } {
  const secret = stripeWebhookSecret();
  if (!secret) {
    return { ok: false, message: "Webhook secret is not configured." };
  }
  if (!signatureHeader) {
    return { ok: false, message: "Missing Stripe-Signature header." };
  }

  const parts = signatureHeader.split(",").map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const provided = parts.filter((part) => part.startsWith("v1=")).map((part) => part.slice(3));
  if (!timestamp || provided.length === 0) {
    return { ok: false, message: "Malformed Stripe-Signature header." };
  }

  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(ageSeconds) || ageSeconds > WEBHOOK_TOLERANCE_SECONDS) {
    return { ok: false, message: "Stripe signature timestamp is outside the tolerance window." };
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const matches = provided.some((candidate) => {
    const a = Buffer.from(candidate, "utf8");
    const b = Buffer.from(expected, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  });

  if (!matches) {
    return { ok: false, message: "Invalid Stripe signature." };
  }

  try {
    return { ok: true, event: JSON.parse(rawBody) };
  } catch {
    return { ok: false, message: "Webhook body is not valid JSON." };
  }
}
