/**
 * Creston Labs pricing.
 *
 * `RATE_CARD` is business configuration, not geometry: it is the published price
 * list the studio charges against. Keep it in one place so it can be revised
 * without touching the quotation logic, and bump `version` whenever a price
 * changes so an issued quote can always be reproduced.
 *
 * Every figure is in minor currency units (cents).
 */

export type RateCardStatus = "unconfigured" | "approved";

/**
 * Commercial status of these figures.
 *
 * The amounts below are the studio's working draft, not an approved price list,
 * so they are never allowed to become a payable quote or a payment session. Set
 * PRICING_STATUS=approved only after the founder has approved real rates, and
 * bump `version` in the same change so issued quotes stay reproducible.
 */
export function rateCardStatus(): RateCardStatus {
  const flag = (process.env.PRICING_STATUS ?? "").trim().toLowerCase();
  return flag === "approved" ? "approved" : "unconfigured";
}

export const RATE_CARD = {
  version: "draft-2026-12-01",
  currency: "INR",
  baseFeeCents: 120000,
  perSquareMetreCents: 1800,
  perStoreyCents: 45000,
  /** Multiplier applied to the measured-area charge for each finish tier. */
  finishTiers: {
    standard: 1.0,
    signature: 1.15,
    bespoke: 1.35,
  } as Record<string, number>,
  addOns: {
    source_files: { label: "Source files (glTF + collision + room graph)", cents: 25000 },
    cad_exports: { label: "FBX and OBJ exports", cents: 15000 },
    printed_set: { label: "Printed presentation set", cents: 30000 },
  } as Record<string, { label: string; cents: number }>,
  taxRate: 0,
  depositPercent: 40,
} as const;

export type FinishTier = keyof typeof RATE_CARD.finishTiers;
export type AddOnKey = keyof typeof RATE_CARD.addOns;

/** Preset id -> billable finish tier. Unknown presets bill at the standard tier. */
export const FINISH_TIER_BY_PRESET: Record<string, FinishTier> = {
  "signature-oak": "signature",
  "cool-stone": "standard",
  "scandi-light": "standard",
  "quiet-minimal": "standard",
  "warm-heritage": "bespoke",
  "coastal-calm": "signature",
};

export interface QuoteLine {
  key: string;
  label: string;
  detail?: string;
  amountCents: number;
}

export interface QuoteBasis {
  widthMeters: number | null;
  depthMeters: number | null;
  storeys: number | null;
  grossAreaM2: number | null;
  finishPresetId: string | null;
  finishTier: FinishTier;
  addOns: AddOnKey[];
  dimensionsConfirmed: boolean;
  quantitySource: string;
}

export interface QuoteComputation {
  currency: string;
  rateCardVersion: string;
  lineItems: QuoteLine[];
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  depositCents: number;
  basis: QuoteBasis;
  /** Set when the quote cannot be issued yet; the UI must show it verbatim. */
  blockers: string[];
  /** True only when the rates are approved and the quantities are confirmed. */
  payable: boolean;
  rateCardStatus: RateCardStatus;
}

const toCents = (value: number): number => Math.round(value);

export function finishTierFor(presetId: string | null | undefined): FinishTier {
  if (!presetId) return "standard";
  return FINISH_TIER_BY_PRESET[presetId] ?? "standard";
}

export interface QuoteInput {
  widthMeters: number | null;
  depthMeters: number | null;
  storeys: number | null;
  finishPresetId: string | null;
  addOns?: AddOnKey[];
  /** True only when the dimensions were verified or confirmed by a human. */
  dimensionsConfirmed: boolean;
  quantitySource?: string;
}

/**
 * Prices a reconstruction from the *confirmed* building quantities.
 *
 * An estimate is never presented as a firm quote: when the dimensions are not
 * confirmed the computation still returns the amounts it would charge, but lists
 * a blocker and the caller must treat it as provisional.
 */
export function computeQuote(input: QuoteInput): QuoteComputation {
  const addOns = (input.addOns ?? []).filter((key) => key in RATE_CARD.addOns);
  const finishTier = finishTierFor(input.finishPresetId);
  const width = input.widthMeters && input.widthMeters > 0 ? input.widthMeters : null;
  const depth = input.depthMeters && input.depthMeters > 0 ? input.depthMeters : null;
  const storeys = input.storeys && input.storeys > 0 ? Math.round(input.storeys) : null;

  const grossAreaM2 =
    width !== null && depth !== null && storeys !== null
      ? Math.round(width * depth * storeys * 100) / 100
      : null;

  const lineItems: QuoteLine[] = [
    {
      key: "base",
      label: "Reconstruction & world build",
      detail: "Architectural interpretation, deterministic geometry, furnishing and QA",
      amountCents: RATE_CARD.baseFeeCents,
    },
  ];

  if (grossAreaM2 !== null) {
    const measured = toCents(
      grossAreaM2 * RATE_CARD.perSquareMetreCents * (RATE_CARD.finishTiers[finishTier] ?? 1),
    );
    lineItems.push({
      key: "area",
      label: "Measured floor area",
      detail: `${grossAreaM2.toFixed(1)} m² · ${finishTier} finish`,
      amountCents: measured,
    });
  }

  if (storeys !== null && storeys > 1) {
    lineItems.push({
      key: "storeys",
      label: "Additional storeys",
      detail: `${storeys - 1} × storey assembly, alignment and per-floor validation`,
      amountCents: (storeys - 1) * RATE_CARD.perStoreyCents,
    });
  }

  for (const key of addOns) {
    const addOn = RATE_CARD.addOns[key];
    lineItems.push({ key: `addon:${key}`, label: addOn.label, amountCents: addOn.cents });
  }

  const subtotalCents = lineItems.reduce((sum, line) => sum + line.amountCents, 0);
  const taxCents = toCents(subtotalCents * RATE_CARD.taxRate);
  const totalCents = subtotalCents + taxCents;
  const depositCents = toCents((totalCents * RATE_CARD.depositPercent) / 100);

  const blockers: string[] = [];
  const cardStatus = rateCardStatus();
  if (cardStatus !== "approved") {
    blockers.push(
      "Commercial rates are not approved yet, so no payment can be taken. This quotation " +
        "is an internal draft; Creston will issue a formal quote from the approved rate card.",
    );
  }
  if (!input.dimensionsConfirmed) {
    blockers.push(
      "The building dimensions are not confirmed, so this figure is provisional. " +
        "Confirm the outer width, depth and storey count to issue a quote.",
    );
  }
  if (grossAreaM2 === null) {
    blockers.push("Floor area is unknown because the dimensions are incomplete.");
  }

  return {
    currency: RATE_CARD.currency,
    rateCardVersion: RATE_CARD.version,
    lineItems,
    subtotalCents,
    taxCents,
    totalCents,
    depositCents,
    basis: {
      widthMeters: width,
      depthMeters: depth,
      storeys,
      grossAreaM2,
      finishPresetId: input.finishPresetId,
      finishTier,
      addOns,
      dimensionsConfirmed: input.dimensionsConfirmed,
      quantitySource: input.quantitySource ?? "project_fields",
    },
    blockers,
    payable: cardStatus === "approved" && input.dimensionsConfirmed && grossAreaM2 !== null,
    rateCardStatus: cardStatus,
  };
}

export function formatMoney(cents: number, currency: string = RATE_CARD.currency): string {
  const locale = currency === "INR" ? "en-IN" : "en-US";
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}
