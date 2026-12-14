"use client";

import { motion } from "motion/react";
import { useRef, type KeyboardEvent } from "react";
import { EASE } from "@/lib/ease";

/**
 * Room rail: evenly spaced stops on a 1 px line. Visited 6 px ink, active 10 px ink
 * with a 3 px signal ring, future 5 px ink at 25 %. Buttons; arrow keys step between them.
 * Dots and the progress line animate scale only (no layout) to stay off the 3D frame budget.
 */
export function Rail({ labels, active, onSelect, className = "" }: { labels: readonly string[]; active: number; onSelect: (i: number) => void; className?: string }) {
  const list = useRef<HTMLOListElement>(null);
  const last = labels.length - 1;
  const pct = (i: number) => `${(i / last) * 100}%`;

  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = Math.max(0, Math.min(last, active + step));
    list.current?.querySelectorAll("button")[i]?.focus();
    onSelect(i);
  };

  return (
    <nav aria-label="Tour stops" className={`w-[min(720px,70vw)] ${className}`}>
      <ol ref={list} onKeyDown={onKey} className="relative h-10">
        <li aria-hidden="true" className="absolute inset-x-0 top-[5px] h-px bg-ink/15" />
        <motion.li
          aria-hidden="true"
          className="absolute inset-x-0 top-[5px] h-px bg-ink"
          style={{ originX: 0 }}
          initial={false}
          animate={{ scaleX: active / last }}
          transition={{ duration: 0.25, ease: EASE.quart }}
        />
        {labels.map((label, i) => {
          const state = i < active ? "visited" : i === active ? "active" : "future";
          return (
            <li key={label} className="absolute top-0 -translate-x-1/2" style={{ left: pct(i) }}>
              <button
                type="button"
                suppressHydrationWarning
                tabIndex={i === active ? 0 : -1}
                aria-current={i === active ? "step" : undefined}
                onClick={() => onSelect(i)}
                className="group flex min-h-11 min-w-11 flex-col items-center gap-2 rounded-sm px-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
              >
                <span className="grid h-[11px] place-items-center">
                  <span
                    className={`block size-2.5 rounded-full bg-ink transition-[scale,opacity,box-shadow] duration-200 ease-quart ${
                      state === "active" ? "scale-100 shadow-[0_0_0_3px_var(--color-signal)]" : state === "visited" ? "scale-60" : "scale-50 opacity-25 group-hover:opacity-60"
                    }`}
                  />
                </span>
                <span
                  className={`whitespace-nowrap font-display text-[10px] font-semibold uppercase tracking-[0.18em] transition-colors duration-200 ${
                    state === "active" ? "text-ink" : "text-ink/85 group-hover:text-ink"
                  }`}
                >
                  {label}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
