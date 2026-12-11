"use client";

import { useEffect, useRef } from "react";
import { animate, stagger } from "motion/react";
import type { Beat } from "@/content/hero";
import { EASE } from "@/lib/ease";
import { Chip } from "@/components/ui/chip";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Pill } from "@/components/ui/pill";

export type BeatsProps = {
  beats: readonly Beat[];
  /** Index of the beat on screen; anything out of range shows none. */
  active: number;
  /** Hold every beat hidden until true (the loader curtain has cleared). */
  show: boolean;
  reduced: boolean;
};

const PART = "[data-part]";
/** Exit fade (s); the next beat waits for it. */
const EXIT = 0.16;

/**
 * Bottom-left crossfade stack. Every beat stays in the DOM (SSR copy, indexable) in one grid cell, so all share the
 * bottom edge. The outgoing beat fades in 160 ms (opacity only) and the next rises in after it has gone, so two beats
 * never overlap; any other beat still mid-animation from a fast scroll is cleared at once. No blur: a filter over the
 * live canvas costs a GPU pass per frame.
 */
export function Beats({ beats, active, show, reduced }: BeatsProps) {
  const roots = useRef<(HTMLDivElement | null)[]>([]);
  const onScreen = useRef(-1);
  const current = show ? active : -1;

  useEffect(() => {
    const prev = onScreen.current;
    if (prev === current) return;
    onScreen.current = current;
    const parts = (i: number) => [...(roots.current[i]?.querySelectorAll<HTMLElement>(PART) ?? [])];

    const stale = beats.flatMap((_, i) => (i === prev || i === current ? [] : parts(i)));
    if (stale.length) animate(stale, { opacity: 0, y: 0 }, { duration: 0 });
    if (prev >= 0 && prev < beats.length) animate(parts(prev), { opacity: 0 }, { duration: EXIT, ease: EASE.quart });
    const next = parts(current);
    if (next.length) {
      // Rise from below only when fully hidden; a beat caught mid-exit returns from where it is.
      const fresh = Number(getComputedStyle(next[0]).opacity) < 0.05;
      animate(next, reduced ? { opacity: 1 } : { opacity: 1, y: fresh ? [16, 0] : 0 }, {
        duration: reduced ? 0.4 : 0.42,
        ease: EASE.expo,
        // First reveal waits 120 ms after the loader curtain; later swaps start once the exit has finished.
        delay: stagger(0.05, { startDelay: prev === -1 ? 0.12 : EXIT }),
      });
    }
  }, [current, beats, reduced]);

  return (
    // Bottom clears the HUD ruler by >= 24 px (its chapter labels reach ~56 px on desktop, the bare ruler 38 px on phones).
    <div className="pointer-events-none absolute bottom-[max(var(--stack-bottom),62px)] left-(--edge-inset) right-(--edge-inset) z-20 grid desk:right-auto desk:bottom-[max(var(--stack-bottom),80px)] desk:w-[clamp(320px,46vw,662px)]">
      {beats.map((b, i) => {
        const on = i === active;
        const dark = b.tone === "paper";
        return (
          <div
            key={b.id}
            ref={(el) => {
              roots.current[i] = el;
            }}
            aria-hidden={!on}
            inert={!on}
            className={`col-start-1 row-start-1 self-end ${on ? "pointer-events-auto" : ""} ${dark ? "text-paper" : "text-ink"}`}
          >
            <Eyebrow data-part tone={dark ? "dark" : "light"} className="mb-5 opacity-0 desk:mb-[clamp(14px,2.8svh,24px)] [@media(max-height:520px)]:mb-3">
              {b.eyebrow}
            </Eyebrow>
            {/* The page h1 is the sr-only copy in hero.tsx (beat 0 leaves the a11y tree on scroll), so hide this duplicate. */}
            <h2
              data-part
              aria-hidden={i === 0 || undefined}
              className="font-cormorant text-[clamp(40px,min(5.2vw,8.6svh),88px)] font-light leading-[0.95] tracking-[-0.01em] opacity-0 [@media(max-height:520px)]:text-[32px]"
            >
              {b.lead}
              <span
                className={`block font-accent italic tracking-[-0.005em] ${dark ? "text-mint [text-shadow:0_0_28px_rgba(159,232,196,.35)]" : "text-forest"}`}
              >
                {b.accent}
              </span>
            </h2>
            <p
              data-part
              className={`mt-5 max-w-[34ch] font-body text-[16px] font-normal leading-[1.55] opacity-0 desk:mt-[clamp(12px,2.6svh,24px)] desk:text-[clamp(15px,2.5svh,18px)] [@media(max-height:520px)]:mt-2.5 [@media(max-height:520px)]:text-[13px] ${dark ? "text-paper/90 [text-shadow:0_1px_12px_rgba(11,16,13,.45)]" : "text-ink/85"}`}
            >
              {b.body}
            </p>
            {/* Chips drop on short landscape, where they would push the stack up into the HUD's top bracket. */}
            {b.chips && (
              <ul data-part className="mt-6 flex flex-wrap gap-2 opacity-0 desk:mt-[clamp(14px,2.8svh,24px)] [@media(max-height:520px)]:hidden">
                {b.chips.map((c) => (
                  <li key={c}>
                    <Chip variant={dark ? "dark" : "light"}>{c}</Chip>
                  </li>
                ))}
              </ul>
            )}
            {(b.primary || b.ghost) && (
              <div data-part className="pointer-events-auto mt-7 flex flex-wrap items-center gap-3 opacity-0 desk:mt-[clamp(16px,3.4svh,32px)] [@media(max-height:520px)]:mt-4">
                {b.primary && (
                  <Pill href={b.primary.href} tone={dark ? "dark" : "light"} icon="diag">
                    {b.primary.label}
                  </Pill>
                )}
                {b.ghost && (
                  <Pill href={b.ghost.href} variant="ghost" tone={dark ? "dark" : "light"} icon="play">
                    {b.ghost.label}
                  </Pill>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
