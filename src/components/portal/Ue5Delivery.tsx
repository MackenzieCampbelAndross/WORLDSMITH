"use client";

import React from "react";
import type { DeliveredScene } from "@/lib/sceneDelivery";

/**
 * Premium (UE5) delivery. The web client never runs Unreal: it shows the
 * flythrough video, opens the Pixel Streaming player in a new tab, or offers
 * the packaged build for download.
 */
export function Ue5Delivery({ scene, title, className }: { scene: DeliveredScene; title: string; className?: string }) {
  const ue5 = scene.ue5;
  if (ue5?.delivery === "video" && ue5.url) {
    return (
      <video
        src={ue5.url}
        poster={scene.thumbnailUrl ?? undefined}
        controls
        playsInline
        className={className ?? "h-full w-full object-cover"}
      />
    );
  }
  const href = ue5?.delivery === "pixel_streaming" ? ue5.streamUrl : ue5?.url;
  const label = ue5?.delivery === "pixel_streaming" ? "Open premium walkthrough" : "Download premium walkthrough";
  return (
    <div className={`relative flex h-full w-full items-center justify-center ${className ?? ""}`}>
      {scene.thumbnailUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={scene.thumbnailUrl} alt={`${title} preview`} className="absolute inset-0 h-full w-full object-cover opacity-70" />
      )}
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="relative inline-flex items-center gap-2 rounded-[8px] bg-[#1f5e44] px-5 py-2.5 font-body text-[10px] font-semibold uppercase tracking-[0.13em] text-white transition-colors hover:bg-[#174d37]"
        >
          {label}
          <span aria-hidden="true">↗</span>
        </a>
      ) : (
        <span className="relative font-body text-[12px] text-white/80">The premium walkthrough is being prepared.</span>
      )}
    </div>
  );
}

export default Ue5Delivery;
