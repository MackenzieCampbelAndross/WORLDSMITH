"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { formatRelative } from "@/lib/format";
import { getSupabaseClient } from "@/lib/supabase";
import { OPS_STATE_LABELS, type OpsMetadata, type OpsWorkflowState } from "@/lib/workflow";

interface OpsQueueProject {
  id: string;
  name: string;
  type: string;
  location: string;
  status: string;
  workflowState: OpsWorkflowState;
  ops: OpsMetadata;
  planWidthMeters: number | null;
  planLengthMeters: number | null;
  furnishingStyle: string | null;
  floors: number | null;
  submittedAt: string | null;
  updatedAt: string | null;
  sourceFileCount: number;
  owner: {
    email: string;
    firstName: string;
    lastName: string;
    companyName: string;
  } | null;
  processingJob: {
    status: string;
    progress: number;
    current_stage_key: string | null;
    error_message: string | null;
  } | null;
  world: {
    status: string;
    share_slug: string | null;
    glb_path: string | null;
  } | null;
}

const FILTERS = [
  ["all", "All Projects"],
  ["pending", "Pending Review"],
  ["approved", "Approved / Worker Queue"],
  ["processing", "Processing"],
  ["qa", "Quality Inspection"],
  ["published", "Published"],
  ["issues", "Rejected / Failed"],
] as const;

type FilterKey = (typeof FILTERS)[number][0];

function badgeTone(state: OpsWorkflowState): string {
  switch (state) {
    case "PENDING_REVIEW":
      return "bg-amber-50 text-amber-800 border-amber-200";
    case "APPROVED_FOR_PROCESSING":
      return "bg-sky-50 text-sky-800 border-sky-200";
    case "WORKER_CLAIMED":
    case "PROCESSING":
      return "bg-indigo-50 text-indigo-800 border-indigo-200";
    case "QUALITY_INSPECTION":
      return "bg-purple-50 text-purple-800 border-purple-200";
    case "PUBLISHED":
      return "bg-emerald-50 text-emerald-800 border-emerald-200";
    case "CHANGES_REQUESTED":
    case "REJECTED":
    case "QA_FAILED":
    case "FAILED":
      return "bg-red-50 text-red-800 border-red-200";
    default:
      return "bg-neutral-100 text-neutral-700 border-neutral-200";
  }
}

export default function OpsDashboardPage() {
  const [projects, setProjects] = useState<OpsQueueProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");

  const loadQueue = useCallback(async () => {
    try {
      const { data } = await getSupabaseClient().auth.getSession();
      const token = data.session?.access_token;
      if (!token) return;
      const res = await fetch("/api/ops/projects", {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const body = (await res.json()) as {
        ok?: boolean;
        projects?: OpsQueueProject[];
        message?: string;
      };
      if (!res.ok) {
        setError(body.message || "Failed to load queue.");
        return;
      }
      setProjects(body.projects ?? []);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Failed to load queue.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // A microtask, not a direct call: loadQueue only sets state after its first await.
    queueMicrotask(() => void loadQueue());
    const timer = window.setInterval(() => void loadQueue(), 10000);
    return () => window.clearInterval(timer);
  }, [loadQueue]);

  const counts = useMemo(() => {
    const c = { pending: 0, approved: 0, processing: 0, qa: 0, published: 0, issues: 0 };
    for (const p of projects) {
      if (p.workflowState === "PENDING_REVIEW") c.pending += 1;
      else if (p.workflowState === "APPROVED_FOR_PROCESSING") c.approved += 1;
      else if (p.workflowState === "WORKER_CLAIMED" || p.workflowState === "PROCESSING") c.processing += 1;
      else if (p.workflowState === "QUALITY_INSPECTION") c.qa += 1;
      else if (p.workflowState === "PUBLISHED") c.published += 1;
      else if (["CHANGES_REQUESTED", "REJECTED", "QA_FAILED", "FAILED"].includes(p.workflowState)) c.issues += 1;
    }
    return c;
  }, [projects]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (filter === "pending" && p.workflowState !== "PENDING_REVIEW") return false;
      if (filter === "approved" && p.workflowState !== "APPROVED_FOR_PROCESSING") return false;
      if (filter === "processing" && !["WORKER_CLAIMED", "PROCESSING"].includes(p.workflowState)) return false;
      if (filter === "qa" && p.workflowState !== "QUALITY_INSPECTION") return false;
      if (filter === "published" && p.workflowState !== "PUBLISHED") return false;
      if (
        filter === "issues" &&
        !["CHANGES_REQUESTED", "REJECTED", "QA_FAILED", "FAILED"].includes(p.workflowState)
      ) {
        return false;
      }
      if (!q) return true;
      const hay = `${p.id} ${p.name} ${p.owner?.email ?? ""} ${p.owner?.companyName ?? ""} ${p.type}`.toLowerCase();
      return hay.includes(q);
    });
  }, [projects, filter, search]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#1f5e44]">
            Founder Control Plane
          </p>
          <h1 className="mt-1 font-accent text-[38px] leading-none text-[#171713]">
            Incoming &amp; Active Projects
          </h1>
          <p className="mt-2 font-body text-[12.5px] text-neutral-600">
            Inspect client PDFs, manually approve jobs for the local PropertyAI worker, monitor logs, and run final QA before publication.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadQueue()}
          className="rounded-[9px] border border-black/[0.1] bg-white px-4 py-2 font-body text-[11.5px] font-medium text-[#171713] shadow-2xs hover:bg-neutral-50"
        >
          Refresh Queue
        </button>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {[
          ["Pending Review", counts.pending, "pending"],
          ["Approved Queue", counts.approved, "approved"],
          ["Processing", counts.processing, "processing"],
          ["QA Inspection", counts.qa, "qa"],
          ["Published", counts.published, "published"],
          ["Rejected / Failed", counts.issues, "issues"],
        ].map(([label, val, key]) => (
          <button
            key={String(key)}
            type="button"
            onClick={() => setFilter(key as FilterKey)}
            className={`rounded-[12px] border p-4 text-left transition-colors ${
              filter === key
                ? "border-[#1f5e44] bg-white shadow-sm"
                : "border-black/[0.08] bg-white hover:border-black/20"
            }`}
          >
            <p className="font-body text-[10px] uppercase tracking-[0.14em] text-neutral-500">
              {label}
            </p>
            <p className="mt-1.5 font-mono text-[26px] font-semibold leading-none text-[#171713]">
              {val}
            </p>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-full px-3 py-1.5 font-body text-[11.5px] font-medium transition-colors ${
                filter === key
                  ? "bg-[#1f5e44] text-white"
                  : "border border-black/[0.08] bg-white text-neutral-700 hover:bg-neutral-50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search project, ID, email, company…"
          className="h-9 w-full max-w-[300px] rounded-full border border-black/[0.1] bg-white px-4 font-body text-[12px] outline-none focus:border-[#1f5e44]"
        />
      </div>

      {error && (
        <div className="rounded-[10px] border border-red-200 bg-red-50 px-4 py-3 font-body text-[12px] text-red-800">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-[14px] border border-black/[0.08] bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] border-collapse text-left">
            <thead>
              <tr className="border-b border-black/[0.06] bg-neutral-50 font-body text-[10px] uppercase tracking-[0.14em] text-neutral-500">
                <th className="px-4 py-3">Project</th>
                <th className="px-4 py-3">Client</th>
                <th className="px-4 py-3">Docs</th>
                <th className="px-4 py-3">Specs</th>
                <th className="px-4 py-3">Workflow State</th>
                <th className="px-4 py-3">Worker</th>
                <th className="px-4 py-3">Updated</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] font-body text-[12px]">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-neutral-500">
                    Loading operations queue…
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-neutral-500">
                    No matching projects in this view.
                  </td>
                </tr>
              ) : (
                filtered.map((p) => {
                  const progress = p.ops.workerProgress ?? p.processingJob?.progress ?? 0;
                  return (
                    <tr key={p.id} className="hover:bg-neutral-50/70">
                      <td className="px-4 py-3.5">
                        <Link
                          href={`/ops/projects/${p.id}`}
                          className="font-semibold text-[#171713] hover:text-[#1f5e44]"
                        >
                          {p.name}
                        </Link>
                        <p className="mt-0.5 font-mono text-[10px] text-neutral-400">{p.id.slice(0, 12)}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="text-[#171713]">{p.owner?.email || "—"}</p>
                        <p className="text-[10.5px] text-neutral-500">
                          {p.owner?.companyName || [p.owner?.firstName, p.owner?.lastName].filter(Boolean).join(" ") || "Independent"}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-[11px]">{p.sourceFileCount}</td>
                      <td className="px-4 py-3.5 text-[11px] text-neutral-600">
                        {p.planWidthMeters && p.planLengthMeters
                          ? `${p.planWidthMeters}×${p.planLengthMeters}m`
                          : "Auto/PDF"}{" "}
                        · {p.furnishingStyle || "modern"}
                      </td>
                      <td className="px-4 py-3.5">
                        <span
                          className={`inline-flex rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${badgeTone(
                            p.workflowState,
                          )}`}
                        >
                          {OPS_STATE_LABELS[p.workflowState] ?? p.workflowState}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 w-20 overflow-hidden rounded-full bg-neutral-200">
                            <div
                              className="h-full bg-[#1f5e44]"
                              style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
                            />
                          </div>
                          <span className="font-mono text-[10px] text-neutral-600">{progress}%</span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-[11px] text-neutral-500">
                        {p.updatedAt ? formatRelative(new Date(p.updatedAt)) : "—"}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        <Link
                          href={`/ops/projects/${p.id}`}
                          className="inline-flex rounded-[7px] bg-[#1f5e44] px-3 py-1.5 font-body text-[11px] font-medium text-white hover:bg-[#174d37]"
                        >
                          Inspect
                        </Link>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
