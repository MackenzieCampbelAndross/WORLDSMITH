"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef } from "react";
import { Eyebrow } from "./eyebrow";
import { Pill } from "./pill";
import { EASE } from "@/lib/ease";
import { EXPLORE, type Stop } from "@/content/rooms";

/**
 * Modal isolation: makes everything outside `el` inert (that is the focus trap) and returns a
 * release that undoes it and gives focus back to whatever had it.
 */
export function isolate(el: HTMLElement): () => void {
  const opener = document.activeElement as HTMLElement | null;
  const inerted: HTMLElement[] = [];
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    for (const sib of n.parentElement?.children ?? []) {
      if (sib !== n && sib instanceof HTMLElement && !sib.inert) {
        sib.inert = true;
        inerted.push(sib);
      }
    }
  }
  return () => {
    inerted.forEach((n) => (n.inert = false));
    opener?.focus({ preventScroll: true });
  };
}

/**
 * Room drawer (spec §2.3, V3): left, full height, clamp(360px, 40vw, 560px); a 70svh bottom sheet
 * when `sheet`. Opens 320 ms expo, closes 180 ms in-out. While open the rest of the page is inert
 * (that is the focus trap), Esc closes and focus returns to whatever opened it.
 */
export function Drawer({ stop, image, sheet, onClose, onRoam }: { stop: Stop | null; image?: string; sheet: boolean; onClose: () => void; onRoam: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const open = stop !== null;
  useEffect(() => {
    close.current = onClose;
  });

  useEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    const release = isolate(el);
    el.querySelector<HTMLElement>("[data-close]")?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      release();
    };
  }, [open]);

  const hidden = sheet ? { y: "100%" } : { x: "-100%" };
  const shown = sheet ? { y: 0 } : { x: 0 };

  return (
    <div ref={panel} className="contents">
      <AnimatePresence>
        {stop && (
          <motion.aside
            key="drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`${stop.label} details`}
            initial={hidden}
            animate={{ ...shown, transition: { duration: 0.32, ease: EASE.expo } }}
            exit={{ ...hidden, transition: { duration: 0.18, ease: EASE.inout } }}
            className={`fixed z-45 flex flex-col overflow-y-auto overscroll-contain bg-[#0F120F] text-paper ${
              sheet ? "inset-x-0 bottom-0 h-[70svh] rounded-t-2xl" : "inset-y-0 left-0 w-[clamp(360px,40vw,560px)]"
            }`}
          >
            <div className="relative aspect-video w-full shrink-0 bg-ink-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- runtime WebGL snapshot (data URL) */}
              {image && <img src={image} alt={`${stop.label[0]}${stop.label.slice(1).toLowerCase()} in Casa Verdant, rendered live`} className="size-full object-cover" />}
              <button
                type="button"
                data-close
                onClick={onClose}
                aria-label={EXPLORE.drawer.close}
                className="glass-d absolute right-4 top-4 grid size-11 place-items-center rounded-full text-paper focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-paper"
              >
                <svg viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                  <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
                </svg>
              </button>
            </div>
            <div className="flex flex-1 flex-col px-7 pb-8 pt-7 desk:px-9">
              <Eyebrow tone="dark" className="text-sand">
                ROOM {stop.index} · {EXPLORE.floor}
              </Eyebrow>
              <h2 className="mt-4 font-cormorant text-[36px] font-normal leading-[1.02] tracking-[-0.01em] first-letter:uppercase">{stop.label.toLowerCase()}</h2>
              <p className="mt-3 max-w-[34ch] font-body text-[15px] font-light leading-[1.55] text-paper/70">{stop.body}</p>
              <dl className="mt-7 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-line-d pt-6">
                {[...stop.stats, { label: "WORLD", value: "Casa Verdant" }].map((s) => (
                  <div key={s.label}>
                    <dt className="font-display text-[10px] font-medium uppercase tracking-[0.2em] text-paper/65">{s.label}</dt>
                    <dd className="mt-1.5 font-body text-[15px] font-semibold tabular-nums lining-nums">{s.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-auto flex flex-col items-start gap-5 pt-8">
                <Pill variant="primary" tone="dark" icon="diag" href={EXPLORE.drawer.cta.href} onClick={onClose}>
                  {EXPLORE.drawer.cta.label}
                </Pill>
                <button
                  type="button"
                  onClick={onRoam}
                  className="font-body text-[14px] font-semibold text-paper underline decoration-paper/30 underline-offset-4 transition-colors hover:decoration-paper focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-paper"
                >
                  {EXPLORE.drawer.roam} →
                </button>
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </div>
  );
}
