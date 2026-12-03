"use client";

import { animate as anime, stagger, utils, type JSAnimation } from "animejs";
import { AnimatePresence, MotionConfig, animate, motion, useMotionValue, useMotionValueEvent, useScroll, useTransform } from "motion/react";
import Image, { getImageProps } from "next/image";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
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
import { inLull } from "@/lib/lull";
import type { Shots, Tour, TourFrame } from "@/three/tour";
import { useLanding } from "./context";
import { Roam, type RoamHandle } from "./roam";

// §2.3 Explore: a delivered world, live. A pinned track drives the three.js tour (three/tour.ts) and
// the DOM layer: clay hold → pins → dive → 7 room stops with cards, eye hotspots and the drawer →
// crane out → outro card. Free roam swaps the stage for the full viewer (one WebGL context).

const COMPACT = "(max-width: 899.98px), (pointer: coarse)";
const subCompact = (cb: () => void) => {
  const mq = matchMedia(COMPACT);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

interface Ui {
  caption: boolean;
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
    caption: q < TOUR.caption,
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
/** A scrolled-past tour waiting for a scroll lull to free its context (see inLull); flushed before a new one starts. */
let parked: (() => void) | null = null;
const fade = {
  initial: { opacity: 0 },
  animate: { opacity: 1 },
  exit: { opacity: 0 },
};
// Clay poster, art-directed so phones fetch only clay-m (eager: it must already be there when the stage pins).
const clay = { alt: "", fill: true, sizes: "100vw", loading: "eager" } as const;
const clayDesk = getImageProps({ ...clay, src: "/stills/clay.webp" }).props;
const clayMobile = getImageProps({ ...clay, src: "/stills/clay-m.webp" }).props;
// Pin disc sits 46 px above its anchor (pin.tsx): hide pins whose disc would slide under the 72 px nav.
const PIN_MIN_Y = 72 + 46;

export function Explore() {
  const { ready, reduced, hasWebGL, exploreGL, setExploreGL, introDone } = useLanding();
  const compact = useSyncExternalStore(
    subCompact,
    () => matchMedia(COMPACT).matches,
    () => false,
  );

  const section = useRef<HTMLElement>(null);
  const canvasBox = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const needle = useRef<HTMLDivElement>(null);
  const mapDot = useRef<HTMLDivElement>(null);
  const mapWedge = useRef<HTMLDivElement>(null);
  const pinBox = useRef<(HTMLDivElement | null)[]>([]);
  const pinInner = useRef<(HTMLSpanElement | null)[]>([]);
  const eyeBox = useRef<HTMLDivElement>(null);
  const hoverCard = useRef<HTMLDivElement>(null);
  const roam = useRef<RoamHandle>(null);
  const tour = useRef<Tour | null>(null);
  /** Desktop: a scrolled-past tour, parked (no frames) with its GPU state, so coming back up costs no rebuild. */
  const kept = useRef<{ t: Tour; lite: boolean; reduced: boolean } | null>(null);
  const frame = useRef<TourFrame | null>(null);
  const shotsRef = useRef<Shots | null>(null);

  const [past, setPast] = useState(false);
  const pastRef = useRef(past);
  useLayoutEffect(() => {
    pastRef.current = past; // before the engine effect's cleanup (passive) reads it
    return () => void (pastRef.current = false); // unmount: the engine's cleanup disposes rather than parks
  }, [past]);
  const [roaming, setRoaming] = useState(false);
  const [failed, setFailed] = useState(false);
  const [live, setLive] = useState(false);
  const [lost, setLost] = useState(false);
  const [load, setLoad] = useState(0);
  const [shots, setShots] = useState<Shots | null>(null);
  const [ui, setUi] = useState<Ui>(() => uiAt(0));
  const [hover, setHover] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<number | null>(null);
  const [railFocus, setRailFocus] = useState(false);
  const uiRef = useRef(ui);
  const hoverRef = useRef(hover);
  const drawerRef = useRef(drawer);
  const liveRef = useRef(false);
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
  // Engaged once the hero intro is done (a GL context and world compile mid-intro stall it; setup then runs in
  // scroll lulls while the visitor is in the hero, and the loop only runs on screen) until the section has scrolled past.
  const active = hasWebGL === true && ready && introDone && !past && !roaming && !failed;
  // One rendering context per page (spec §4.2): while this or free roam holds it, Process stays unmounted.
  const holdsGL = active || roaming;
  useEffect(() => {
    setExploreGL(holdsGL);
    return () => setExploreGL(false);
  }, [holdsGL, setExploreGL]);

  const { scrollYProgress } = useScroll({
    target: section,
    offset: ["start start", "end end"],
  });
  useMotionValueEvent(scrollYProgress, "change", (q) => tour.current?.setTarget(q));

  // The engine drops the context as soon as the section has scrolled past, so Process (directly below) can take it.
  useEffect(() => {
    const el = section.current;
    if (!el || fallback) return;
    let scrolledPast = false; // latest observed state: a pending lull drops out if the visitor went back down meanwhile
    let gone = false;
    const keep = new IntersectionObserver(
      ([e]) => {
        scrolledPast = !e.isIntersecting && e.boundingClientRect.top < 0;
        // Coming back up, Process is still on screen and rendering: taking the context back (its dispose, the
        // tour's links and uploads) waits for a scroll lull, with the clay poster up until then.
        if (scrolledPast) setPast(true);
        else inLull(() => gone || scrolledPast || setPast(false));
      },
      // -1px: an edge-touch counts as intersecting, which would hold the context at the #process anchor. The huge
      // bottom margin makes "still below" count as intersecting, so a jump over the section (nav link, #hash)
      // flips the state and fires; a plain viewport root sees not-intersecting on both sides and never calls back.
      { rootMargin: "-1px 0px 100000px 0px" },
    );
    keep.observe(el);
    return () => {
      gone = true;
      keep.disconnect();
    };
  }, [fallback]);

  // Assemble the next world (CPU only, idle slices) whenever the engine is not engaged: under the loader (so a
  // visitor who scrolls straight on still meets a built world), scrolled past, or in free roam.
  useEffect(() => {
    if (hasWebGL !== true || fallback || active) return;
    let cancelled = false;
    const go = () => import("@/three/tour").then((m) => cancelled || m.prewarm(compact)).catch(() => undefined);
    // Safari has no requestIdleCallback: a short timeout stands in (the assembly itself still yields).
    const idle = typeof requestIdleCallback === "function";
    // Short cap: the loader can end before a long-capped idle callback fires, which cancels the prewarm.
    const id = idle ? requestIdleCallback(go, { timeout: 300 }) : window.setTimeout(go, 200);
    return () => {
      cancelled = true;
      if (idle) cancelIdleCallback(id);
      else clearTimeout(id);
    };
  }, [hasWebGL, fallback, active, compact]);
  // Unmount (or Activity hiding the page): drop an unclaimed world and the stills' object URLs.
  useEffect(
    () => () => {
      void import("@/three/tour").then((m) => m.release()).catch(() => undefined);
      kept.current?.t.dispose();
      kept.current = null;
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
    setUi(next);
    // The drawer belongs to its stop: leaving the stop closes it.
    if (drawerRef.current !== null && next.stop !== drawerRef.current) setDrawer(null);
  }, []);

  // Per-frame DOM writes from the render loop (no React renders): pins, eye, compass, minimap, hover card.
  const onFrame = useCallback(
    (f: TourFrame) => {
      frame.current = f;
      const deg = 180 / Math.PI;
      if (needle.current) needle.current.style.transform = `rotateX(${(f.pitch * deg * 0.6).toFixed(2)}deg) rotateZ(${(f.yaw * deg).toFixed(2)}deg)`;
      if (mapDot.current) mapDot.current.style.transform = `translate3d(${(f.mu * 200).toFixed(1)}px, ${(f.mv * 124).toFixed(1)}px, 0)`;
      // Heading on the map: world z runs right, world x up.
      if (mapWedge.current) mapWedge.current.style.transform = `rotate(${(Math.atan2(-Math.cos(f.yaw), -Math.sin(f.yaw)) * deg).toFixed(1)}deg)`;
      pinBox.current.forEach((el, i) => {
        if (!el) return;
        el.style.transform = `translate3d(${f.pins[i * 3].toFixed(1)}px, ${f.pins[i * 3 + 1].toFixed(1)}px, 0)`;
        el.style.visibility = f.pins[i * 3 + 2] && f.pins[i * 3 + 1] >= PIN_MIN_Y ? "" : "hidden";
      });
      if (eyeBox.current) {
        eyeBox.current.style.transform = `translate3d(${f.eye[0].toFixed(1)}px, ${f.eye[1].toFixed(1)}px, 0)`;
        eyeBox.current.style.visibility = f.eye[2] ? "" : "hidden";
      }
      const h = hoverRef.current;
      const card = hoverCard.current;
      if (h !== null && card) {
        const x = f.pins[h * 3];
        const y = f.pins[h * 3 + 1];
        const above = y - 56 - card.offsetHeight;
        const w = canvasBox.current?.clientWidth ?? innerWidth;
        card.style.transform = `translate3d(${Math.min(Math.max(x - 130, 16), w - 276).toFixed(1)}px, ${(above < 96 ? y + 10 : above).toFixed(1)}px, 0)`;
      }
      syncUi(f.q);
      if (!liveRef.current) {
        liveRef.current = true;
        setLive(true);
      }
    },
    [syncUi],
  );

  const onVeil = useCallback(() => {
    if (veil.current) animate(veil.current, { opacity: reduced ? [0, 1, 1, 0] : [0, 0.6, 0] }, { duration: 0.28, ease: "linear" });
  }, [reduced]);

  // Engine lifecycle. Everything it creates is torn down in cleanup (Activity, roam, distance).
  // Waits for exploreGL to commit: React runs every passive cleanup before any passive mount in a commit, so
  // Process disposes its engine (its effect depends on exploreGL) before this creates the tour's context.
  useEffect(() => {
    const el = canvasBox.current;
    if (!active || !exploreGL || !el) return;
    parked?.();
    const ac = new AbortController();
    let made: Tour | null = null;
    const k = kept.current;
    kept.current = null;
    if (k && k.lite === compact && k.reduced === reduced) {
      made = tour.current = k.t;
      k.t.setTarget(scrollYProgress.get());
      k.t.park(false);
    } else k?.t.dispose();
    if (!made)
      import("@/three/tour")
        .then(async ({ createTour }) => {
          if (ac.signal.aborted) return;
          setLoad((l) => Math.max(l, 0.4));
          const t = await createTour(
            {
              container: el,
              lite: compact,
              reduced,
              onFrame,
              onVeil,
              onLost: () => setLost(true),
              onRestored: () => setLost(false),
            },
            (p) => setLoad((l) => Math.max(l, p)),
            ac.signal,
          );
          if (!t) return void (ac.signal.aborted || setFailed(true));
          if (ac.signal.aborted) return t.dispose();
          made = tour.current = t;
          t.setTarget(scrollYProgress.get());
          if (!shotsRef.current)
            t.shots()
              .then((s) => setShots((shotsRef.current = s)))
              .catch(() => undefined);
        })
        .catch(() => setFailed(true));
    return () => {
      ac.abort();
      // Scrolled past, its loop has already stopped, so the context can wait for a lull (Process may take a second
      // one meanwhile; only one renders). Otherwise (free roam takes over, unmount) it goes at once.
      // The clay poster's 500 ms filtered fade back in costs ~100 ms of GPU per frame at DPR 2, so it waits too.
      const t = made;
      tour.current = null;
      const reset = () => {
        liveRef.current = false;
        setLive(false);
        // The disposed stage can no longer restore, and a rebuild starts its count from zero.
        setLost(false);
        setLoad(0);
      };
      if (t && pastRef.current && !compact) {
        // Desktop keeps it (one more resident context while Process runs; only one renders): re-entry from
        // below is then a resume, not a rebuild whose links and uploads stall the scroll.
        t.park(true);
        kept.current = { t, lite: compact, reduced };
        inLull(() => {
          if (kept.current?.t !== t) return;
          liveRef.current = false;
          setLive(false);
        });
      } else if (t && pastRef.current) {
        const flush = inLull(() => {
          if (parked === flush) parked = null;
          t.dispose();
          reset();
        });
        parked = flush;
      } else {
        t?.dispose();
        reset();
      }
    };
  }, [active, exploreGL, compact, reduced, onFrame, onVeil, scrollYProgress]);

  // Pins pop in left to right in screen order, 35 ms apart (V3); out in 150 ms.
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

  const pct = useMotionValue(0);
  const pctText = useTransform(pct, (v) => String(Math.round(v)).padStart(3, "0"));
  useEffect(() => {
    if (!load) return void pct.jump(0);
    const a = animate(pct, load * 100, { duration: 0.6, ease: EASE.quart });
    return () => a.stop();
  }, [load, pct]);

  const pushed = drawer !== null && !compact;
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
        // Pulled up under the hero (z-35) by its last viewport plus the dive (5 % of its track), so the stage is pinned
        // while the dive fades onto it: -(100svh + 0.05 * (hero - 100svh)), heroes 320vh / 420vh. #explore links land
        // past the dive (negative scroll margin), on the clay hold rather than the hero's last frame.
        className={
          fallback
            ? "relative bg-paper py-[var(--section-pad)] text-ink"
            : "relative -mt-[calc(95svh+16vh)] -scroll-mt-[16vh] h-[640vh] bg-paper text-ink desk:-mt-[calc(95svh+21vh)] desk:-scroll-mt-[21vh] desk:h-[800vh]"
        }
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
              // Fixed while focused: the section's top sits under the hero's last viewport (z-35).
              className="absolute left-[var(--inset)] top-24 z-30 -translate-y-[200%] rounded-full bg-ink px-4 py-2 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-paper opacity-0 focus-visible:fixed focus-visible:z-40 focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ink"
            >
              {EXPLORE.skip}
            </a>

            <div className="sticky top-0 h-svh overflow-hidden">
              <motion.div
                className="absolute inset-0"
                initial={false}
                animate={{ x: pushed ? "16vw" : 0 }}
                transition={pushed ? { duration: 0.32, ease: EASE.expo } : { duration: 0.18, ease: EASE.inout }}
              >
                {/* Same grade BuyerTourViewer shipped with: a touch of contrast and saturation. Desktop applies it in the
                    engine's finish pass; lite renders straight to the canvas, so CSS grades it. */}
                <div ref={canvasBox} className={`absolute inset-0 ${compact ? "[filter:contrast(1.07)_saturate(1.06)]" : ""}`} />

                {/* Clay poster: covers the chunk import, the ~0.9 s build and a lost context. */}
                <div
                  className={`pointer-events-none absolute inset-0 transition-opacity duration-500 [filter:contrast(1.07)_saturate(1.06)] ${live && !lost ? "opacity-0" : "opacity-100"}`}
                >
                  <picture>
                    <source media={COMPACT} srcSet={clayMobile.srcSet} sizes="100vw" />
                    <img {...clayDesk} alt="" className="object-cover" />
                  </picture>
                </div>
                <div ref={veil} className="pointer-events-none absolute inset-0 bg-paper opacity-0" />
                {/* Legibility under the card and rail while walking. */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-x-0 bottom-0 h-[34%] bg-linear-to-t from-paper/90 via-paper/45 to-transparent transition-opacity duration-500 ${ui.rail ? "opacity-100" : "opacity-0"}`}
                />

                {/* Hairline frame (V2), walkthrough only, desktop. */}
                <AnimatePresence>
                  {ui.walk && !compact && (
                    <motion.div
                      key="frame"
                      {...fade}
                      transition={{ duration: 0.3 }}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 z-10 text-paper/70"
                    >
                      <span className="absolute inset-y-0 left-7 w-px bg-current" />
                      <span className="absolute inset-y-0 right-7 w-px bg-current" />
                      <span className="absolute inset-x-0 top-[88px] h-px bg-current" />
                      {["left-7 -translate-x-1/2", "right-7 translate-x-1/2", "left-1/2 -translate-x-1/2"].map((x) => (
                        <span key={x} className={`absolute top-[88px] ${x} -translate-y-1/2 font-display text-[13px] font-light leading-none text-paper`}>
                          +
                        </span>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Pins (V3) + hover preview. */}
                <div className={`absolute inset-0 z-20 ${ui.pins ? "" : "pointer-events-none"}`} aria-hidden={!ui.pins}>
                  {STOPS.map((s, i) => (
                    <div key={s.view} ref={(n) => void (pinBox.current[i] = n)} className="absolute left-0 top-0 will-change-transform">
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

                {/* Eye hotspot (V2): one per stop, opens the drawer. */}
                {/* z-30: above the room card, which can cover the eye's projected spot. */}
                <div ref={eyeBox} className="absolute left-0 top-0 z-30 will-change-transform">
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

                {/* Clay hold: breadcrumb + real preparing %, caption. */}
                <AnimatePresence>
                  {ui.caption && (
                    <motion.div key="hold" {...fade} transition={{ duration: 0.2 }} className="pointer-events-none absolute inset-0 z-10">
                      {/* Hidden on landscape phones: at any height there it prints over the clay roof (the status stays for AT). */}
                      <div className="absolute inset-x-0 top-[148px] flex flex-col items-center gap-2.5 font-display text-[10px] uppercase tracking-[0.32em] text-ink/70 desk:top-[100px] [@media(max-height:480px)]:hidden">
                        <p>
                          {EXPLORE.breadcrumb.map((b, i) => (
                            <span key={b}>
                              {i > 0 && <span className="px-3">—</span>}
                              <span className={i === EXPLORE.breadcrumb.length - 1 ? "font-semibold text-ink" : ""}>{b}</span>
                            </span>
                          ))}
                        </p>
                        {/* Visual only: the count changes every frame; the sr-only status below announces once. */}
                        <p aria-hidden="true" className="tabular-nums">
                          {live ? (
                            <span className="font-semibold text-ink">{EXPLORE.ready}</span>
                          ) : (
                            <>
                              {EXPLORE.preparing} <motion.span className="font-semibold text-ink">{pctText}</motion.span>%
                            </>
                          )}
                        </p>
                      </div>
                      {/* Landscape phones: smaller and lower, so it clears the clay model. */}
                      <h2 className="absolute inset-x-0 bottom-[13svh] text-balance px-[var(--gutter)] text-center font-cormorant text-[clamp(36px,4vw,64px)] font-light leading-none tracking-[-0.01em] [@media(max-height:480px)]:bottom-[6svh] [@media(max-height:480px)]:text-[28px]">
                        {EXPLORE.caption}
                      </h2>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Compass (V3), from the pins on. */}
                <motion.div
                  className="pointer-events-none absolute left-[var(--gutter)] top-[84px] z-20 desk:left-11 desk:top-[104px]"
                  initial={false}
                  animate={{ opacity: ui.caption ? 0 : 1 }}
                  transition={{ duration: 0.25 }}
                >
                  <Compass needle={needle} />
                </motion.div>

                <div className="absolute right-[var(--gutter)] top-[84px] z-20 desk:right-11 desk:top-[104px]">
                  <Pill variant="ghost" tone="light" icon="arrow" size={compact ? "md" : "sm"} onClick={() => startRoam()} className="bg-paper/75">
                    {EXPLORE.roam}
                  </Pill>
                </div>

                {/* Room card (V4) / outro card. */}
                {/* Landscape phones (≤ 480 px tall): the centred card would reach under the nav, so it moves to the bottom-left
                    corner at 90 %. */}
                {/* Sync presence, exiting and entering cards stacked in one grid cell: mode="wait" stranded the old card
                    for good in production builds when a fast scroll changed the key again mid-exit. */}
                <div className="pointer-events-none absolute bottom-[76px] left-1/2 z-20 grid -translate-x-1/2 items-end [&>*]:[grid-area:1/1] desk:bottom-[112px] desk:left-11 desk:translate-x-0 [@media(max-height:480px)]:bottom-3 [@media(max-height:480px)]:left-3 [@media(max-height:480px)]:origin-bottom-left [@media(max-height:480px)]:translate-x-0 [@media(max-height:480px)]:scale-90">
                  <AnimatePresence>
                    {ui.card >= 0 && <RoomCard key={ui.card} stop={STOPS[ui.card]} reduced={reduced} />}
                    {ui.outro && <OutroCard key="outro" reduced={reduced} onRoam={() => startRoam()} />}
                  </AnimatePresence>
                </div>

                {/* Rail (desktop) or slot-rolled index (mobile), minimap. The rail stays operable for the whole section
                (keyboard users reach the stops from the top) and shows while it holds focus. */}
                <motion.div
                  className={`absolute inset-x-0 bottom-6 z-20 flex justify-center desk:bottom-8 ${ui.rail || railFocus ? "" : "pointer-events-none"}`}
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
                    animate={{ opacity: ui.rail ? 1 : 0 }}
                    transition={{ duration: 0.25 }}
                  >
                    <Minimap image={shots?.map} dot={mapDot} wedge={mapWedge} />
                  </motion.div>
                )}
              </motion.div>
            </div>

            <Drawer
              stop={drawer !== null ? STOPS[drawer] : null}
              image={drawer !== null ? shots?.rooms[drawer] : undefined}
              sheet={compact}
              onClose={() => setDrawer(null)}
              onRoam={() => startRoam(drawer !== null ? STOPS[drawer].room : undefined)}
            />
            <Roam ref={roam} reduced={reduced} onActive={setRoaming} />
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

/** No WebGL: the world still, the seven rooms as a list, and the CTA (spec §2.3). Renders inside #explore. */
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
