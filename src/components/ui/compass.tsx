import type { Ref } from "react";

/**
 * Compass (spec §2.3, V3): 44 px ring with a two-tone rhombus needle. The caller writes
 * `rotateX(pitch·0.6deg) rotateZ(heading)` to `needle` in the render loop.
 */
export function Compass({ needle, className = "" }: { needle: Ref<HTMLDivElement>; className?: string }) {
  return (
    <div aria-hidden="true" className={`glass-l relative grid size-11 place-items-center rounded-full border border-ink/10 [perspective:120px] ${className}`}>
      <span className="absolute top-[3px] h-[5px] w-px bg-ink/40" />
      <div ref={needle} className="h-[26px] w-[10px] will-change-transform">
        <svg viewBox="0 0 10 26" className="size-full">
          <path d="M5 0 10 13H0Z" fill="#0b100d" />
          <path d="M5 26 0 13h10Z" fill="#0b100d" fillOpacity=".22" />
        </svg>
      </div>
    </div>
  );
}
