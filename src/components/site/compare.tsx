"use client";

import Image from "next/image";
import { motion } from "motion/react";
import { Chip } from "@/components/ui/chip";
import { Eyebrow } from "@/components/ui/eyebrow";
import { COMPARE } from "@/content/editorial";
import { DUR, EASE } from "@/lib/ease";
import { useLanding } from "./context";

/** Plan / Place: the hero's first and last frames as a before/after diptych. */
export function Compare() {
  const { reduced } = useLanding();
  // Cards wipe down into view: a paper cover shrinks toward the bottom edge (a transform, so the photo is painted ahead
  // instead of its first raster landing in the frame the wipe starts). Reduced motion gets a plain fade.
  const fade = {
    hidden: { opacity: reduced ? 0 : 1 },
    shown: { opacity: 1, transition: { duration: DUR.reveal / 1000, ease: EASE.expo } },
  };
  const cover = {
    hidden: { scaleY: 1 },
    shown: { scaleY: 0, transition: { duration: DUR.reveal / 1000, ease: EASE.expo } },
  };

  return (
    <section id="compare" data-tone="light" className="relative bg-paper px-(--edge) py-(--section-pad) text-ink">
      <Eyebrow tone="light" className="text-stone">
        {COMPARE.eyebrow}
      </Eyebrow>
      <h2 className="mt-5 font-anton text-[clamp(40px,4.4vw,80px)] uppercase leading-[0.9]">
        {COMPARE.heading.map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </h2>

      {/* Observed on the grid, not the cards: Chrome reports a fully clipped element as never intersecting.
          Re-keyed on `reduced` so `initial` matches the preference that loads after hydration. */}
      <motion.div
        key={String(reduced)}
        initial="hidden"
        whileInView="shown"
        viewport={{ once: true, amount: 0.35 }}
        transition={{ staggerChildren: 0.12 }}
        className="mt-[clamp(28px,5vh,56px)] grid gap-3 desk:grid-cols-2 desk:gap-[0.8vw]"
      >
        {COMPARE.cards.map((card, i) => (
          <motion.figure key={card.chip} variants={fade} className="relative aspect-[3/2] overflow-hidden rounded-[14px] bg-vellum">
            {/* 47vw: a 1261 px retina laptop gets the 1200w file (~1% under its pixels) instead of the 1920w one, at half the GPU upload. */}
            <Image src={card.image.src} alt={card.image.alt} fill sizes="(min-width: 1440px) 700px, (min-width: 900px) 47vw, 100vw" className="object-cover" />
            <Chip variant={i === 0 ? "light" : "signal"} className="absolute left-[max(12px,1vw)] top-[max(12px,1vw)] font-semibold tracking-[0.14em]">
              {card.chip}
            </Chip>
            {!reduced && <motion.span aria-hidden="true" variants={cover} className="absolute -inset-px origin-bottom bg-paper" />}
          </motion.figure>
        ))}
      </motion.div>
    </section>
  );
}
