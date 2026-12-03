"use client";

import type { ButtonHTMLAttributes, Ref } from "react";

/**
 * Numbered room pin (spec §2.3, V3): 36 px dark glass disc with a 6 px tail whose tip is the anchor,
 * 44 px hit area. `selected` (or hover) flips it to paper. Position it with the wrapper's transform.
 * `inner` is the node anime.js scales in (the wrapper's transform belongs to the projection).
 */
export function Pin({ n, selected = false, inner, className = "", ...rest }: { n: string; selected?: boolean; inner?: Ref<HTMLSpanElement> } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={`group absolute -left-[22px] -top-[46px] grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink ${className}`}
    >
      <span ref={inner} className="relative block origin-bottom opacity-0">
        <span
          className={`grid size-9 place-items-center rounded-full font-display text-[11px] font-semibold tabular-nums tracking-[0.04em] shadow-[0_6px_18px_-6px_rgba(11,16,13,.5)] transition-colors duration-150 ${
            selected ? "bg-paper text-ink" : "glass-d text-paper group-hover:bg-paper group-hover:text-ink group-focus-visible:bg-paper group-focus-visible:text-ink"
          }`}
        >
          {n}
        </span>
        <span
          aria-hidden="true"
          className={`absolute left-1/2 top-full -mt-px size-0 -translate-x-1/2 border-x-[5px] border-t-[6px] border-x-transparent transition-colors duration-150 ${
            selected ? "border-t-paper" : "border-t-[rgba(11,16,13,.62)] group-hover:border-t-paper group-focus-visible:border-t-paper"
          }`}
        />
      </span>
    </button>
  );
}

/** Eye hotspot glyph (V2): ink eye on a 44 px #F4F5ED disc. Motion/pulse are the caller's job. */
export function EyeGlyph() {
  return (
    <span className="grid size-11 place-items-center rounded-full bg-[#F4F5ED] text-ink shadow-[0_8px_24px_-8px_rgba(11,16,13,.55)]">
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" strokeLinejoin="round" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    </span>
  );
}
