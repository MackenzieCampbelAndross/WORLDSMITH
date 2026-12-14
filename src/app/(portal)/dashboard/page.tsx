"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/auth-provider";
import { EmptyState, LoadingBlock } from "@/components/portal/EmptyState";
import { ProjectsTable } from "@/components/portal/ProjectsTable";
import { formatRelative } from "@/lib/format";
import { fetchDashboard, type Activity, type DashboardData, type Project } from "@/lib/portal";
import {
  SUBMISSION_STAGES,
  isDeliveredStatus,
  submissionStageIndex,
} from "@/lib/productionStatus";
import { useSignedUrls } from "@/lib/use-signed-urls";

function generateSmoothSvgCurve(
  values: number[],
  width: number,
  height: number,
  padding = 6,
): { path: string; area: string } {
  if (!values.length) return { path: "", area: "" };
  if (values.length === 1) {
    const y = height / 2;
    return {
      path: `M 0,${y} L ${width},${y}`,
      area: `M 0,${y} L ${width},${y} L ${width},${height} L 0,${height} Z`,
    };
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const usableHeight = height - padding * 2;

  const points: [number, number][] = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width;
    const y = height - padding - ((v - min) / range) * usableHeight;
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10];
  });

  let path = `M ${points[0][0]},${points[0][1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    const mx = (x0 + x1) / 2;
    path += ` C ${mx},${y0} ${mx},${y1} ${x1},${y1}`;
  }

  const lastPoint = points[points.length - 1];
  const area = `${path} L ${lastPoint[0]},${height} L ${points[0][0]},${height} Z`;
  return { path, area };
}

function getActivityMeta(activity: Activity): { tag: string; icon: "upload" | "cube" | "image" | "system" } {
  if (activity.eventType === "file_uploaded") return { tag: "CAD INGEST", icon: "upload" };
  if (activity.eventType === "file_removed") return { tag: "ASSET MOD", icon: "image" };
  if (activity.eventType === "project_submitted") return { tag: "RECONSTRUCTION", icon: "cube" };
  if (activity.eventType?.includes("status") || activity.message?.toLowerCase().includes("ready")) {
    return { tag: "MILESTONE", icon: "cube" };
  }
  return { tag: "SYSTEM", icon: "system" };
}

const ActivityIcon = ({ kind }: { kind: "upload" | "cube" | "image" | "system" }) => {
  if (kind === "upload") {
    return (
      <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <path d="M6 3.5h5.5L15 7v9.5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" />
        <path d="M11.5 3.5V7H15M10 14V9.5M8.2 11.2 10 9.4l1.8 1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "image") {
    return (
      <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
        <rect x="3" y="4" width="14" height="12" rx="2" />
        <circle cx="7.5" cy="8.5" r="1.2" />
        <path d="m4.5 14 3.5-3.3 2.5 2.3 2.2-2 2.8 3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="m10 3 6 3.3v7.4L10 17l-6-3.3V6.3L10 3Z" strokeLinejoin="round" />
      <path d="M4 6.3 10 9.6l6-3.3M10 9.6V17" strokeLinejoin="round" />
    </svg>
  );
};

export default function DashboardOverviewPage() {
  const { user, profile, loading: authLoading } = useAuth();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [search, setSearch] = useState("");
  const [greeting, setGreeting] = useState("Good morning");

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const hour = new Date().getHours();
      setGreeting(hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening");
    });
    return () => cancelAnimationFrame(frame);
  }, []);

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
    void fetchDashboard(user.id)
      .then((next) => {
        if (!active) return;
        setData(next);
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

  const projects = useMemo(() => data?.projects ?? [], [data]);
  const activities = useMemo(() => data?.activity ?? [], [data]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const sorted = [...projects].sort(
      (a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0),
    );
    if (!q) return sorted;
    return sorted.filter((p) =>
      `${p.name} ${p.location} ${p.type} ${p.developer}`.toLowerCase().includes(q),
    );
  }, [projects, search]);

  const featuredProject: Project | null = useMemo(() => {
    if (!filteredProjects.length) return null;
    return filteredProjects.find((p) => !isDeliveredStatus(p.status)) ?? filteredProjects[0];
  }, [filteredProjects]);

  const coverUrls = useSignedUrls(featuredProject?.coverPath ? [featuredProject.coverPath] : []);
  const featuredCover = featuredProject?.coverPath ? coverUrls[featuredProject.coverPath] ?? null : null;

  const metrics = useMemo(() => {
    const total = projects.length;
    const delivered = projects.filter((p) => isDeliveredStatus(p.status)).length;
    const totalArea = projects.reduce(
      (sum, p) => sum + (p.planWidthMeters && p.planLengthMeters ? p.planWidthMeters * p.planLengthMeters : 0),
      0,
    );
    const velocity = total > 0 ? Math.max(1.0, Math.round(((delivered + total * 0.4) / Math.max(1, total)) * 20) / 10) : 0;
    return {
      totalFormatted: String(total).padStart(2, "0"),
      velocityFormatted: `${velocity.toFixed(1)}×`,
      areaFormatted: `${Math.round(totalArea).toLocaleString()} m²`,
    };
  }, [projects]);

  const sparkPipeline = useMemo(() => generateSmoothSvgCurve([2, 3, 2, 4, 5, 4, 6, 7, 8], 96, 36), []);
  const sparkVelocity = useMemo(() => generateSmoothSvgCurve([1.1, 1.3, 1.2, 1.6, 1.8, 1.9, 2.2, 2.4], 96, 36), []);
  const sparkSpatial = useMemo(() => generateSmoothSvgCurve([800, 1400, 1900, 2600, 3100, 3800, 4564], 96, 36), []);

  const firstName =
    profile?.firstName?.trim() ||
    String((user?.user_metadata as Record<string, unknown> | undefined)?.first_name ?? "").trim() ||
    user?.email?.split("@")[0] ||
    "Client";

  if (loading) {
    return (
      <div className="flex flex-col gap-6">
        <LoadingBlock className="h-16 w-80" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <LoadingBlock className="h-28 w-full" />
          <LoadingBlock className="h-28 w-full" />
          <LoadingBlock className="h-28 w-full" />
        </div>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <LoadingBlock className="h-72 w-full lg:col-span-8" />
          <LoadingBlock className="h-72 w-full lg:col-span-4" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <EmptyState
        title="Unable to load dashboard"
        body="We couldn't reach your workspace data. Try refreshing."
        actionLabel="Open projects"
        actionHref="/projects"
      />
    );
  }

  const featuredStageIdx = featuredProject ? Math.max(0, submissionStageIndex(featuredProject.status)) : 0;
  const featuredStageName = SUBMISSION_STAGES[featuredStageIdx] ?? "Reconstruction";
  const featuredPct = featuredProject
    ? isDeliveredStatus(featuredProject.status)
      ? 100
      : Math.min(92, Math.max(18, Math.round(((featuredStageIdx + 1) / Math.max(1, SUBMISSION_STAGES.length)) * 100)))
    : 0;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6">
      {/* Greeting Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-display text-[10.5px] font-semibold uppercase tracking-[0.18em] text-[#5e6b62]">
            Client Portal
          </p>
          <h1 className="mt-1 font-cormorant text-[34px] font-semibold leading-[1.06] tracking-[-0.02em] text-[#142019] sm:text-[42px]">
            {greeting}, {firstName}.
          </h1>
          <p className="mt-1.5 font-body text-[13px] text-[#5c665f]">
            Your architectural projects, designs and deliverables in one place.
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

      {/* 3 KPI Sparkline Cards */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {[
          {
            label: "Pipeline",
            value: metrics.totalFormatted,
            sub: "Projects",
            curve: sparkPipeline,
            gradId: "grad-pipeline",
            icon: (
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="m10 2.8 6.4 3.4v7.6L10 17.2l-6.4-3.4V6.2L10 2.8Z" strokeLinejoin="round" />
                <path d="M3.6 6.2 10 9.6l6.4-3.4M10 9.6v7.6" strokeLinejoin="round" />
              </svg>
            ),
          },
          {
            label: "Velocity",
            value: metrics.velocityFormatted,
            sub: "vs. last month ↗",
            curve: sparkVelocity,
            gradId: "grad-velocity",
            icon: (
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="m10 3.2 6.5 3.4L10 10 3.5 6.6 10 3.2ZM3.5 10l6.5 3.4 6.5-3.4M3.5 13.4 10 16.8l6.5-3.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ),
          },
          {
            label: "Spatial",
            value: metrics.areaFormatted,
            sub: "Total built area",
            curve: sparkSpatial,
            gradId: "grad-spatial",
            icon: (
              <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <rect x="3.5" y="3.5" width="13" height="13" rx="1.5" />
                <path d="M7.8 3.5v13M12.2 3.5v13M3.5 7.8h13M3.5 12.2h13" />
              </svg>
            ),
          },
        ].map((card) => (
          <div
            key={card.label}
            className="flex items-center justify-between gap-3 rounded-[16px] border border-black/[0.06] bg-white/90 px-5 py-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
          >
            <div className="flex items-center gap-3.5">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] border border-black/[0.06] bg-[#f5f3ec] text-[#1f3b2c]">
                {card.icon}
              </div>
              <div>
                <p className="font-body text-[11.5px] font-medium text-[#5c665f]">{card.label}</p>
                <p className="mt-0.5 font-body text-[24px] font-bold leading-none tracking-[-0.02em] text-[#142019] tabular-nums">
                  {card.value}
                </p>
                <p className="mt-1 font-body text-[11px] text-[#7a847d]">{card.sub}</p>
              </div>
            </div>
            <svg viewBox="0 0 96 36" className="h-9 w-24 shrink-0 overflow-visible" aria-hidden="true">
              <defs>
                <linearGradient id={card.gradId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#1f5e44" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#1f5e44" stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={card.curve.area} fill={`url(#${card.gradId})`} />
              <path d={card.curve.path} fill="none" stroke="#1f5e44" strokeWidth="1.75" strokeLinecap="round" />
            </svg>
          </div>
        ))}
      </div>

      {/* Main Bento Row: Featured Project + Activity */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-8">
          {featuredProject ? (
            <div className="grid h-full grid-cols-1 overflow-hidden rounded-[18px] border border-black/[0.06] bg-white shadow-[0_2px_8px_rgba(0,0,0,0.03)] sm:grid-cols-12">
              <div className="relative min-h-[220px] bg-[#16281e] sm:col-span-6">
                {featuredCover ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={featuredCover}
                    alt={featuredProject.name}
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center bg-[#16281e] p-6 text-center text-white/70">
                    <svg viewBox="0 0 24 24" className="h-8 w-8 text-white/40" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                      <rect x="3" y="3" width="18" height="18" rx="2" />
                      <path d="M3 9h18M9 21V9" />
                    </svg>
                    <span className="mt-2 font-body text-[11px] uppercase tracking-[0.14em] text-white/50">
                      Floor plan
                    </span>
                  </div>
                )}
              </div>
              <div className="flex flex-col justify-between p-6 sm:col-span-6">
                <div>
                  <span className="inline-flex items-center rounded-full bg-[#e6efe9] px-3 py-1 font-body text-[11px] font-medium text-[#194732]">
                    {isDeliveredStatus(featuredProject.status) ? "Delivered" : "Active"}
                  </span>
                  <h2 className="mt-4 font-body text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[#142019]">
                    {featuredProject.name}
                  </h2>
                  <p className="mt-1.5 font-body text-[12.5px] text-[#5c665f]">
                    {[
                      featuredProject.type || "Residential",
                      featuredProject.planWidthMeters && featuredProject.planLengthMeters
                        ? `${Math.round(featuredProject.planWidthMeters * featuredProject.planLengthMeters)} m²`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>

                <div className="mt-8">
                  <div className="flex items-center justify-between font-body text-[12px]">
                    <span className="font-medium text-[#142019]">{featuredStageName}</span>
                    <span className="font-semibold text-[#142019] tabular-nums">{featuredPct}%</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#e8e5dc]">
                    <div
                      className="h-full rounded-full bg-[#194732] transition-all duration-500"
                      style={{ width: `${featuredPct}%` }}
                    />
                  </div>
                  <div className="mt-4 flex justify-end">
                    <Link
                      href={`/projects/${featuredProject.id}`}
                      aria-label={`Open ${featuredProject.name}`}
                      className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#194732] text-white transition-colors hover:bg-[#133827]"
                    >
                      <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                        <path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </Link>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState
              title="No projects yet"
              body="Upload your first floor plan to generate an interactive 3D world."
              actionLabel="New project"
              actionHref="/projects/new"
            />
          )}
        </div>

        {/* Activity Card */}
        <div className="flex flex-col justify-between rounded-[18px] border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.03)] lg:col-span-4">
          <div>
            <h2 className="font-body text-[17px] font-semibold tracking-[-0.015em] text-[#142019]">
              Activity
            </h2>
            {activities.length > 0 ? (
              <ul className="mt-4 space-y-4">
                {activities.slice(0, 4).map((item) => {
                  const meta = getActivityMeta(item);
                  return (
                    <li key={item.id} className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border border-black/[0.06] bg-[#f5f3ec] text-[#1f3b2c]">
                          <ActivityIcon kind={meta.icon} />
                        </div>
                        <div className="min-w-0">
                          <p className="font-display text-[10px] font-semibold uppercase tracking-[0.12em] text-[#142019]">
                            {meta.tag}
                          </p>
                          <p className="mt-0.5 line-clamp-1 font-body text-[12px] text-[#5c665f]">
                            {item.message}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-body text-[11px] text-[#7a847d]">
                        {item.createdAt ? formatRelative(item.createdAt) : "Recently"}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-4 font-body text-[12px] text-[#7a847d]">No recent activity yet.</p>
            )}
          </div>

          <div className="mt-5 border-t border-black/[0.06] pt-3.5 text-right">
            <Link
              href="/projects"
              className="inline-flex items-center gap-1.5 font-body text-[12px] font-medium text-[#142019] transition-colors hover:text-[#194732]"
            >
              <span>View all activity</span>
              <span aria-hidden="true">→</span>
            </Link>
          </div>
        </div>
      </div>

      {/* All Projects Table */}
      {filteredProjects.length > 0 && (
        <div className="rounded-[18px] border border-black/[0.06] bg-white p-5 shadow-[0_2px_8px_rgba(0,0,0,0.03)]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-body text-[15px] font-semibold text-[#142019]">All projects</h2>
            <Link href="/projects" className="font-body text-[12px] font-medium text-[#194732] hover:underline">
              Open projects →
            </Link>
          </div>
          <ProjectsTable projects={filteredProjects.slice(0, 6)} />
        </div>
      )}
    </div>
  );
}
