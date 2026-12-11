"use client";

import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Counter } from "@/components/ui/counter";
import { Eyebrow } from "@/components/ui/eyebrow";
import { NUMBERS } from "@/content/editorial";
import { EASE, STAGGER } from "@/lib/ease";
import { useLanding } from "./context";

const GLOW = "0 0 18px rgba(159,232,196,.45), 0 0 42px rgba(159,232,196,.2)";

/** Numbers: glowing scramble counters on full-width hairline rows. */
export function Numbers() {
  const { reduced } = useLanding();
  const rows = useRef<(HTMLLIElement | null)[]>([]);
  const [live, setLive] = useState<readonly boolean[]>(() => NUMBERS.rows.map(() => false));

  // Each row plays once at 40 % in view; rows that arrive together still start 180 ms apart.
  useEffect(() => {
    const timers: number[] = [];
    let next = 0;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          const i = rows.current.indexOf(e.target as HTMLLIElement);
          const now = performance.now();
          const at = Math.max(now, next);
          next = at + STAGGER.rows;
          timers.push(window.setTimeout(() => setLive((l) => l.map((v, j) => v || j === i)), at - now));
        }
      },
      { threshold: 0.4 },
    );
    rows.current.forEach((r) => r && io.observe(r));
    return () => {
      io.disconnect();
      timers.forEach(clearTimeout);
    };
  }, []);

  // Opacity and a rise, not an animated blur: every blur radius is a new GPU program, compiled mid-scroll.
  const numHidden = { opacity: 0, y: reduced ? 0 : 16 };
  const textHidden = { opacity: 0, y: reduced ? 0 : 12 };

  return (
    <section id="numbers" aria-labelledby="numbers-title" data-tone="dark" className="relative bg-ink py-(--section-pad) text-paper">
      <Eyebrow id="numbers-title" role="heading" aria-level={2} className="px-(--gutter) text-paper/80">{NUMBERS.eyebrow}</Eyebrow>
      <ul className="mt-[clamp(28px,5vh,56px)] border-b border-line-d">
        {NUMBERS.rows.map((row, i) => (
          <li
            key={row.label}
            ref={(el) => {
              rows.current[i] = el;
            }}
            className="relative grid min-h-[max(160px,22vh)] grid-cols-[minmax(0,40%)_1fr] items-center border-t border-line-d py-6 desk:grid-cols-[52%_1fr]"
          >
            <span aria-hidden="true" className="absolute left-(--gutter) top-1/2 -translate-y-1/2 font-display text-[11px] leading-none tracking-[0.3em] text-paper/35">
              ··
            </span>
            <motion.p
              initial={numHidden}
              animate={live[i] ? { opacity: 1, y: 0 } : numHidden}
              transition={{ duration: reduced ? 0.4 : 0.6, ease: EASE.expo }}
              className="pl-[calc(var(--gutter)+28px)] font-cormorant text-[clamp(64px,7vw,120px)] font-medium leading-[0.9] text-signal lining-nums tabular-nums desk:pl-[calc(var(--gutter)+3vw)]"
              style={{ textShadow: GLOW }}
            >
              <Counter text={row.value} play={live[i]} />
            </motion.p>
            <motion.div
              initial={textHidden}
              animate={live[i] ? { opacity: 1, y: 0 } : textHidden}
              transition={{ duration: 0.4, delay: 0.12, ease: EASE.expo }}
              className="pr-(--gutter)"
            >
              <h3 className="font-display text-[13px] font-semibold uppercase leading-snug tracking-[0.16em]">{row.label}</h3>
              <p className="mt-2.5 max-w-[34ch] text-[15px] leading-[1.55] font-light text-paper/70">{row.body}</p>
            </motion.div>
          </li>
        ))}
      </ul>
    </section>
  );
}
