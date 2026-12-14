"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { WorldWithCatalog } from "@/components/portal/WorldCatalogDrawer";
import { LoadingBlock } from "@/components/portal/EmptyState";
import { StatusPill } from "@/components/portal/StatusPill";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { fetchWorld, saveProjectCover, type World } from "@/lib/portal";
import { syncProductionStatus } from "@/lib/production";
import { STATUS_DESCRIPTIONS } from "@/lib/productionStatus";
import { useSignedUrls } from "@/lib/use-signed-urls";
import { usePublishedScene } from "@/lib/use-published-scene";
import Ue5Delivery from "@/components/portal/Ue5Delivery";

export default function ProjectWorldPage() {
  const { project, refresh } = useProjectWorkspace();
  const [world, setWorld] = useState<World | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState<"share" | "embed" | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [stage, setStage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchWorld(project.id)
      .then((nextWorld) => {
        if (!active) return;
        setWorld(nextWorld);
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
  }, [project.id]);


  // Once the world is published there is nothing left to sync. Polling on
  // regardless re-rendered the page under the walkthrough every six seconds.
  const settled = world?.status === "ready" && project.status === "COMPLETED";

  useEffect(() => {
    if (settled) return;
    let active = true;
    const poll = async () => {
      try {
        const result = await syncProductionStatus(project.id);
        if (!active) return;
        if (result.synced) {
          setStage(result.stage ?? null);
          setWorld(await fetchWorld(project.id));
          if (result.delivered) await refresh();
        }
      } catch {
        // Keep the last known state and try again on the next tick.
      }
    };
    void poll();
    const timer = window.setInterval(poll, 6000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [project.id, refresh, settled]);

  const collisionPath = world?.glbPath
    ? `${world.glbPath.slice(0, world.glbPath.lastIndexOf("/"))}/collision.json`
    : null;
  const previews = useSignedUrls([world?.previewPath, world?.glbPath, collisionPath]);
  // A published scene_version (scenes bucket) wins over the legacy world GLB.
  const published = usePublishedScene(project.id, world?.status === "ready");
  const scene = published.scene;
  const glbUrl = scene?.glbUrl ?? (world?.glbPath ? previews[world.glbPath] ?? null : null);
  const collisionUrl = scene ? scene.collisionUrl : collisionPath ? previews[collisionPath] ?? null : null;

  const handleStill = useCallback(
    async (blob: Blob) => {
      try {
        await saveProjectCover(project.id, blob);
        await refresh();
      } catch {
        // The card image is cosmetic; the world itself is delivered either way.
      }
    },
    [project.id, refresh],
  );

  const copy = async (value: string, kind: "share" | "embed") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyError(null);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setCopyError("Your browser blocked copying. Select the link manually.");
    }
  };

  if (loading || published.loading) {
    return (
      <div>
        <LoadingBlock className="h-7 w-48" />
        <LoadingBlock className="mt-5 h-80 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-[16px] border border-black/[0.08] bg-white px-5 py-7 shadow-sm">
        <p className="font-body text-[12px] text-red-700">We couldn&apos;t load the world state.</p>
      </div>
    );
  }

  if (!world || world.status !== "ready" || project.status !== "COMPLETED") {
    const waiting = ["SUBMITTED", "REVIEWING", "ASSETS_RECEIVED"].includes(project.status);
    const inProduction = ["PROCESSING", "INTERNAL_REVIEW"].includes(project.status);
    return (
      <div>
        <div className="relative overflow-hidden rounded-[20px] border border-white/10 bg-black px-6 py-12 text-center sm:px-12">
          <div className="pointer-events-none absolute inset-0 opacity-20">
            <svg viewBox="0 0 400 200" className="h-full w-full" fill="none" aria-hidden="true">
              <path d="M40 160h320M80 160V95l45-28 45 28v65M170 160V72l60-34 60 34v88M230 160v-46h52M80 118h90M170 92h120" stroke="#ffffff" strokeWidth="0.7" />
            </svg>
          </div>
          <p className="relative font-body text-[9.5px] uppercase tracking-[0.22em] text-white/50">
            {project.status === "DRAFT"
              ? "Awaiting submission"
              : project.status === "COMPLETED"
                ? "Delivery pending"
                : project.status === "CLIENT_REVIEW"
                  ? "Ready for review"
                  : waiting
                    ? "Request received"
                    : "World in production"}
          </p>
          <h2 className="relative mt-4 font-display text-[28px] leading-tight text-white sm:text-[34px]">
            {project.status === "DRAFT"
              ? "Your world hasn't started yet."
              : project.status === "COMPLETED"
                ? "Delivery details are being prepared."
                : project.status === "CLIENT_REVIEW"
                  ? "Your world is ready for review."
                  : waiting
                    ? "Your request is with the Crestion Labs team."
                    : inProduction
                      ? "Your world is being created."
                      : "Production update available."}
          </h2>
          <p className="relative mx-auto mt-3 max-w-[480px] font-body text-[12.5px] leading-6 text-white/70">
            {STATUS_DESCRIPTIONS[project.status]}
          </p>
          <div className="relative mt-6 flex justify-center">
            <StatusPill status={project.status} />
          </div>
          {stage && project.status !== "DRAFT" && (
            <p className="relative mt-4 font-body text-[11px] text-white/50">
              Live from production: {stage}.
            </p>
          )}
          {project.status === "DRAFT" && (
            <Link
              href={`/projects/new?draft=${project.id}`}
              className="relative mt-8 inline-flex rounded-[8px] bg-[#1f5e44] px-5 py-2.5 font-body text-[10px] font-semibold uppercase tracking-[0.13em] text-white transition-colors hover:bg-[#164935]"
            >
              Continue setup
            </Link>
          )}
        </div>
      </div>
    );
  }

  const readyWorld = world;
  const toCurrentOrigin = (rawUrl: string | null | undefined) => {
    if (!rawUrl) return null;
    if (typeof window === "undefined") return rawUrl;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
        return `${window.location.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
      }
      return parsed.toString();
    } catch {
      return rawUrl;
    }
  };
  const shareUrl = toCurrentOrigin(readyWorld.worldUrl);
  const embedUrl = toCurrentOrigin(readyWorld.embedUrl);

  const downloadEmbedHtml = () => {
    if (!embedUrl) return;
    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${project.name} — 3D Walkthrough</title>
</head>
<body style="margin:0;padding:0;background:#000;">
  <iframe
    src="${embedUrl}"
    width="100%"
    height="640"
    style="border:0;display:block;width:100%;height:100vh;"
    allow="fullscreen; pointer-lock; keyboard-map"
    allowfullscreen
  ></iframe>
</body>
</html>
`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeName = project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "world";
    a.href = url;
    a.download = `${safeName}-embed.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };
  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-accent text-[26px] leading-none text-[#171713]">3D World</h2>
          <p className="mt-2 font-body text-[12px] text-neutral-500">
            Your interactive architectural environment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {shareUrl ? (
          <a
            href={shareUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2 rounded-[8px] bg-[#1f5e44] px-5 py-2.5 font-body text-[10px] font-semibold uppercase tracking-[0.13em] text-white transition-colors hover:bg-[#174d37]"
          >
            Open World
            <span aria-hidden="true">↗</span>
          </a>
        ) : (
          <span className="font-body text-[10px] text-neutral-500">Delivery details pending</span>
        )}
        </div>
      </div>

      <div className="relative mt-6 aspect-[16/9] overflow-hidden rounded-[16px] border border-black/[0.08] bg-black">
        {scene?.renderer === "ue5" ? (
          <Ue5Delivery scene={scene} title={project.name} />
        ) : glbUrl ? (
          <WorldWithCatalog
            projectId={project.id}
            glbUrl={glbUrl}
            collisionUrl={collisionUrl}
            onStill={project.coverPath ? undefined : handleStill}
            className="h-full w-full rounded-[16px]"
          />
        ) : readyWorld.previewPath && previews[readyWorld.previewPath] ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={previews[readyWorld.previewPath]}
            alt={`${project.name} world preview`}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <span className="font-cormorant text-[28px] uppercase tracking-[0.18em] text-white/60">
              {project.name}
            </span>
          </div>
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_0.8fr]">
        <section className="rounded-[16px] border border-black/[0.08] bg-white shadow-sm">
          <div className="border-b border-black/[0.06] px-5 py-4">
            <h3 className="font-accent text-[21px] leading-none text-[#171713]">Delivery</h3>
          </div>
          <div className="divide-y divide-black/[0.05]">
            {shareUrl && (
              <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div>
                  <p className="font-body text-[11.5px] text-[#171713]">Shareable link</p>
                  <p className="mt-0.5 max-w-[360px] truncate font-body text-[10px] text-neutral-500">{shareUrl}</p>
                </div>
                <button type="button" onClick={() => void copy(shareUrl, "share")} className="font-body text-[9.5px] uppercase tracking-[0.12em] text-[#1f5e44]">
                  {copied === "share" ? "Copied" : "Copy"}
                </button>
              </div>
            )}
            {embedUrl && (
              <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div>
                  <p className="font-body text-[11.5px] text-[#171713]">Website embed</p>
                  <p className="mt-0.5 font-body text-[10px] text-neutral-500">Download an HTML snippet to embed in your site.</p>
                </div>
                <button
                  type="button"
                  onClick={downloadEmbedHtml}
                  className="font-body text-[9.5px] uppercase tracking-[0.12em] text-[#1f5e44]"
                >
                  Download HTML
                </button>
              </div>
            )}
            {!shareUrl && !embedUrl && (
              <p className="px-5 py-5 font-body text-[11.5px] text-neutral-500">
                Delivery options will appear here when your world is published.
              </p>
            )}
          </div>
          {copyError && <p className="px-5 pb-4 font-body text-[11px] text-red-600">{copyError}</p>}
        </section>

        <section className="rounded-[16px] border border-black/[0.08] bg-white shadow-sm">
          <div className="border-b border-black/[0.06] px-5 py-4">
            <h3 className="font-accent text-[21px] leading-none text-[#171713]">World Logs</h3>
          </div>
          <div className="px-5 py-2">
            {[
              { label: "Project", value: project.name },
              { label: "Status", value: "World ready" },
              { label: "Location", value: project.location },
            ].map((item) => (
              <div key={item.label} className="flex items-baseline justify-between gap-4 border-b border-black/[0.05] py-3 last:border-b-0">
                <span className="font-body text-[9px] uppercase tracking-[0.12em] text-neutral-500">{item.label}</span>
                <span className="text-right font-body text-[11.5px] text-[#3f3b33]">{item.value}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
