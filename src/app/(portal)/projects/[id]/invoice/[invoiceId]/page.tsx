"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { formatMoney } from "@/lib/pricing";
import { getSupabaseClient } from "@/lib/supabase";

interface InvoiceDetail {
  id: string;
  kind: string;
  status: string;
  currency: string;
  amount_cents: number;
  description: string;
  issued_at?: string | null;
  due_at: string | null;
  paid_at: string | null;
  created_at: string;
  quote_id: string | null;
}

interface QuoteLine {
  key: string;
  label: string;
  detail?: string;
  amountCents: number;
}

/**
 * Printable invoice. Clients can open or print it from the billing panel; the
 * figures always come from the stored invoice, never from the browser.
 */
export default function InvoicePage() {
  const params = useParams<{ invoiceId: string }>();
  const { project } = useProjectWorkspace();
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [lines, setLines] = useState<QuoteLine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const supabase = getSupabaseClient();
        const { data: row, error: invoiceError } = await supabase
          .from("invoices")
          .select("*")
          .eq("id", String(params.invoiceId))
          .maybeSingle();
        if (invoiceError || !row) throw new Error("That invoice could not be found.");
        let quoteLines: QuoteLine[] = [];
        if (row.quote_id) {
          const { data: quote } = await supabase
            .from("quotes")
            .select("line_items")
            .eq("id", row.quote_id)
            .maybeSingle();
          if (Array.isArray(quote?.line_items)) {
            quoteLines = quote.line_items as QuoteLine[];
          }
        }
        if (!active) return;
        setInvoice(row as InvoiceDetail);
        setLines(quoteLines);
        setLoading(false);
      } catch (caught) {
        if (!active) return;
        setError(caught instanceof Error ? caught.message : "That invoice could not be found.");
        setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [params.invoiceId]);

  if (loading) {
    return <p className="font-body text-[12px] text-neutral-500">Loading the invoice…</p>;
  }

  if (error || !invoice) {
    return (
      <div className="rounded-[16px] border border-black/[0.08] bg-white px-5 py-7">
        <p className="font-body text-[12px] text-red-700">{error ?? "Invoice not found."}</p>
        <Link
          href={`/projects/${project.id}`}
          className="mt-4 inline-flex font-body text-[10px] uppercase tracking-[0.12em] text-[#1f5e44]"
        >
          Back to project
        </Link>
      </div>
    );
  }

  const issued = invoice.issued_at ?? invoice.created_at;

  return (
    <div className="mx-auto max-w-[720px] bg-white p-8 shadow-sm print:shadow-none">
      <div className="flex items-start justify-between gap-6 border-b border-black/[0.08] pb-5">
        <div>
          <p className="font-body text-[9px] uppercase tracking-[0.2em] text-neutral-500">
            Creston Labs
          </p>
          <h1 className="mt-2 font-accent text-[30px] leading-none text-[#171713]">Invoice</h1>
          <p className="mt-3 font-body text-[11px] text-neutral-600">
            {invoice.description || "Architectural reconstruction"}
          </p>
        </div>
        <div className="text-right">
          <p className="font-body text-[10px] uppercase tracking-[0.12em] text-neutral-500">
            Number
          </p>
          <p className="font-body text-[12px] text-[#171713]">{invoice.id.slice(0, 8).toUpperCase()}</p>
          <p className="mt-2 font-body text-[10px] uppercase tracking-[0.12em] text-neutral-500">
            Status
          </p>
          <p className="font-body text-[12px] capitalize text-[#171713]">{invoice.status}</p>
        </div>
      </div>

      <div className="grid gap-4 py-5 sm:grid-cols-2">
        <div>
          <p className="font-body text-[9px] uppercase tracking-[0.14em] text-neutral-500">Project</p>
          <p className="font-body text-[12px] text-[#3f3b33]">{project.name}</p>
          {project.location && (
            <p className="font-body text-[11px] text-neutral-500">{project.location}</p>
          )}
        </div>
        <div className="sm:text-right">
          <p className="font-body text-[9px] uppercase tracking-[0.14em] text-neutral-500">Dates</p>
          <p className="font-body text-[11px] text-[#3f3b33]">Issued {new Date(issued).toLocaleDateString()}</p>
          {invoice.due_at && (
            <p className="font-body text-[11px] text-[#3f3b33]">
              Due {new Date(invoice.due_at).toLocaleDateString()}
            </p>
          )}
          {invoice.paid_at && (
            <p className="font-body text-[11px] text-[#1f5e44]">
              Paid {new Date(invoice.paid_at).toLocaleDateString()}
            </p>
          )}
        </div>
      </div>

      <table className="w-full border-t border-black/[0.08]">
        <thead>
          <tr>
            <th className="py-2 text-left font-body text-[9px] uppercase tracking-[0.12em] text-neutral-500">
              Item
            </th>
            <th className="py-2 text-right font-body text-[9px] uppercase tracking-[0.12em] text-neutral-500">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.length > 0 ? (
            lines.map((line) => (
              <tr key={line.key} className="border-t border-black/[0.05]">
                <td className="py-2 font-body text-[12px] text-[#3f3b33]">
                  {line.label}
                  {line.detail && (
                    <span className="block font-body text-[10px] text-neutral-500">{line.detail}</span>
                  )}
                </td>
                <td className="py-2 text-right font-body text-[12px] tabular-nums text-[#3f3b33]">
                  {formatMoney(line.amountCents, invoice.currency)}
                </td>
              </tr>
            ))
          ) : (
            <tr className="border-t border-black/[0.05]">
              <td className="py-2 font-body text-[12px] text-[#3f3b33]">{invoice.description}</td>
              <td className="py-2 text-right font-body text-[12px] tabular-nums text-[#3f3b33]">
                {formatMoney(invoice.amount_cents, invoice.currency)}
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <div className="mt-4 flex justify-between border-t border-black/[0.08] pt-3">
        <span className="font-body text-[12px] font-semibold text-[#171713]">
          {invoice.status === "paid" ? "Amount paid" : "Amount due"}
        </span>
        <span className="font-body text-[14px] font-semibold tabular-nums text-[#171713]">
          {formatMoney(invoice.amount_cents, invoice.currency)}
        </span>
      </div>

      <div className="mt-6 flex items-center gap-3 print:hidden">
        <button
          type="button"
          onClick={() => window.print()}
          className="rounded-[8px] bg-[#1f5e44] px-4 py-2 font-body text-[10px] uppercase tracking-[0.12em] text-white"
        >
          Print / save as PDF
        </button>
        <Link
          href={`/projects/${project.id}`}
          className="font-body text-[10px] uppercase tracking-[0.12em] text-[#3f3b33]"
        >
          Back to project
        </Link>
      </div>
    </div>
  );
}
