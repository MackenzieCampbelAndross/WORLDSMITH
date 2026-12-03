"use client";

import { motion, useTransform, type MotionValue } from "motion/react";

export type RulerMark = { at: number; label: string };

export type RulerProps = {
  /** 0..1; motion owns the fill's scaleX and the comet's x, so no React render per frame. */
  progress: MotionValue<number>;
  /** dark: paper ticks, signal fill (over photoreal). light: forest ticks and fill (over vellum). */
  tone?: "dark" | "light";
  /** Chapter marks: a tall tick plus a label at `at` (0..1). */
  marks?: readonly RulerMark[];
  /** Index of the highlighted mark. */
  active?: number;
  className?: string;
};

const TICKS = "repeating-linear-gradient(90deg, currentColor 0 1px, transparent 1px 8px)";
const MAJORS = "repeating-linear-gradient(90deg, currentColor 0 1px, transparent 1px 40px)";

/** V6 tape ruler (spec §2.2): 8 px ticks, 40 px majors, a 1 px fill and a glowing comet riding the fill tip. */
export function Ruler({ progress, tone = "dark", marks = [], active = -1, className = "" }: RulerProps) {
  // The comet rides a full-width layer translated by progress, so its x is a pure transform.
  const tip = useTransform(progress, (v) => `${Math.min(Math.max(v, 0), 1) * 100}%`);
  const dark = tone === "dark";
  const accent = dark ? "var(--color-signal)" : "var(--color-forest)";

  return (
    <div
      aria-hidden="true"
      className={`relative h-3.5 transition-colors duration-300 ${dark ? "text-paper" : "text-forest"} ${className}`}
    >
      <div className="absolute inset-x-0 bottom-0 h-1.5 opacity-40" style={{ backgroundImage: TICKS }} />
      <div className="absolute inset-x-0 bottom-0 h-3.5 opacity-40" style={{ backgroundImage: MAJORS }} />
      <div className="absolute inset-x-0 bottom-0 h-px bg-current opacity-25" />

      {marks.map((m, i) => (
        <div key={m.label} className="absolute bottom-0 hidden desk:block" style={{ left: `${m.at * 100}%` }}>
          <div className={`h-[18px] w-px bg-current transition-opacity duration-300 ${i === active ? "opacity-100" : "opacity-50"}`} />
          <span
            className={`absolute bottom-5 left-2 whitespace-nowrap font-display text-[9px] font-semibold uppercase leading-none tracking-[0.18em] transition-opacity duration-300 ${
              i === active ? "opacity-100" : "opacity-45"
            }`}
          >
            {m.label}
          </span>
        </div>
      ))}

      <motion.div className="absolute inset-x-0 bottom-0 h-px origin-left" style={{ scaleX: progress, background: accent }} />
      <motion.div className="absolute inset-0" style={{ x: tip }}>
        {/* Trail, glow and core of the comet head. */}
        <div
          className="absolute bottom-0 right-full h-[3px] w-16 translate-y-px blur-[2px]"
          style={{ background: `linear-gradient(90deg, transparent, ${accent})` }}
        />
        <div
          className="absolute bottom-0 left-0 size-4 -translate-x-1/2 translate-y-1/2 rounded-full blur-[6px]"
          style={{ background: `radial-gradient(circle, ${accent} 0%, transparent 70%)` }}
        />
        <div
          className="absolute bottom-0 left-0 size-[5px] -translate-x-1/2 translate-y-1/2 rounded-full"
          style={{ background: accent, boxShadow: `0 0 8px ${accent}` }}
        />
      </motion.div>
    </div>
  );
}
