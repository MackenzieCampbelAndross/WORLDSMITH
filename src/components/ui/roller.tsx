"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { animate, cubicBezier, utils, type JSAnimation } from "animejs";

/** Slot-roll text (spec §3.5, V4): each changed character rolls out and the new one rolls in. */
export type RollerProps = { value: string; className?: string };

const EASE = cubicBezier(0.2, 0.8, 0.2, 1);

export function Roller({ value, className = "" }: RollerProps) {
  // Previous value kept in state (React's "store info from previous renders" pattern); n re-keys fresh nodes per change.
  const [pair, setPair] = useState({ cur: value, old: value, n: 0 });
  if (pair.cur !== value) setPair({ cur: value, old: pair.cur, n: pair.n + 1 });

  const len = Math.max(pair.cur.length, pair.old.length);
  const cur = pair.cur.padStart(len);
  const old = pair.old.padStart(len);
  const root = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || pair.n === 0 || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Counting down rolls the other way.
    const dir = Number(pair.cur) < Number(pair.old) ? -1 : 1;
    const anims: JSAnimation[] = [];
    el.querySelectorAll<HTMLElement>("[data-slot]").forEach((slot, i) => {
      const [outEl, inEl] = slot.children as unknown as [HTMLElement, HTMLElement];
      if (!outEl.dataset.out) return;
      const delay = (len - 1 - i) * 20; // right to left
      utils.set(outEl, { opacity: 1 });
      utils.set(inEl, { translateY: `${dir * 100}%` });
      anims.push(
        animate(outEl, { translateY: ["0%", `${-dir * 100}%`], opacity: [1, 0], duration: 160, delay, ease: EASE }),
        animate(inEl, { translateY: "0%", duration: 160, delay, ease: EASE }),
      );
    });
    return () => anims.forEach((a) => a.cancel());
  }, [pair, len]);

  return (
    <span className={`inline-flex whitespace-pre tabular-nums ${className}`}>
      <span className="sr-only">{pair.cur}</span>
      <span ref={root} aria-hidden="true" className="inline-flex">
        {Array.from(cur, (ch, i) => (
          <span key={`${pair.n}-${i}`} data-slot className="relative inline-block h-[1.1em] overflow-hidden leading-[1.1em]">
            <span data-out={old[i] !== ch ? "1" : undefined} className="absolute inset-0 opacity-0">
              {old[i]}
            </span>
            <span className="block">{ch}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
