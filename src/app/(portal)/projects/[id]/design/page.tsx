"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { WorldWithCatalog } from "@/components/portal/WorldCatalogDrawer";
import { LoadingBlock } from "@/components/portal/EmptyState";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { fetchWorld, type World } from "@/lib/portal";
import { useSignedUrls } from "@/lib/use-signed-urls";
import { usePublishedScene } from "@/lib/use-published-scene";

/**
 * Design studio route: mounts the same unified in-world 3D experience with
 * the right-side Catalog drawer open by default.
 */
export default function ProjectDesignPage() {
  const { project } = useProjectWorkspace();
  const [world, setWorld] = useState<World | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void fetchWorld(project.id)
      .then((next) => {
        if (!active) return;
        setWorld(next);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [project.id]);

  const collisionPath = world?.glbPath
    ? `${world.glbPath.slice(0, world.glbPath.lastIndexOf("/"))}/collision.json`
    : null;
  const urls = useSignedUrls([world?.glbPath, collisionPath]);
  const published = usePublishedScene(project.id, world?.status === "ready");
  const scene = published.scene?.renderer === "threejs" ? published.scene : null;

  if (loading || published.loading) {
    return (
      <div>
        <LoadingBlock className="h-7 w-48" />
        <LoadingBlock className="mt-5 h-80 w-full" />
      </div>
    );
  }

  const ready = world?.status === "ready" && (scene || world.glbPath) && project.status === "COMPLETED";
  if (!ready) {
    return (
      <div className="rounded-[16px] border border-black/[0.08] bg-white px-5 py-7 shadow-sm">
        <h2 className="font-accent text-[24px] leading-none text-[#171713]">Design studio</h2>
        <p className="mt-3 font-body text-[12px] leading-6 text-neutral-600">
          The design studio opens once your world is published. Until then you can follow progress
          on the project page.
        </p>
        <Link
          href={`/projects/${project.id}`}
          className="mt-4 inline-flex rounded-[8px] border border-black/[0.12] px-4 py-2 font-body text-[10px] uppercase tracking-[0.12em] text-[#3f3b33]"
        >
          Back to project
        </Link>
      </div>
    );
  }

  const glbUrl = scene?.glbUrl ?? (world?.glbPath ? urls[world.glbPath] : null);
  const collisionUrl = scene ? scene.collisionUrl : collisionPath ? urls[collisionPath] ?? null : null;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-accent text-[26px] leading-none text-[#171713]">Design studio</h2>
          <p className="mt-2 font-body text-[12px] text-neutral-500">
            Click &amp; drag furniture in 3D, or open the right-side Catalog drawer in fullscreen.
          </p>
        </div>
        <Link
          href={`/projects/${project.id}/world`}
          className="rounded-[8px] border border-black/[0.12] px-4 py-2 font-body text-[10px] uppercase tracking-[0.12em] text-[#3f3b33]"
        >
          World view
        </Link>
      </div>

      <div className="relative mt-5 aspect-[16/9] overflow-hidden rounded-[16px] border border-black/[0.08] bg-black">
        {glbUrl ? (
          <WorldWithCatalog
            projectId={project.id}
            glbUrl={glbUrl}
            collisionUrl={collisionUrl}
            defaultOpen
            className="h-full w-full rounded-[16px]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <span className="font-body text-[12px] text-white/70">Signing the world assets…</span>
          </div>
        )}
      </div>
    </div>
  );
}
