"use client";

import { useRef } from "react";
import Image from "next/image";
import { motion, useScroll, useTransform } from "motion/react";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Pill } from "@/components/ui/pill";
import { Tilt } from "@/components/ui/tilt";
import { DELIVERY } from "@/content/editorial";
import { EASE } from "@/lib/ease";
import { useLanding } from "./context";

const COLUMN = { hidden: {}, shown: { transition: { staggerChildren: 0.06 } } };

/** Delivery: copy and specs on the left, the shared link as a 3D browser card on the right. */
export function Delivery() {
  const { reduced } = useLanding();
  const section = useRef<HTMLElement>(null);
  // The card drifts 120 px up across the section while the copy scrolls 1:1 (~1.3x depth).
  const { scrollYProgress } = useScroll({ target: section, offset: ["start end", "end start"] });
  const drift = useTransform(scrollYProgress, [0, 1], [60, -60]);
  const item = {
    hidden: { opacity: 0, y: reduced ? 0 : 20 },
    shown: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE.expo } },
  };
  const { card } = DELIVERY;

  return (
    <section
      ref={section}
      id="delivery"
      data-tone="dark"
      className="relative flex min-h-[110vh] items-center overflow-hidden bg-ink py-(--section-pad) text-paper"
    >
      <div className="mx-auto grid w-full max-w-page items-center gap-14 px-(--gutter) desk:grid-cols-[minmax(0,1fr)_min(46vw,662px)] desk:gap-[min(7vw,100px)] desk:px-[min(6vw,86px)]">
        {/* Re-keyed on `reduced` so `initial` matches the preference that loads after hydration. */}
        <motion.div key={String(reduced)} variants={COLUMN} initial="hidden" whileInView="shown" viewport={{ once: true, amount: 0.35 }} className="max-w-[460px]">
          <motion.div variants={item}>
            <Eyebrow className="text-paper/80">{DELIVERY.eyebrow}</Eyebrow>
          </motion.div>
          <motion.h2 variants={item} className="mt-5 font-anton text-[clamp(40px,4.4vw,80px)] uppercase leading-[0.9]">
            <span className="block">{DELIVERY.heading[0]}</span>
            <span className="block text-signal">{DELIVERY.heading[1]}</span>
          </motion.h2>
          <motion.p variants={item} className="mt-6 max-w-[34ch] text-[17px] font-normal leading-[1.55] text-paper/85">
            {DELIVERY.body}
          </motion.p>
          <motion.div variants={item} aria-hidden="true" className="mt-8 h-px bg-line-d" />
          <motion.dl variants={item} className="mt-6 grid grid-cols-3 gap-x-5 gap-y-5">
            {DELIVERY.stats.map((s) => (
              <div key={s.label}>
                <dt className="font-display text-[11px] font-semibold uppercase tracking-[0.2em] text-paper/70">{s.label}</dt>
                <dd className="mt-1.5 text-[13px] font-semibold leading-snug text-paper">{s.value}</dd>
              </div>
            ))}
          </motion.dl>
          <motion.div variants={item} className="mt-9">
            <Pill href={DELIVERY.cta.href} icon="arrow">
              {DELIVERY.cta.label}
            </Pill>
          </motion.div>
        </motion.div>

        <motion.div style={{ y: reduced ? 0 : drift }}>
          <Tilt flat={reduced}>
            <div className="overflow-hidden rounded-[14px] bg-ink-2 shadow-[0_40px_80px_rgba(0,0,0,.45)] ring-1 ring-paper/10">
              <div aria-hidden="true" className="flex h-9 items-center gap-3 border-b border-line-d bg-[#151a16] px-3.5">
                <span className="flex gap-1.5">
                  {[0, 1, 2].map((d) => (
                    <span key={d} className="size-2.5 rounded-full bg-paper/20" />
                  ))}
                </span>
                <span className="mx-auto flex h-6 items-center gap-2 rounded-full bg-paper/[.07] px-3.5 font-display text-[11px] tracking-[0.04em] text-paper/70">
                  <svg viewBox="0 0 12 12" className="size-2.5 fill-none stroke-current" strokeWidth="1.4">
                    <rect x="2.5" y="5.5" width="7" height="5" rx="1" />
                    <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
                  </svg>
                  {card.url}
                </span>
                <span className="w-[42px]" />
              </div>
              <div className="relative aspect-video overflow-hidden">
                {/* A still until a screen capture exists: no loop and no LIVE badge on it (the card's motion is the drift and Tilt). */}
                <Image src={card.image.src} alt={card.image.alt} fill sizes="(min-width: 1440px) 662px, (min-width: 900px) 46vw, 100vw" className="object-cover" />
                <div aria-hidden="true" className="glass-d absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1 rounded-full p-1">
                  {card.modes.map((m, i) => (
                    <span
                      key={m}
                      className={`whitespace-nowrap rounded-full px-2.5 py-1.5 font-display desk:px-3 text-[11px] font-semibold uppercase tracking-[0.14em] ${i === 0 ? "bg-paper text-ink" : "text-paper/75"}`}
                    >
                      {m}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </Tilt>
        </motion.div>
      </div>
    </section>
  );
}
