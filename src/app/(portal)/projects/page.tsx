"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/auth-provider";
import { EmptyState, LoadingBlock } from "@/components/portal/EmptyState";
import { fetchProjects, type Project } from "@/lib/portal";
import {
  SUBMISSION_STAGES,
  isDeliveredStatus,
  submissionStageIndex,
} from "@/lib/productionStatus";

type ScopeFilter = "all" | "active" | "completed" | "draft";

export default function ProjectsPage() {
  const { user, loading: authLoading } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [search, setSearch] = useState(() => {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("q") ?? "";
  });
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const onSearch = (event: Event) => {
      setSearch((event as CustomEvent<string>).detail ?? "");
    };
    window.addEventListener("crestion:search", onSearch);
    return () => window.removeEventListener("crestion:search", onSearch);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setLoading(false);
      return;
    }
    let active = true;
    void fetchProjects(user.id)
      .then((next) => {
        if (!active) return;
        setProjects(next);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setError(true);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authLoading, user, refreshKey]);

  const counts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let draft = 0;
    for (const p of projects) {
      if (isDeliveredStatus(p.status)) completed += 1;
      else if (p.status === "DRAFT") draft += 1;
      else active += 1;
    }
    return { all: projects.length, active, completed, draft };
  }, [projects]);

  const visibleProjects = useMemo(() => {
    const sorted = [...projects].sort(
      (a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0),
    );
    if (scopeFilter === "completed") return sorted.filter((p) => isDeliveredStatus(p.status));
    if (scopeFilter === "draft") return sorted.filter((p) => p.status === "DRAFT");
    if (scopeFilter === "active") return sorted.filter((p) => !isDeliveredStatus(p.status) && p.status !== "DRAFT");
    return sorted;
  }, [projects, scopeFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return visibleProjects;
    return visibleProjects.filter((project) =>
      `${project.name} ${project.location} ${project.type} ${project.developer}`.toLowerCase().includes(q),
    );
  }, [visibleProjects, search]);

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-display text-[10.5px] font-semibold uppercase tracking-[0.18em] text-[#5e6b62]">
            Projects
          </p>
          <h1 className="mt-1 font-cormorant text-[34px] font-semibold leading-[1.06] tracking-[-0.02em] text-[#142019] sm:text-[42px]">
            Projects
          </h1>
          <p className="mt-1.5 font-body text-[13px] text-[#5c665f]">
            Manage, track and access all your architectural projects.
          </p>
        </div>

        <Link
          href="/projects/new"
          className="inline-flex shrink-0 items-center gap-2 rounded-[10px] bg-[#194732] px-4 py-2.5 font-body text-[12.5px] font-medium text-white shadow-sm transition-colors hover:bg-[#133827]"
        >
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M8 3v10M3 8h10" strokeLinecap="round" />
          </svg>
          New project
        </Link>
      </div>

      {/* Filter Pills + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: "all", label: "All", count: counts.all },
              { key: "active", label: "Active", count: counts.active },
              { key: "completed", label: "Delivered", count: counts.completed },
              { key: "draft", label: "Draft", count: counts.draft },
            ] as const
          ).map((pill) => {
            const active = scopeFilter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setScopeFilter(pill.key)}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-body text-[12px] font-medium transition-colors ${
                  active
                    ? "bg-[#194732] text-white"
                    : "border border-black/[0.08] bg-white text-[#142019] hover:bg-[#f4f2ea]"
                }`}
              >
                <span>{pill.label}</span>
                <span className={active ? "text-white/75 tabular-nums" : "text-[#7a847d] tabular-nums"}>
                  {pill.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <label className="flex h-9 w-full min-w-[220px] items-center gap-2 rounded-full border border-black/[0.08] bg-white px-3.5 text-neutral-500 transition-colors focus-within:border-black/25 sm:w-[260px]">
            <svg viewBox="0 0 18 18" className="h-3.5 w-3.5 shrink-0 text-neutral-400" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.3" />
              <path d="m11.4 11.4 3 3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search projects..."
              aria-label="Search projects"
              className="min-w-0 flex-1 bg-transparent font-body text-[12px] text-[#142019] outline-none placeholder:text-neutral-400"
            />
          </label>
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="rounded-full border border-black/[0.08] bg-white px-3 py-1.5 font-body text-[11.5px] font-medium text-[#142019] hover:bg-[#f4f2ea]"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          <LoadingBlock className="h-72 w-full" />
          <LoadingBlock className="h-72 w-full" />
          <LoadingBlock className="h-72 w-full" />
        </div>
      ) : error ? (
        <EmptyState
          title="Unable to load projects"
          body="We couldn't reach your project list. Try refreshing."
          actionLabel="Go to dashboard"
          actionHref="/dashboard"
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={search ? "No matching projects" : "No projects in this view"}
          body={search ? "Try clearing your search or switching filters." : "Create a new project to get started."}
          actionLabel="New project"
          actionHref="/projects/new"
        />
      ) : (
        <div className="flex flex-col gap-3">
          {filtered.map((project) => {
            const delivered = isDeliveredStatus(project.status);
            const stageIdx = Math.max(0, submissionStageIndex(project.status));
            const pct = delivered
              ? 100
              : project.status === "DRAFT"
                ? 10
                : Math.min(92, Math.max(18, Math.round(((stageIdx + 1) / Math.max(1, SUBMISSION_STAGES.length)) * 100)));

            return (
              <div
                key={project.id}
                className="flex flex-wrap items-center justify-between gap-4 rounded-[14px] border border-black/[0.06] bg-white px-5 py-4 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-colors hover:border-black/[0.12]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-body text-[11px] font-medium ${
                        delivered
                          ? "bg-[#e6efe9] text-[#194732]"
                          : project.status === "DRAFT"
                            ? "bg-neutral-100 text-neutral-600"
                            : "bg-[#f4f2ea] text-[#142019]"
                      }`}
                    >
                      {delivered ? "Completed" : project.status === "DRAFT" ? "Draft" : "Active"}
                    </span>
                    <h2 className="truncate font-body text-[15px] font-semibold tracking-[-0.01em] text-[#142019]">
                      {project.name}
                    </h2>
                  </div>
                  <p className="mt-1 font-body text-[12px] text-[#5c665f]">
                    {[
                      project.type || "Residential",
                      project.planWidthMeters && project.planLengthMeters
                        ? `${Math.round(project.planWidthMeters * project.planLengthMeters)} m²`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>

                <div className="flex items-center gap-4">
                  <div className="hidden w-32 items-center gap-2.5 sm:flex">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#e8e5dc]">
                      <div className="h-full rounded-full bg-[#194732]" style={{ width: `${pct}%` }} />
                    </div>
                    <span className="font-body text-[11.5px] font-semibold text-[#142019] tabular-nums">
                      {pct}%
                    </span>
                  </div>

                  <Link
                    href={`/projects/${project.id}`}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-[10px] bg-[#194732] px-3.5 py-2 font-body text-[12px] font-medium text-white transition-colors hover:bg-[#133827]"
                  >
                    <span>Open</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
