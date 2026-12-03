"use client";

import { useState } from "react";
import { motion, useMotionValueEvent, useScroll, useSpring, useTransform } from "motion/react";

const RAIL = 160;
const SEG = 48;
/**
 * Sections whose own readout or edge controls sit in the rail band: Explore's room rail, Process's build %,
 * the gallery pager, and the contact form's submit pill. Looked up per scroll, so swapped nodes still match.
 */
const OWN = ["explore", "process", "worlds", "contact-form", "contact-success"];

/**
 * Global progress (spec §3.5, V1): a 2 px top bar plus a right rail whose 48 px segment travels with page
 * progress. Both read var(--progress) (forest on light, signal on dark). The rail is off below 900 px and while
 * an OWN section overlaps it. It stays over the hero, as in V1.
 */
export function Progress() {
  const { scrollYProgress } = useScroll();
  const p = useSpring(scrollYProgress, { stiffness: 200, damping: 40 });
  const y = useTransform(p, (v) => v * (RAIL - SEG));
  const label = useTransform(p, (v) => `${Math.round(v * 100)}%`);
  const [hidden, setHidden] = useState(false);

  useMotionValueEvent(scrollYProgress, "change", () => {
    const mid = innerHeight / 2;
    const inBand = (id: string) => {
      const r = document.getElementById(id)?.getBoundingClientRect();
      return !!r && r.top < mid + RAIL / 2 && r.bottom > mid - RAIL / 2;
    };
    setHidden(OWN.some(inBand));
  });

  return (
    <>
      <motion.div
        aria-hidden="true"
        style={{ scaleX: p }}
        className="pointer-events-none fixed inset-x-0 top-0 z-41 h-0.5 origin-left bg-(--progress) transition-colors duration-300"
      />
      <motion.div
        aria-hidden="true"
        animate={{ opacity: hidden ? 0 : 1 }}
        transition={{ duration: 0.25 }}
        className="pointer-events-none fixed top-1/2 right-5 z-41 hidden w-px -translate-y-1/2 desk:block"
        style={{ height: RAIL }}
      >
        <div className="absolute inset-0 bg-(--progress) opacity-25 transition-colors duration-300" />
        <motion.div style={{ y, height: SEG }} className="absolute top-0 -left-px w-[3px] rounded-full bg-(--progress) transition-colors duration-300">
          <motion.span className="absolute top-1/2 right-3 -translate-y-1/2 font-display text-[10px] font-medium text-(--progress) tabular-nums lining-nums transition-colors duration-300">
            {label}
          </motion.span>
        </motion.div>
      </motion.div>
    </>
  );
}
