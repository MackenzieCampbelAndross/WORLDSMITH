"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { animate, motion, useInView, useMotionValue, useMotionValueEvent, useScroll, useTransform, type MotionValue } from "motion/react";
import { Eyebrow } from "@/components/ui/eyebrow";
import { GALLERY } from "@/content/editorial";
import { SKIP } from "@/content/site";
import { EASE } from "@/lib/ease";
import { useLanding } from "./context";

const N = GALLERY.panels.length;
const SNAP = 0.45; // s, time-based snap between panels
const BAND = 0.02; // scroll-progress hysteresis around each panel boundary

// Pinned horizontal pan only on desktop with motion allowed; otherwise a native swipe row.
// The CSS variants `desk:motion-safe:` below mirror this query so layout is right before hydration.
const PIN = "(min-width: 900px) and (prefers-reduced-motion: no-preference)";
const subscribePin = (cb: () => void) => {
  const mq = matchMedia(PIN);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/** Panel for progress p, holding the current one inside ±BAND of a boundary so it never flickers. */
function pick(p: number, cur: number) {
  const raw = p * N;
  const edge = Math.round(raw);
  const i = Math.abs(raw - edge) < BAND * N ? Math.min(Math.max(cur, edge - 1), edge) : Math.floor(raw);
  return Math.min(Math.max(i, 0), N - 1);
}

/** Worlds: pinned "scroll to pan" gallery with snap and window parallax. */
export function Gallery() {
  const track = useRef<HTMLElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const { reduced } = useLanding();
  const pinned = useSyncExternalStore(subscribePin, () => matchMedia(PIN).matches, () => false);
  const entered = useInView(stage, { once: true, amount: 0.5 });
  const [index, setIndex] = useState(0);
  // Swipe mode reads its own position from the row: `index` follows vertical progress, which is meaningless there.
  const [swipe, setSwipe] = useState(0);
  const pos = useMotionValue(0); // panel units, animated on snap
  const rowX = useTransform(pos, (v) => `${-v * 100}vw`);
  const { scrollYProgress } = useScroll({ target: track, offset: ["start start", "end end"] });

  // Tracked even while unpinned (where it is unused): pinning turns on after hydration or on resize,
  // possibly mid-track, and the first progress reading may already have fired by then.
  useMotionValueEvent(scrollYProgress, "change", (p) => setIndex((cur) => pick(p, cur)));

  useEffect(() => {
    if (!pinned) return;
    const a = animate(pos, index, { duration: SNAP, ease: EASE.expo });
    return () => a.stop();
  }, [index, pinned, pos]);

  const go = (i: number) => {
    if (!pinned) {
      stage.current?.querySelectorAll("figure")[i]?.scrollIntoView({ inline: "start", block: "nearest", behavior: reduced ? "auto" : "smooth" });
      return;
    }
    const el = track.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + scrollY;
    scrollTo({ top: top + ((el.offsetHeight - innerHeight) * (i + 0.5)) / N, behavior: "smooth" });
  };

  const cur = pinned ? index : swipe;

  return (
    // The anchor wraps the heading too, so #worlds and the nav marker cover it.
    <div id="worlds">
      <div data-tone="dark" className="flex min-h-[40vh] flex-col justify-end bg-ink-2 px-(--gutter) pb-[clamp(24px,5vh,48px)] pt-(--section-pad) text-paper">
        {/* Re-keyed on `reduced` so `initial` matches the preference that loads after hydration. */}
        <motion.div
          key={String(reduced)}
          initial={{ opacity: 0, y: reduced ? 0 : 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.6 }}
          transition={{ duration: 0.7, ease: EASE.expo }}
        >
          <Eyebrow className="text-paper/80">{GALLERY.eyebrow}</Eyebrow>
          <h2 className="mt-5 font-anton text-[clamp(40px,4.4vw,80px)] uppercase leading-[0.9]">
            {GALLERY.heading.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </h2>
          {/* CSS picks the hint (mirrors PIN) so it is right before hydration. */}
          <p className="mt-5 font-display text-[10px] font-medium uppercase tracking-[0.24em] text-paper/60">
            <span className="hidden desk:motion-safe:inline">{GALLERY.hint.pin}</span>
            <span className="desk:motion-safe:hidden">{GALLERY.hint.swipe}</span>
          </p>
        </motion.div>
      </div>

      <section ref={track} data-tone="dark" aria-label={GALLERY.heading.join(" ")} className="relative bg-ink text-paper desk:motion-safe:h-[500vh]">
        <a
          href="#delivery"
          className="sr-only z-20 rounded-full bg-paper font-body text-[13px] font-semibold text-ink focus:not-sr-only focus:absolute focus:left-(--gutter) focus:top-20 focus:flex focus:min-h-11 focus:items-center focus:px-4 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-paper"
        >
          {SKIP}
        </a>
        <div
          ref={stage}
          onScroll={
            pinned
              ? undefined
              : (e) => {
                  const el = e.currentTarget;
                  setSwipe(Math.round((el.scrollLeft / Math.max(1, el.scrollWidth - el.clientWidth)) * (N - 1)));
                }
          }
          // Swipe mode: a focusable region, so keyboards (Safari included) can pan the row with the arrow keys.
          tabIndex={pinned ? undefined : 0}
          role={pinned ? undefined : "region"}
          aria-label={pinned ? undefined : GALLERY.pager}
          // Scrollbar hidden on touch only: with a mouse it is the visible way to pan the row.
          className="top-0 h-svh focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-paper snap-x snap-mandatory overflow-x-auto overflow-y-hidden pointer-coarse:[scrollbar-width:none] desk:motion-safe:sticky desk:motion-safe:snap-none desk:motion-safe:overflow-hidden pointer-coarse:[&::-webkit-scrollbar]:hidden"
        >
          {/* Swipe mode: panels are 88vw with a gap so the next one peeks in. */}
          <motion.div className="flex h-full w-max gap-2 desk:motion-safe:gap-0" style={{ x: pinned ? rowX : 0 }}>
            {GALLERY.panels.map((panel, i) => (
              <Panel key={panel.index} panel={panel} i={i} pos={pos} pinned={pinned} entered={entered} active={!pinned || (entered && i === index)} />
            ))}
          </motion.div>

          {/* Glass capsule keeps the dots legible over light panels (the vellum sketch). */}
          <nav aria-label={GALLERY.pager} className="glass-d absolute right-[max(64px,4.6vw)] top-1/2 hidden -translate-y-1/2 flex-col rounded-full py-1 desk:flex">
            {GALLERY.panels.map((panel, i) => (
              <button
                key={panel.index}
                type="button"
                aria-label={panel.eyebrow}
                aria-current={i === cur ? "true" : undefined}
                onClick={() => go(i)}
                className="group grid size-11 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-paper"
              >
                <span
                  className={`w-1.5 rounded-full bg-paper transition-[height,opacity] duration-300 ease-expo ${
                    i === cur ? "h-4 opacity-100" : "h-1.5 opacity-50 group-hover:opacity-90"
                  }`}
                />
              </button>
            ))}
          </nav>
        </div>
      </section>
    </div>
  );
}

type PanelProps = { panel: (typeof GALLERY.panels)[number]; i: number; pos: MotionValue<number>; pinned: boolean; entered: boolean; active: boolean };

// Copy lands in the last 30 % of the 450 ms travel: eyebrow, heading +80 ms, caption +160 ms. No numeral: the
// panels are typologies, not a sequence.
const COPY = {
  out: { opacity: 0, x: 16, transition: { duration: 0, delay: SNAP } }, // hidden once the panel has slid away
  in: (k: number) => ({ opacity: 1, x: 0, transition: { duration: 0.3, ease: EASE.expo, delay: SNAP * 0.7 + k * 0.08 } }),
};

function Panel({ panel, i, pos, pinned, entered, active }: PanelProps) {
  // Window parallax: the image counter-moves at 60 % of the panel's offset, so the old one barely moves.
  const imgX = useTransform(pos, (v) => `${(v - i) * 60}vw`);
  const state = active ? "in" : "out";

  return (
    <figure className="relative h-full w-[88vw] shrink-0 snap-start overflow-hidden bg-ink-2 desk:motion-safe:w-screen">
      <motion.div className="absolute inset-0" style={{ x: pinned ? imgX : 0 }}>
        {/* Off-stage panels sit a full viewport away, outside the lazy-load margin: fetch them all once
            the gallery is reached so a snap or pager jump never slides in an empty panel. */}
        <Image
          src={panel.image.src}
          alt={panel.image.alt}
          fill
          sizes="(min-width: 900px) 100vw, 88vw"
          loading={entered ? "eager" : "lazy"}
          className="object-cover"
        />
      </motion.div>
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(to_top,rgba(11,16,13,.82),rgba(11,16,13,.28)_42%,rgba(11,16,13,0)_68%),linear-gradient(to_right,rgba(11,16,13,.42),rgba(11,16,13,0)_55%),linear-gradient(to_bottom,rgba(11,16,13,.35),rgba(11,16,13,0)_18%)]"
      />
      {/* The base grade is tuned for dark photos; near-white paper needs more under the copy. */}
      {"light" in panel && <div aria-hidden="true" className="absolute inset-0 bg-[linear-gradient(to_top,rgba(11,16,13,.6),transparent_50%)]" />}

      <figcaption className="absolute bottom-(--stack-bottom) left-(--gutter) right-(--gutter) desk:right-auto">
        <motion.p initial={false} animate={state} variants={COPY} custom={0} className="font-display text-[10px] font-semibold uppercase tracking-[0.24em] text-paper">
          {panel.eyebrow}
        </motion.p>
        <motion.h3
          initial={false}
          animate={state}
          variants={COPY}
          custom={1}
          className="mt-4 font-anton text-[clamp(40px,4.4vw,76px)] uppercase leading-[0.92] text-paper"
        >
          {panel.heading.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </motion.h3>
        <motion.p initial={false} animate={state} variants={COPY} custom={2} className="mt-4 text-[14px] font-normal text-paper/80">
          {panel.caption}
        </motion.p>
      </figcaption>

      <p className="glass-d absolute right-(--gutter) top-[88px] rounded-full px-2.5 py-1 font-display text-[9px] font-medium uppercase tracking-[0.24em] text-paper/80 desk:top-auto desk:bottom-(--stack-bottom) desk:motion-safe:right-[max(64px,4.6vw)]">
        {panel.tag}
      </p>
    </figure>
  );
}
