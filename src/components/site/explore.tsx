"use client";

import { animate as anime, stagger, utils, type JSAnimation } from "animejs";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import Image from "next/image";
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AreaChip, HoverCard, OutroCard, RoomCard } from "@/components/ui/card";
import { Compass } from "@/components/ui/compass";
import { Drawer } from "@/components/ui/drawer";
import { Minimap } from "@/components/ui/minimap";
import { EyeGlyph, Pin } from "@/components/ui/pin";
import { Pill } from "@/components/ui/pill";
import { Rail } from "@/components/ui/rail";
import { Roller } from "@/components/ui/roller";
import { EXPLORE, STOP_PART, STOPS, TOUR, dwellAt, stopAt } from "@/content/rooms";
import { ANIME_EASE, EASE } from "@/lib/ease";
import type { Shots, TourFrame } from "@/three/tour";
import { useLanding } from "./context";
import { Roam, type RoamHandle } from "./roam";
import { useWorld } from "./world";

// Explore: a delivered world, live. The DOM layer over the shared engine's tour (world.tsx, three/tour.ts):
// the clay house the build ended on takes its colour → pins → dive → 7 room stops with cards, eye hotspots and the
// drawer → crane out → outro card. Free roam swaps the stage for the full viewer (one WebGL context).

interface Ui {
  /** Before the pins: the compass waits. */
  opening: boolean;
  pins: boolean;
  /** Walkthrough: hairline frame on. */
  walk: boolean;
  /** Rail and minimap on. */
  rail: boolean;
  /** Stop window the camera is in, −1 outside. */
  stop: number;
  card: number;
  eye: number;
  outro: boolean;
  /** Rail index: 0 overview, 1..7 rooms, 8 your world. */
  at: number;
}

function uiAt(q: number): Ui {
  const s = stopAt(q);
  const within = (r: readonly [number, number]) => (s && s.t >= r[0] && s.t < r[1] ? s.i : -1);
  return {
    opening: q < TOUR.pins,
    pins: q >= TOUR.pins && q < TOUR.dive,
    walk: q >= TOUR.dive && q < TOUR.crane,
    rail: q >= TOUR.dive,
    stop: s ? s.i : -1,
    card: within(STOP_PART.card),
    eye: within(STOP_PART.dwell),
    outro: q >= TOUR.outro,
    at: q < TOUR.walk ? 0 : s ? s.i + 1 : STOPS.length + 1,
  };
}
const sameUi = (a: Ui, b: Ui) => (Object.keys(a) as (keyof Ui)[]).every((k) => a[k] === b[k]);

const RAIL_LABELS = [EXPLORE.railStart, ...STOPS.map((s) => s.short), EXPLORE.railEnd];
const railQ = (i: number) => (i === 0 ? (TOUR.pins + TOUR.dive) / 2 : i > STOPS.length ? 0.985 : dwellAt(i - 1));
const pad = (n: number) => String(n).padStart(2, "0");
const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};
// Pin disc sits 46 px above its anchor (pin.tsx): hide pins whose disc would slide under the 72 px nav.
const PIN_MIN_Y = 72 + 46;
/** Compact: pins closer than this (px, centre to centre) are pushed apart, with a tick back to the true spot. */
const PIN_GAP = 48;
const pinX = new Float32Array(16);
const pinY = new Float32Array(16);

/** Pushes the shown pins apart to PIN_GAP, pairwise (a handful of pins: cheap per frame, no layout reads). */
function spread(n: number, shown: (i: number) => boolean) {
  for (let it = 0; it < 4; it++)
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        if (!shown(i) || !shown(j)) continue;
        let dx = pinX[j] - pinX[i];
        let dy = pinY[j] - pinY[i];
        const d = Math.hypot(dx, dy);
        if (d >= PIN_GAP) continue;
        if (d < 1e-3) [dx, dy] = [1, 0];
        const k = (PIN_GAP - d) / 2 / (d || 1);
        pinX[i] -= dx * k;
        pinY[i] -= dy * k;
        pinX[j] += dx * k;
        pinY[j] += dy * k;
      }
}

const none = () => {};

/**
 * The tour's chrome drawn once, invisibly, above the loader while it is up. Each new kind of primitive costs a GPU
 * program compile (5-10 ms) on its first raster; met for the first time at the hand-off, they all landed in one frame.
 */
function Warm() {
  return (
    <div aria-hidden="true" inert className="pointer-events-none fixed inset-0 z-[91] opacity-[0.01]">
      <div className="absolute inset-x-0 bottom-0 h-[34%] bg-linear-to-t from-paper/90 via-paper/45 to-transparent" />
      <div className="absolute inset-x-7 bottom-0 top-[88px] border-x border-t border-paper/70" />
      <div className="absolute left-11 top-[104px]">
        <Compass needle={none} />
      </div>
      <div className="absolute left-1/3 top-1/2 flex gap-16">
        <Pin n={STOPS[0].index} tabIndex={-1} />
        <Pin n={STOPS[1].index} selected tabIndex={-1} />
        <span className="relative rounded-full">
          <span className="absolute inset-0 rounded-full border border-[#F4F5ED]" />
          <EyeGlyph />
        </span>
      </div>
      <div className="absolute inset-x-0 bottom-8 flex justify-center">
        <Rail labels={RAIL_LABELS} active={1} onSelect={none} />
      </div>
      <div className="absolute bottom-8 right-11">
        <Minimap dot={none} wedge={none} />
      </div>
      <div className="absolute bottom-[112px] left-11">
        <RoomCard stop={STOPS[0]} reduced />
      </div>
    </div>
  );
}

export function Explore() {
  const { ready, reduced, hasWebGL } = useLanding();
  const { engine, live, failed, compact, frameRef, setRoaming, setPushed } = useWorld();

  const section = useRef<HTMLElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const needle = useRef<HTMLDivElement>(null);
  const mapDot = useRef<HTMLDivElement>(null);
  const mapWedge = useRef<HTMLDivElement>(null);
  const pinBox = useRef<(HTMLDivElement | null)[]>([]);
  const pinInner = useRef<(HTMLSpanElement | null)[]>([]);
  const pinTick = useRef<(HTMLSpanElement | null)[]>([]);
  const compactRef = useRef(compact);
  const reducedRef = useRef(reduced);
  useEffect(() => void (reducedRef.current = reduced), [reduced]);
  useEffect(() => void (compactRef.current = compact), [compact]);
  const eyeBox = useRef<HTMLDivElement>(null);
  const hoverCard = useRef<HTMLDivElement>(null);
  const roam = useRef<RoamHandle>(null);
  const frame = useRef<TourFrame | null>(null);
  const shotsRef = useRef<Shots | null>(null);
  const cardH = useRef(0);

  const [shots, setShots] = useState<Shots | null>(null);
  const [pinned, setPinned] = useState(false);
  const [ui, setUi] = useState<Ui>(() => uiAt(0));
  const [hover, setHover] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<number | null>(null);
  const [railFocus, setRailFocus] = useState(false);
  const uiRef = useRef(ui);
  const hoverRef = useRef(hover);
  const drawerRef = useRef(drawer);
  useEffect(() => {
    hoverRef.current = hover;
    drawerRef.current = drawer;
  }, [hover, drawer]);
  // Activity keeps state while the page is hidden: come back with the drawer and preview closed.
  useLayoutEffect(
    () => () => {
      setDrawer(null);
      setHover(null);
    },
    [],
  );

  const fallback = hasWebGL === false || failed;

  // The stage counts as pinned once the section's top reaches the viewport's top line (or has passed it). The root
  // is everything above that line, so any jump across it (wheel tick, deep link, restored scroll) flips the state.
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setPinned(e.isIntersecting || e.boundingClientRect.top < 0), { rootMargin: "100000px 0px -100% 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [fallback]);

  // Stills for the hover cards, drawer and minimap, once the world is up (the engine waits for a scroll lull).
  useEffect(() => {
    if (!engine || !live || shotsRef.current) return;
    let gone = false;
    engine
      .shots()
      .then((s) => {
        if (gone) return [s.map, ...s.rooms].forEach((u) => URL.revokeObjectURL(u));
        setShots((shotsRef.current = s));
      })
      .catch(() => undefined);
    return () => void (gone = true);
  }, [engine, live]);
  // Unmount (or Activity hiding the page): drop the stills' object URLs.
  useEffect(
    () => () => {
      const s = shotsRef.current;
      if (s) [s.map, ...s.rooms].forEach((u) => URL.revokeObjectURL(u));
      shotsRef.current = null;
      setShots(null);
    },
    [],
  );

  const syncUi = useCallback((q: number) => {
    const next = uiAt(q);
    if (sameUi(next, uiRef.current)) return;
    uiRef.current = next;
    const flip = () => {
      setUi(next);
      // The drawer belongs to its stop: leaving the stop closes it.
      if (drawerRef.current !== null && next.stop !== drawerRef.current) setDrawer(null);
    };
    // A transition: the flip's render yields to the next frames instead of landing inside one. Reduced motion cuts
    // (camera, card and rail at once, behind the veil): an urgent update, so the card can never trail the picture.
    if (reducedRef.current) flip();
    else startTransition(flip);
  }, []);

  // Per-frame DOM writes from the render loop (no React renders, no layout reads): pins, eye, compass, minimap, hover card.
  const onFrame = useCallback(
    (f: TourFrame) => {
      frame.current = f;
      const deg = 180 / Math.PI;
      if (needle.current) needle.current.style.transform = `rotateX(${(f.pitch * deg * 0.6).toFixed(2)}deg) rotateZ(${(f.yaw * deg).toFixed(2)}deg)`;
      if (mapDot.current) mapDot.current.style.transform = `translate3d(${(f.mu * 200).toFixed(1)}px, ${(f.mv * 124).toFixed(1)}px, 0)`;
      // Heading on the map: world z runs right, world x up.
      if (mapWedge.current) mapWedge.current.style.transform = `rotate(${(Math.atan2(-Math.cos(f.yaw), -Math.sin(f.yaw)) * deg).toFixed(1)}deg)`;
      const shown = (i: number) => f.pins[i * 3 + 2] > 0 && f.pins[i * 3 + 1] >= PIN_MIN_Y;
      const n = pinBox.current.length;
      for (let i = 0; i < n; i++) {
        pinX[i] = f.pins[i * 3];
        pinY[i] = f.pins[i * 3 + 1];
      }
      if (compactRef.current) spread(n, shown);
      pinBox.current.forEach((el, i) => {
        if (!el) return;
        el.style.transform = `translate3d(${pinX[i].toFixed(1)}px, ${pinY[i].toFixed(1)}px, 0)`;
        el.style.visibility = shown(i) ? "" : "hidden";
        const tick = pinTick.current[i];
        if (!tick) return;
        const dx = f.pins[i * 3] - pinX[i];
        const dy = f.pins[i * 3 + 1] - pinY[i];
        const len = Math.hypot(dx, dy);
        const on = len > 3 && shown(i);
        tick.style.visibility = on ? "visible" : "hidden";
        if (on) tick.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad) scaleX(${len.toFixed(1)})`;
      });
      if (eyeBox.current) {
        // Kept whole on screen (the 44 px button plus a margin; the right side also clears a desktop scrollbar).
        const ex = Math.min(Math.max(f.eye[0], 34), innerWidth - 50);
        eyeBox.current.style.transform = `translate3d(${ex.toFixed(1)}px, ${f.eye[1].toFixed(1)}px, 0)`;
        eyeBox.current.style.visibility = f.eye[2] ? "" : "hidden";
      }
      const h = hoverRef.current;
      const card = hoverCard.current;
      if (h !== null && card) {
        const x = f.pins[h * 3];
        const y = f.pins[h * 3 + 1];
        const above = y - 56 - cardH.current;
        card.style.transform = `translate3d(${Math.min(Math.max(x - 130, 16), innerWidth - 276).toFixed(1)}px, ${(above < 96 ? y + 10 : above).toFixed(1)}px, 0)`;
      }
      syncUi(f.q);
    },
    [syncUi],
  );
  useEffect(() => {
    frameRef.current = onFrame;
    return () => void (frameRef.current = null);
  }, [frameRef, onFrame]);
  // The hover card's height, read once per card rather than per frame.
  useLayoutEffect(() => {
    cardH.current = hover !== null ? (hoverCard.current?.offsetHeight ?? 0) : 0;
  }, [hover, shots]);

  // Pins pop in left to right in screen order, 35 ms apart; out in 150 ms.
  useEffect(() => {
    const els = pinInner.current.filter((e): e is HTMLSpanElement => !!e);
    if (reduced) return void utils.set(els, { opacity: ui.pins ? 1 : 0 });
    const f = frame.current;
    const order = els
      .map((el, i) => ({ el, x: f ? f.pins[i * 3] : i }))
      .sort((a, b) => a.x - b.x)
      .map((o) => o.el);
    const a: JSAnimation = ui.pins
      ? anime(order, {
          scale: [0.6, 1],
          opacity: [0, 1],
          duration: 180,
          ease: "outBack(1.7)",
          delay: stagger(35, { from: "first" }),
        })
      : anime(els, { opacity: 0, duration: 150, ease: ANIME_EASE.quart });
    return () => void a.cancel();
  }, [ui.pins, reduced]);

  const scrollToQ = useCallback(
    (q: number) => {
      const el = section.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + scrollY;
      scrollTo({
        top: top + q * (el.offsetHeight - innerHeight),
        behavior: reduced ? "auto" : "smooth",
      });
    },
    [reduced],
  );

  const startRoam = useCallback((room?: string) => {
    setDrawer(null);
    roam.current?.start(room);
  }, []);

  const pushed = drawer !== null && !compact;
  useEffect(() => {
    setPushed(pushed);
    return () => setPushed(false);
  }, [pushed, setPushed]);
  const stopNow = ui.stop >= 0 ? STOPS[ui.stop] : null;

  return (
    // reducedMotion="user": the drawer, the stage push and every other transform snap instead of sliding.
    <MotionConfig reducedMotion="user">
      {/* One element in both modes: Nav and the tone probe observe #explore once, at mount. */}
      <section
        ref={section}
        id="explore"
        data-tone="light"
        data-rail={ui.rail ? "" : undefined}
        aria-label="Explore a delivered world"
        // Starts on the hero's last viewport, so q = 0 is the scroll where the build ends: the tour's track carries on
        // from the build's with no gap. Transparent: the shared canvas (world.tsx) is behind.
        // pointer-events-none: its first viewport lies over the hero's last one (CTA there); controls opt back in.
        className={fallback ? "relative bg-paper py-[var(--section-pad)] text-ink" : "pointer-events-none relative -mt-[100svh] h-[640vh] text-ink desk:h-[800vh]"}
      >
        {/* Nav marker: the section counts as on screen from where it shows, past the hero it sits under. */}
        <div aria-hidden="true" data-nav="explore" className={`pointer-events-none absolute inset-x-0 bottom-0 ${fallback ? "top-0" : "top-[50vh]"}`} />
        {fallback ? (
          <NoWebGL />
        ) : (
          <>
            {/* Same pattern as the hero's skip link: sits at the section's top (focus scrolls there, not over the hero).
                The jump moves focus onto Process's first control so the next Tab does not land back in the tour. */}
            <a
              href="#process"
              // After the fragment jump (which blurs to the body): focus lands past the tour, not on the viewport.
              onClick={() => setTimeout(() => document.querySelector<HTMLElement>("#process button, #process a")?.focus({ preventScroll: true }))}
              // Fixed while focused: the section's top sits under the hero's last viewport.
              className="pointer-events-auto absolute left-[var(--inset)] top-24 z-30 -translate-y-[200%] inline-flex min-h-11 items-center rounded-full bg-ink px-4 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-paper opacity-0 focus-visible:fixed focus-visible:z-40 focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ink"
            >
              {EXPLORE.skip}
            </a>

            {!ready && <Warm />}
            {/* Pinned: the stage has reached the top (the hero's copy has gone). */}
            <div ref={sentinel} aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-px" />
            {/* The stage lets the pointer through (it arrives over the hero's last viewport): only its controls take it. */}
            <div className="pointer-events-none sticky top-0 h-svh overflow-hidden">
              <motion.div
                className="absolute inset-0"
                initial={false}
                animate={{ x: pushed ? "16vw" : 0 }}
                transition={pushed ? { duration: 0.32, ease: EASE.expo } : { duration: 0.18, ease: EASE.inout }}
              >
                {/* Legibility under the card and rail while walking. */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 bottom-0 h-[34%] bg-linear-to-t from-paper/90 via-paper/45 to-transparent transition-opacity duration-500 ${ui.rail ? "opacity-100" : "opacity-0"}`}
                />

                {/* Hairline frame, walkthrough only, desktop. */}
                <AnimatePresence>
                  {ui.walk && !compact && (
                    <motion.div
                      key="frame"
                      {...fade}
                      transition={{ duration: 0.3 }}
                      aria-hidden="true"
                      // Starts below the nav and outside the corner controls (compass, walk button at 44 px), so it crosses none of them.
                      className="pointer-events-none absolute inset-x-7 bottom-0 top-[88px] z-10 border-x border-t border-paper/70"
                    >
                      {["-left-px -translate-x-1/2", "-right-px translate-x-1/2", "left-1/2 -translate-x-1/2"].map((x) => (
                        <span key={x} className={`absolute -top-px ${x} -translate-y-1/2 font-display text-[13px] font-light leading-none text-paper`}>
                          +
                        </span>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Pins + hover preview. */}
                <div className={`absolute inset-0 z-20 ${ui.pins ? "pointer-events-auto" : "pointer-events-none"}`} aria-hidden={!ui.pins}>
                  {STOPS.map((s, i) => (
                    <div key={s.view} ref={(n) => void (pinBox.current[i] = n)} className="absolute left-0 top-0 will-change-transform">
                      {/* Pushed aside on a phone: a hairline from the tail back to the room's true spot. */}
                      <span
                        ref={(n) => void (pinTick.current[i] = n)}
                        aria-hidden="true"
                        className={`invisible absolute left-0 top-0 h-px w-px origin-left bg-ink/70 transition-opacity duration-150 ${ui.pins ? "opacity-100" : "opacity-0"}`}
                      />
                      <Pin
                        n={s.index}
                        inner={(n) => void (pinInner.current[i] = n)}
                        selected={hover === i}
                        tabIndex={ui.pins ? 0 : -1}
                        aria-label={`${s.index} ${s.label}: walk in`}
                        onPointerEnter={() => setHover(i)}
                        onPointerLeave={() => setHover(null)}
                        onFocus={() => setHover(i)}
                        onBlur={() => setHover(null)}
                        onClick={() => scrollToQ(dwellAt(i))}
                      />
                    </div>
                  ))}
                  {/* One instance, no key: a keyed swap would let the exiting card null the shared ref and strand the new one. */}
                  <AnimatePresence>
                    {ui.pins && hover !== null && <HoverCard ref={hoverCard} stop={STOPS[hover]} image={shots?.rooms[hover]} />}
                  </AnimatePresence>
                </div>

                {/* Eye hotspot: one per stop, opens the drawer. */}
                {/* z-30: above the room card, which can cover the eye's projected spot. */}
                <div ref={eyeBox} className="pointer-events-auto absolute left-0 top-0 z-30 will-change-transform">
                  <AnimatePresence>
                    {ui.eye >= 0 && (
                      <motion.button
                        key={ui.eye}
                        type="button"
                        aria-label={`${STOPS[ui.eye].label}: room details`}
                        onClick={() => setDrawer(ui.eye)}
                        initial={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.85 }}
                        animate={{
                          opacity: 1,
                          scale: 1,
                          transition: { duration: 0.12, ease: EASE.expo },
                        }}
                        exit={{ opacity: 0, transition: { duration: 0.1 } }}
                        className="absolute -left-[22px] -top-[22px] rounded-full focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-paper"
                      >
                        {!reduced && (
                          <motion.span
                            aria-hidden="true"
                            className="absolute inset-0 rounded-full border border-[#F4F5ED]"
                            initial={{ scale: 1, opacity: 0.5 }}
                            animate={{ scale: 1.6, opacity: 0 }}
                            transition={{ duration: 0.9, ease: EASE.quart }}
                          />
                        )}
                        <EyeGlyph />
                      </motion.button>
                    )}
                  </AnimatePresence>
                </div>

                {/* Compass, from the pins on. */}
                <motion.div
                  className="pointer-events-none absolute left-[var(--gutter)] top-[84px] z-20 desk:left-11 desk:top-[104px]"
                  initial={false}
                  animate={{ opacity: ui.opening ? 0 : 1 }}
                  transition={{ duration: 0.25 }}
                >
                  <Compass needle={needle} />
                </motion.div>

                <motion.div
                  className={`absolute right-[var(--gutter)] top-[84px] z-20 desk:right-11 desk:top-[104px] ${pinned ? "pointer-events-auto" : ""}`}
                  inert={!pinned}
                  initial={false}
                  animate={{ opacity: pinned ? 1 : 0 }}
                  transition={{ duration: 0.25 }}
                >
                  <Pill variant="ghost" tone="light" icon="arrow" size={compact ? "md" : "sm"} onClick={() => startRoam()} className="bg-paper/75">
                    {EXPLORE.roam}
                  </Pill>
                </motion.div>

                {/* Room card / outro card. */}
                {/* Landscape phones (≤ 480 px tall): the centred card would reach under the nav, so it moves to the bottom-left
                    corner at 90 %. */}
                {/* Sync presence, exiting and entering cards stacked in one grid cell: mode="wait" can strand the old card
                    for good when a fast scroll changes the key again mid-exit. */}
                <div className="pointer-events-none absolute bottom-[76px] left-1/2 z-20 grid -translate-x-1/2 items-end [&>*]:[grid-area:1/1] desk:bottom-[112px] desk:left-11 desk:translate-x-0 [@media(max-height:480px)]:bottom-3 [@media(max-height:480px)]:left-3 [@media(max-height:480px)]:origin-bottom-left [@media(max-height:480px)]:translate-x-0 [@media(max-height:480px)]:scale-90">
                  <AnimatePresence>
                    {ui.card >= 0 && <RoomCard key={ui.card} stop={STOPS[ui.card]} reduced={reduced} />}
                    {ui.outro && <OutroCard key="outro" reduced={reduced} onRoam={() => startRoam()} />}
                  </AnimatePresence>
                </div>

                {/* Rail (desktop) or slot-rolled index (mobile), minimap. The rail stays operable for the whole section
                (keyboard users reach the stops from the top) and shows while it holds focus. */}
                <motion.div
                  className={`absolute inset-x-0 bottom-6 z-20 flex justify-center desk:bottom-8 ${ui.rail || railFocus ? "pointer-events-auto" : "pointer-events-none"}`}
                  initial={false}
                  animate={{ opacity: ui.rail || railFocus ? 1 : 0 }}
                  transition={{ duration: 0.25 }}
                  onFocus={() => setRailFocus(true)}
                  onBlur={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setRailFocus(false)}
                >
                  {compact ? (
                    <p className="font-display text-[11px] font-semibold uppercase tracking-[0.18em]">
                      {stopNow && (
                        <>
                          <Roller value={`${stopNow.index} / ${pad(STOPS.length)}`} />
                          <span className="text-ink/80"> · </span>
                        </>
                      )}
                      <span className="text-ink/80">{stopNow ? stopNow.short : ui.at === 0 ? EXPLORE.railStart : EXPLORE.railEnd}</span>
                    </p>
                  ) : (
                    <Rail labels={RAIL_LABELS} active={ui.at} onSelect={(i) => scrollToQ(railQ(i))} />
                  )}
                </motion.div>
                {!compact && (
                  // Below 1320 px the centred rail reaches the bottom-right corner: lift the map above it.
                  <motion.div
                    className="pointer-events-none absolute bottom-[88px] right-11 z-20 min-[1320px]:bottom-8"
                    initial={false}
                    // Held back until its plan is drawn: never an empty card.
                    animate={{ opacity: ui.rail && shots ? 1 : 0 }}
                    transition={{ duration: 0.25, delay: ui.rail ? 0.12 : 0 }}
                  >
                    <Minimap image={shots?.map} dot={mapDot} wedge={mapWedge} />
                  </motion.div>
                )}
              </motion.div>
            </div>

            {/* display:contents: only passes the pointer back to the drawer and the free-roam overlay. */}
            <div className="pointer-events-auto contents">
              <Drawer
                stop={drawer !== null ? STOPS[drawer] : null}
                image={drawer !== null ? shots?.rooms[drawer] : undefined}
                sheet={compact}
                onClose={() => setDrawer(null)}
                onRoam={() => startRoam(drawer !== null ? STOPS[drawer].room : undefined)}
              />
              <Roam ref={roam} reduced={reduced} onActive={setRoaming} />
            </div>
            {/* Live regions exist from the start, so their first change is announced; one update per stop, not per frame. */}
            <p className="sr-only" role="status">
              {live ? EXPLORE.readyLive : ""}
            </p>
            <p className="sr-only" aria-live="polite">
              {stopNow ? `Room ${ui.stop + 1} of ${STOPS.length}: ${stopNow.label.toLowerCase()}` : ""}
            </p>
          </>
        )}
      </section>
    </MotionConfig>
  );
}

/** No WebGL: the world still, the seven rooms as a list, and the CTA. Renders inside #explore. */
function NoWebGL() {
  const t = EXPLORE.noWebGL;
  return (
    <div className="mx-auto max-w-[1200px] px-[var(--gutter)]">
      <div className="relative aspect-[16/9] overflow-hidden rounded-[14px] border border-line-l">
        {/* The clay still of this very world (world.jpg is the hero villa, a different house). */}
        <Image
          src="/stills/clay.webp"
          alt="Casa Verdant, the demo world, as a white model"
          fill
          sizes="(min-width: 1248px) 1200px, 100vw"
          loading="eager"
          className="object-cover"
        />
      </div>
      <h2 className="mt-12 font-cormorant text-[clamp(36px,4vw,64px)] font-light leading-none tracking-[-0.01em]">{t.title}</h2>
      <p className="mt-4 max-w-[46ch] font-body text-[16px] leading-[1.55] text-stone">{t.body}</p>
      <ol className="mt-10 grid gap-4 desk:grid-cols-2">
        {STOPS.map((s) => (
          <li key={s.view} className="rounded-2xl bg-vellum p-[22px]">
            <p className="font-display text-[11px] font-semibold uppercase tracking-[0.2em]">
              {s.index} · {s.label}
            </p>
            <h3 className="mt-2 font-cormorant text-[28px] leading-[1.05]">{s.title}</h3>
            <p className="mt-3 font-body text-[14px] leading-[1.5] text-stone">{s.body}</p>
            <AreaChip stop={s} className="mt-4" />
          </li>
        ))}
      </ol>
      <Pill variant="primary" tone="light" icon="diag" href={t.cta.href} className="mt-10">
        {t.cta.label}
      </Pill>
    </div>
  );
}
