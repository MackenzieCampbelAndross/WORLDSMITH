"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import DeliveredWorld, { type LivePlacement } from "@/components/portal/DeliveredWorld";
import { InteriorStudio } from "@/components/portal/InteriorStudio";
import { LoadingBlock } from "@/components/portal/EmptyState";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { fetchWorld, type World } from "@/lib/portal";
import { useSignedUrls } from "@/lib/use-signed-urls";
import { usePublishedScene } from "@/lib/use-published-scene";

/**
 * Design studio: the client's property and catalogue side by side.
 *
 * Placements are saved to the database on every change, so the arrangement is
 * the same after a reload or on another device; the 3D volumes are drawn at the
 * products' real catalogue dimensions.
 */
export default function ProjectDesignPage() {
  const { project } = useProjectWorkspace();
  const [world, setWorld] = useState<World | null>(null);
  const [loading, setLoading] = useState(true);
  const [placements, setPlacements] = useState<LivePlacement[]>([]);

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
  // A published threejs scene_version wins over the legacy world GLB. Catalogue
  // swaps stay client-side on top of whichever GLB is delivered.
  const published = usePublishedScene(project.id, world?.status === "ready");
  const scene = published.scene?.renderer === "threejs" ? published.scene : null;

  const handlePlacements = useCallback((next: LivePlacement[]) => {
    setPlacements(next);
  }, []);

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
            Furnish and finish your property with catalogue products and architectural finishes.
          </p>
        </div>
        <Link
          href={`/projects/${project.id}`}
          className="rounded-[8px] border border-black/[0.12] px-4 py-2 font-body text-[10px] uppercase tracking-[0.12em] text-[#3f3b33]"
        >
          Back to project
        </Link>
      </div>

      <div className="relative mt-5 aspect-[16/9] overflow-hidden rounded-[16px] border border-black/[0.08] bg-black">
        {glbUrl ? (
          <DeliveredWorld
            glbUrl={glbUrl}
            collisionUrl={collisionUrl}
            livePlacements={placements}
            className="h-full w-full rounded-[16px]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <span className="font-body text-[12px] text-white/70">Signing the world assets…</span>
          </div>
        )}
      </div>

      <div className="mt-6">
        <InteriorStudio projectId={project.id} onPlacementsChange={handlePlacements} />
      </div>
    </div>
  );
}
