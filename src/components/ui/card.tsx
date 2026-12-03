"use client";

import { motion } from "motion/react";
import type { ReactNode, Ref } from "react";
import { Chip } from "./chip";
import { Pill } from "./pill";
import { EASE } from "@/lib/ease";
import { EXPLORE, WORLD_NAME, type Stop } from "@/content/rooms";

// Room card (spec §3.5, V4): frosted paper, index line, caps label, Cormorant title, stone body, one AREA chip.
// Enter 220 ms quart (opacity and y only: the blur is static, an animated blur re-filters the 3D every frame);
// children at 0/100/180 ms. Paper at 88 % and an ink/75 body keep the 14 px copy above 4.5:1 over bright or dark rooms.
const SHELL =
  "pointer-events-auto w-[min(92vw,372px)] rounded-2xl bg-[rgba(240,237,227,.88)] p-4 text-ink shadow-[0_20px_50px_-24px_rgba(11,16,13,.35)] backdrop-blur-[20px] backdrop-saturate-[1.2] desk:p-6";

function Shell({ reduced, label, children }: { reduced: boolean; label: string; children: ReactNode }) {
  return (
    <motion.article
      aria-label={label}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE.quart } }}
      transition={{ duration: 0.22, ease: EASE.quart }}
      className={SHELL}
    >
      {children}
    </motion.article>
  );
}

/** A child that rises in after `delay` ms (fades only when motion is reduced). */
function Beat({ delay, reduced, className, children }: { delay: number; reduced: boolean; className?: string; children: ReactNode }) {
  return (
    <motion.div
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22, delay: delay / 1000, ease: EASE.quart }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

/** `index` is a stop number; without one (the outro) the line shows the world name alone. */
function Head({ index, label, title, reduced }: { index?: string; label: string; title: string; reduced: boolean }) {
  return (
    <>
      <p className="font-display text-[10px] font-medium uppercase tracking-[0.22em] text-ink/65">
        {index ? `${index} · ${WORLD_NAME}` : WORLD_NAME}
      </p>
      <Beat delay={0} reduced={reduced}>
        <p className="mt-3 font-display text-[11px] font-semibold uppercase tracking-[0.2em]">{label}</p>
        <h3 className="mt-2 font-cormorant text-[28px] font-normal leading-[1.05] tracking-[-0.01em] text-balance desk:text-[32px]">{title}</h3>
      </Beat>
    </>
  );
}

/** The one stat a room card shows (brief: a rounded "AREA 18 m²"); the drawer lists the rest. */
export function AreaChip({ stop, className = "" }: { stop: Stop; className?: string }) {
  const area = stop.stats[0];
  return (
    <Chip variant="light" className={`border border-line-l lining-nums ${className}`}>
      <span className="tracking-[0.18em] text-ink/70">{area.label}</span>
      <span className="font-semibold">{area.value}</span>
    </Chip>
  );
}

export function RoomCard({ stop, reduced }: { stop: Stop; reduced: boolean }) {
  return (
    <Shell reduced={reduced} label={`${stop.index} ${stop.label}`}>
      <Head index={stop.index} label={stop.label} title={stop.title} reduced={reduced} />
      <Beat delay={100} reduced={reduced}>
        <p className="mt-3 line-clamp-2 font-body text-[14px] leading-[1.5] text-ink/75 desk:line-clamp-3">{stop.body}</p>
      </Beat>
      <Beat delay={180} reduced={reduced}>
        <AreaChip stop={stop} className="mt-4" />
      </Beat>
    </Shell>
  );
}

/** "Make it yours" variant (V4 outro): CTA bar to #contact and a ghost pill into free roam. */
export function OutroCard({ reduced, onRoam }: { reduced: boolean; onRoam: () => void }) {
  const o = EXPLORE.outro;
  return (
    <Shell reduced={reduced} label={o.title}>
      <Head label={EXPLORE.railEnd} title={o.title} reduced={reduced} />
      <Beat delay={100} reduced={reduced}>
        <p className="mt-3 font-body text-[14px] leading-[1.5] text-ink/75">{o.body}</p>
      </Beat>
      <Beat delay={180} reduced={reduced} className="mt-5 flex flex-col gap-2.5">
        <Pill variant="bar" tone="light" icon="diag" href={o.cta.href}>
          {o.cta.label}
        </Pill>
        <Pill variant="ghost" tone="light" icon="arrow" onClick={onRoam} className="justify-center">
          {o.roam}
        </Pill>
      </Beat>
    </Shell>
  );
}

/** Pin preview (V3): 260 px, 16:9 runtime snapshot over a #14170F body. Fades in 80 ms. */
export function HoverCard({ stop, image, ref }: { stop: Stop; image?: string; ref?: Ref<HTMLDivElement> }) {
  const area = stop.stats.find((s) => s.label === "AREA");
  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.08 }}
      className="pointer-events-none absolute left-0 top-0 w-[260px] overflow-hidden rounded-[14px] bg-[#14170F] text-paper shadow-[0_24px_60px_-20px_rgba(11,16,13,.7)]"
    >
      <div className="aspect-video bg-ink-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- runtime WebGL snapshot (data URL) */}
        {image && <img src={image} alt="" className="size-full object-cover" />}
      </div>
      <div className="px-4 pb-3.5 pt-3">
        <p className="font-body text-[14px] font-semibold first-letter:uppercase">{stop.label.toLowerCase()}</p>
        <p className="mt-1 font-display text-[11px] tabular-nums text-paper/60">
          {stop.index} · {[area?.value, stop.stats[2].value].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2.5 font-display text-[10px] font-semibold uppercase tracking-[0.14em]">{EXPLORE.hoverHint}</p>
      </div>
    </motion.div>
  );
}
