import type { Ref } from "react";

/**
 * Minimap tile (spec §2.3, V4): 200×124, the runtime top-view clay snapshot, the camera as an
 * 8 px signal dot (ink-ringed: signal alone vanishes on paper) with a 24 px view wedge. The caller
 * moves `dot` and rotates `wedge` every frame.
 */
export function Minimap({ image, dot, wedge, className = "" }: { image?: string; dot: Ref<HTMLDivElement>; wedge: Ref<HTMLDivElement>; className?: string }) {
  return (
    <div aria-hidden="true" className={`relative h-[124px] w-[200px] overflow-hidden rounded-[10px] border border-ink/8 bg-[rgba(236,236,226,.9)] shadow-[0_14px_40px_-22px_rgba(11,16,13,.45)] backdrop-blur-[14px] [-webkit-backdrop-filter:blur(14px)] ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- runtime WebGL snapshot (data URL) */}
      {image && <img src={image} alt="" className="absolute inset-0 size-full object-cover" />}
      <div ref={dot} className="absolute left-0 top-0 will-change-transform">
        <div ref={wedge} className="absolute -left-3 -top-6 h-6 w-6 origin-bottom">
          <svg viewBox="0 0 24 24" className="size-full" aria-hidden="true">
            <defs>
              <linearGradient id="minimap-wedge" x1="0" y1="1" x2="0" y2="0">
                <stop offset="0" stopColor="#0b100d" stopOpacity=".42" />
                <stop offset="1" stopColor="#0b100d" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d="M12 24 2 2a26 26 0 0 1 20 0Z" fill="url(#minimap-wedge)" />
          </svg>
        </div>
        <span className="absolute -left-1 -top-1 size-2 rounded-full bg-signal ring-[1.5px] ring-ink" />
      </div>
    </div>
  );
}
