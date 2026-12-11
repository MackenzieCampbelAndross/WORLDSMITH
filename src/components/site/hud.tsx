"use client";

import { motion, type MotionValue } from "motion/react";
import { HUD } from "@/content/hero";
import { Ruler, type RulerMark } from "@/components/ui/ruler";

export type HudProps = {
  /** Smoothed pinned progress 0..1 (ruler fill). */
  progress: MotionValue<number>;
  /** Counter, e.g. FRAME 088 / 113 over the photos, BRICKS 412 / 3,423 during the brick build. */
  counter?: { label: string; value: MotionValue<string>; total: number };
  /** dark over the photoreal frames (B3), light over vellum. */
  tone: "dark" | "light";
  visible: boolean;
  marks: readonly RulerMark[];
  active: number;
};

// Corner brackets; the top pair clears the 88 px nav band.
const TOP = ["left-6 top-[88px] border-l-[1.5px] border-t-[1.5px]", "right-6 top-[88px] border-r-[1.5px] border-t-[1.5px]"];
const BOTTOM = ["bottom-6 left-6 border-b-[1.5px] border-l-[1.5px]", "bottom-6 right-6 border-b-[1.5px] border-r-[1.5px]"];
const [FROM, TO] = HUD.caption.split("→");

/** Viewfinder HUD: corner brackets, live caption, build/frame counter and tape ruler. CSS-only apart from the motion values. */
export function Hud({ progress, counter, tone, visible, marks, active }: HudProps) {
  const dark = tone === "dark";
  return (
    <motion.div
      aria-hidden="true"
      initial={{ opacity: 0 }}
      animate={{ opacity: visible ? 1 : 0 }}
      transition={{ duration: visible ? 0.4 : 0.2, ease: "easeOut" }}
      className="pointer-events-none absolute inset-0 z-10 text-ink"
    >
      {/* The top band sits over vellum or sky on every viewport but short landscape (cedar slats), where the caption hides. */}
      {TOP.map((c) => (
        <span key={c} className={`absolute size-[22px] border-current opacity-80 ${c}`} />
      ))}
      {/* Paper chip: on portrait the plan sheet's lines run under the caption. */}
      <p className="absolute left-1/2 top-[92px] flex [@media(max-height:520px)]:hidden -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full bg-paper/85 px-3 py-[5px] font-display text-[9px] font-semibold uppercase leading-none tracking-[0.24em] desk:text-[10px]">
        <span className="size-[5px] rounded-full bg-forest" />
        {FROM.trim()}
        <svg viewBox="0 0 16 8" className="h-2 w-4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M1 4h13M11 1l3 3-3 3" />
        </svg>
        {TO.trim()}
      </p>

      <div className={`absolute inset-0 transition-colors duration-300 ${dark ? "text-paper" : "text-ink"}`}>
        {BOTTOM.map((c) => (
          <span key={c} className={`absolute size-[22px] border-current opacity-80 ${c}`} />
        ))}
        {counter && (
          <p className="absolute bottom-[50px] right-14 hidden font-display text-[10px] font-semibold uppercase leading-none tracking-[0.2em] tabular-nums desk:block">
            <span className="opacity-60">{counter.label} </span>
            <motion.span>{counter.value}</motion.span>
            <span className="opacity-60"> / {counter.total.toLocaleString("en")}</span>
          </p>
        )}
        <div className="absolute inset-x-14 bottom-6">
          <Ruler progress={progress} tone={tone} marks={marks} active={active} />
        </div>
      </div>
    </motion.div>
  );
}
