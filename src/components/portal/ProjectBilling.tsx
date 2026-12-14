"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { formatMoney } from "@/lib/pricing";
import { getSupabaseClient } from "@/lib/supabase";

interface QuoteRow {
  id: string;
  version: number;
  currency: string;
  status: string;
  subtotal_cents: number;
  tax_cents: number;
  total_cents: number;
  deposit_cents: number;
  line_items: Array<{ key: string; label: string; detail?: string; amountCents: number }>;
  basis: Record<string, unknown>;
}

interface InvoiceRow {
  id: string;
  kind: string;
  status: string;
  currency: string;
  amount_cents: number;
  description: string;
  paid_at: string | null;
}

/**
 * Commercial documents for the project. A quote only becomes payable once the
 * studio has issued it after confirming the dimensions it prices.
 */
export function ProjectBilling() {
  const { project } = useProjectWorkspace();
  const [quote, setQuote] = useState<QuoteRow | null>(null);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fetchBilling = useCallback(async () => {
    const supabase = getSupabaseClient();
    const [{ data: quotes }, { data: invoiceRows }] = await Promise.all([
      supabase
        .from("quotes")
        .select("*")
        .eq("project_id", project.id)
        .order("version", { ascending: false })
        .limit(1),
      supabase
        .from("invoices")
        .select("*")
        .eq("project_id", project.id)
        .order("created_at", { ascending: false }),
    ]);
    return {
      quote: ((quotes ?? [])[0] as QuoteRow | undefined) ?? null,
      invoices: (invoiceRows ?? []) as InvoiceRow[],
    };
  }, [project.id]);

  useEffect(() => {
    let active = true;
    void fetchBilling()
      .then((next) => {
        if (!active) return;
        setQuote(next.quote);
        setInvoices(next.invoices);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchBilling]);

  const payDeposit = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const { data: session } = await getSupabaseClient().auth.getSession();
      const token = session.session?.access_token;
      if (!token) throw new Error("Your session has expired. Sign in again.");
      const response = await fetch(
        `/api/portal/projects/${encodeURIComponent(project.id)}/checkout`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        message?: string;
        checkoutUrl?: string;
        invoiceId?: string;
      };
      if (payload.checkoutUrl) {
        window.location.href = payload.checkoutUrl;
        return;
      }
      setMessage(payload.message ?? "Payment could not be started.");
      const refreshed = await fetchBilling();
      setQuote(refreshed.quote);
      setInvoices(refreshed.invoices);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Payment could not be started.");
    } finally {
      setBusy(false);
    }
  };

  if (loading) return null;
  if (!quote && invoices.length === 0) return null;

  const openInvoice = invoices.find((invoice) => invoice.status === "open") ?? null;
  const blocked = Array.isArray(quote?.basis?.blockers) && (quote?.basis?.blockers as unknown[]).length > 0;

  return (
    <section className="mb-6 overflow-hidden rounded-[12px] border border-black/[0.08] bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-black/[0.06] px-5 py-4">
        <h2 className="font-accent text-[22px] leading-none text-[#171713]">
          Quotation &amp; payments
        </h2>
        {quote && (
          <span className="font-body text-[10px] uppercase tracking-[0.12em] text-[#8a8374]">
            v{quote.version} · {quote.status}
          </span>
        )}
      </div>

      <div className="px-5 py-5">
        {quote ? (
          <>
            <ul className="space-y-2">
              {quote.line_items.map((line) => (
                <li key={line.key} className="flex items-start justify-between gap-4">
                  <div>
                    <p className="font-body text-[12px] text-[#3f3b33]">{line.label}</p>
                    {line.detail && (
                      <p className="font-body text-[10.5px] text-[#8a8374]">{line.detail}</p>
                    )}
                  </div>
                  <span className="shrink-0 font-body text-[12px] tabular-nums text-[#3f3b33]">
                    {formatMoney(line.amountCents, quote.currency)}
                  </span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-1.5 border-t border-black/[0.06] pt-3">
              <div className="flex justify-between font-body text-[12px] text-[#3f3b33]">
                <dt>Subtotal</dt>
                <dd className="tabular-nums">{formatMoney(quote.subtotal_cents, quote.currency)}</dd>
              </div>
              {quote.tax_cents > 0 && (
                <div className="flex justify-between font-body text-[12px] text-[#3f3b33]">
                  <dt>Tax</dt>
                  <dd className="tabular-nums">{formatMoney(quote.tax_cents, quote.currency)}</dd>
                </div>
              )}
              <div className="flex justify-between font-body text-[13px] font-semibold text-[#171713]">
                <dt>Total</dt>
                <dd className="tabular-nums">{formatMoney(quote.total_cents, quote.currency)}</dd>
              </div>
              <div className="flex justify-between font-body text-[12px] text-[#1f5e44]">
                <dt>Deposit due</dt>
                <dd className="tabular-nums">{formatMoney(quote.deposit_cents, quote.currency)}</dd>
              </div>
            </dl>

            {blocked && (
              <ul className="mt-3 space-y-1">
                {(quote.basis.blockers as string[]).map((text) => (
                  <li key={text} className="font-body text-[11px] leading-5 text-[#8a5a2f]">
                    {text}
                  </li>
                ))}
              </ul>
            )}

            {openInvoice && !blocked && (
              <button
                type="button"
                onClick={payDeposit}
                disabled={busy}
                className="mt-4 rounded-[8px] bg-[#1f5e44] px-4 py-2 font-body text-[9.5px] uppercase tracking-[0.12em] text-white disabled:opacity-50"
              >
                {busy ? "Opening checkout…" : `Pay deposit ${formatMoney(openInvoice.amount_cents, openInvoice.currency)}`}
              </button>
            )}
          </>
        ) : (
          <p className="font-body text-[12px] text-[#8a8374]">
            Your quotation will appear here once the studio issues it.
          </p>
        )}

        {invoices.length > 0 && (
          <ul className="mt-3 space-y-1">
            {invoices.map((invoice) => (
              <li key={invoice.id} className="flex items-center justify-between gap-3">
                <span className="font-body text-[11px] text-[#3f3b33]">
                  {invoice.kind === "deposit" ? "Deposit invoice" : "Invoice"} ·{" "}
                  {formatMoney(invoice.amount_cents, invoice.currency)} · {invoice.status}
                </span>
                <a
                  href={`/projects/${project.id}/invoice/${invoice.id}`}
                  className="font-body text-[9.5px] uppercase tracking-[0.12em] text-[#1f5e44]"
                >
                  View
                </a>
              </li>
            ))}
          </ul>
        )}
        {message && <p className="mt-3 font-body text-[11px] text-[#8a5a2f]">{message}</p>}
        {error && <p className="mt-3 font-body text-[11px] text-[#a3422a]">{error}</p>}
      </div>
    </section>
  );
}
