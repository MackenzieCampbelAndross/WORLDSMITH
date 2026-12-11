"use client";

import { animate, MotionConfig, motion, useInView } from "motion/react";
import { getImageProps } from "next/image";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { TOUR } from "@/content/rooms";
import { EASE } from "@/lib/ease";
import { inLull } from "@/lib/lull";
import type { BrickInfo, Tour, TourFrame } from "@/three/tour";
import { useLanding } from "./context";

// The hero's brick build and the Explore tour share one engine (three/tour.ts) on one sticky canvas that spans both
// tracks; their DOM layers sit above it. Page scroll feeds the engine directly, so the build and the tour are one
// continuous camera move.

export const COMPACT = "(max-width: 899.98px), (pointer: coarse)";
const subCompact = (cb: () => void) => {
  const mq = matchMedia(COMPACT);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

export interface WorldState {
  /** The engine once its bricks are linked (null before, without WebGL, or while free roam has the context). */
  engine: Tour | null;
  /** Brick count, once the build has drawn its first frame. */
  bricks: BrickInfo | null;
  /** The world is linked and uploaded (the tour can run). */
  live: boolean;
  /** The engine cannot run: the hero falls back to its image sequence, Explore to its static rooms. */
  failed: boolean;
  compact: boolean;
  /** Explore's per-frame handler (pins, compass, minimap): DOM writes only. */
  frameRef: RefObject<((f: TourFrame) => void) | null>;
  setRoaming: (on: boolean) => void;
  /** Desktop drawer: the stage slides aside. */
  setPushed: (on: boolean) => void;
}

const Ctx = createContext<WorldState | null>(null);

export function useWorld(): WorldState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWorld must be used inside <World>");
  return v;
}

/** A scrolled-past engine waiting for a scroll lull to free its context (see inLull); flushed before a new one starts. */
let parked: (() => void) | null = null;
// Lost context only: the clay still of this world, art-directed so phones fetch clay-m.
/** The engine waits at most this long for the loader drawing (a loader that never reports must not hold it). */
const INTRO_CAP_MS = 1500;
const clay = { alt: "", fill: true, sizes: "100vw" } as const;
const clayDesk = getImageProps({ ...clay, src: "/stills/clay.webp" }).props;
const clayMobile = getImageProps({ ...clay, src: "/stills/clay-m.webp" }).props;

/** Save-Data or a 2g connection: the world loads only when the visitor gets near it. */
const lean = () => {
  const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return Boolean(net?.saveData) || /2g/.test(net?.effectiveType ?? "");
};

export function World({ children }: { children: ReactNode }) {
  const { ready, reduced, hasWebGL, exploreGL, setExploreGL, reportLoad, intro } = useLanding();
  const compact = useSyncExternalStore(subCompact, () => matchMedia(COMPACT).matches, () => false);
  const wrap = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const veil = useRef<HTMLDivElement>(null);
  const stick = useRef<HTMLDivElement>(null);
  // Stills of a disposed engine (phones): the tour's closing view and the page top, each shown only while the page is
  // where it was drawn, until the successor has drawn there itself.
  const endRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLCanvasElement>(null);
  const holdRef = useRef({ end: false, top: false });
  const topWait = useRef(false);
  const frameRef = useRef<((f: TourFrame) => void) | null>(null);
  const kept = useRef<{ t: Tour; lite: boolean; reduced: boolean } | null>(null);
  const engineRef = useRef<Tour | null>(null);
  const [engine, setEngine] = useState<Tour | null>(null);
  const [bricks, setBricks] = useState<BrickInfo | null>(null);
  const [live, setLive] = useState(false);
  const [lost, setLost] = useState(false);
  const [failed, setFailed] = useState(false);
  const [past, setPast] = useState(false);
  const [roaming, setRoaming] = useState(false);
  const [pushed, setPushed] = useState(false);
  const inView = useInView(wrap, { margin: "-1px 0px -1px 0px" }); // an edge-touch (#film jump) is not in view
  const pastRef = useRef(past);
  useLayoutEffect(() => {
    pastRef.current = past; // before the engine effect's cleanup (passive) reads it
    return () => void (pastRef.current = false); // unmount: the engine's cleanup disposes rather than parks
  }, [past]);

  const gl = hasWebGL !== false && !failed;
  const active = hasWebGL === true && !failed && !past && !roaming;
  // Only one context renders at a time; desktop keeps the parked tour context resident. While this or free roam
  // holds the screen, Process stays unmounted.
  const holdsGL = active || roaming;
  useEffect(() => {
    setExploreGL(holdsGL);
    return () => setExploreGL(false);
  }, [holdsGL, setExploreGL]);

  // The loader waits for the first brick frame; a world below the fold (deep link, restored scroll) cannot draw one.
  useEffect(() => {
    if (hasWebGL !== true || failed || ready || inView) return;
    const t = setTimeout(() => reportLoad(1), 300);
    return () => clearTimeout(t);
  }, [hasWebGL, failed, ready, inView, reportLoad]);
  useEffect(() => {
    if (failed) reportLoad(1);
  }, [failed, reportLoad]);

  // Scrolled past the tour: the engine stops, so Process (below) can take the context.
  useEffect(() => {
    const el = wrap.current;
    if (!el || hasWebGL !== true || failed) return;
    let scrolledPast = false; // latest observed state: a pending lull drops out if the visitor went back down meanwhile
    let gone = false;
    const keep = new IntersectionObserver(
      ([e]) => {
        scrolledPast = !e.isIntersecting && e.boundingClientRect.top < 0;
        // Coming back up, Process is still on screen and rendering: taking the context back waits for a scroll lull.
        if (scrolledPast) setPast(true);
        // A kept (parked) engine resumes at once: no new context, nothing to set up. A disposed one is rebuilt in a lull.
        else if (kept.current) setPast(false);
        else inLull(() => gone || scrolledPast || setPast(false));
      },
      // -1px: an edge-touch counts as intersecting. The huge bottom margin makes "still below" count as intersecting,
      // so a jump over the section (nav link, #hash) flips the state and fires.
      { rootMargin: "-1px 0px 100000px 0px" },
    );
    keep.observe(el);
    return () => {
      gone = true;
      keep.disconnect();
    };
  }, [hasWebGL, failed]);

  // Assemble the world (CPU only, idle slices) from the start, mostly while the loader is up, so its GPU setup can
  // begin as soon as the intro has played; and again once a scrolled-past engine was disposed (phones), so the way back
  // in meets a built world. Not while a parked engine is kept (it resumes with its own) or free roam builds its own.
  // prewarm is idempotent while an assembly is pending. The free-roam viewer's chunk is fetched in the same idle slot.
  const startedRef = useRef(false);
  useEffect(() => {
    if (hasWebGL !== true || failed || lean() || roaming || kept.current || (active && startedRef.current)) return;
    let cancelled = false;
    const go = () => {
      startedRef.current = true;
      import("@/three/tour")
        .then((m) => cancelled || m.prewarm(compact))
        .catch(() => undefined);
      void import("./viewer").catch(() => undefined);
    };
    const idle = typeof requestIdleCallback === "function";
    const id = idle ? requestIdleCallback(go, { timeout: 300 }) : window.setTimeout(go, 200);
    return () => {
      cancelled = true;
      if (idle) cancelIdleCallback(id);
      else clearTimeout(id);
    };
  }, [hasWebGL, failed, active, roaming, compact]);
  useEffect(
    () => () => {
      void import("@/three/tour").then((m) => m.release()).catch(() => undefined);
      kept.current?.t.dispose();
      kept.current = null;
    },
    [],
  );

  const track = useRef({ h0: 0, h1: 1, t0: 1, t1: 2 });
  /** Shows a held still only where it is the right picture: anywhere else the stage waits on its paper. */
  const pick = useCallback(() => {
    const { end, top } = holdRef.current;
    const { h0, t1 } = track.current;
    if (endRef.current) endRef.current.style.visibility = end && scrollY >= t1 ? "visible" : "hidden";
    if (topRef.current) topRef.current.style.visibility = top && scrollY <= h0 + 1 ? "visible" : "hidden";
  }, []);
  const hold = useCallback(
    (which: "end" | "top", on: boolean) => {
      holdRef.current[which] = on;
      pick();
    },
    [pick],
  );
  useEffect(() => {
    addEventListener("scroll", pick, { passive: true });
    return () => removeEventListener("scroll", pick);
  }, [pick]);

  const onVeil = useCallback(() => {
    if (veil.current) animate(veil.current, { opacity: [0, 1, 1, 0] }, { duration: 0.28, ease: "linear" });
  }, []);

  // Engine lifecycle. Waits for exploreGL to commit: React runs every passive cleanup before any passive mount in a
  // commit, so Process disposes its engine (its effect depends on exploreGL) before this creates the context.
  useEffect(() => {
    const el = host.current;
    if (!active || !exploreGL || !el) return;
    const k = kept.current;
    kept.current = null; // taken first: a phone engine still waiting for its lull resumes instead of being flushed
    parked?.();
    const [end, top] = [endRef.current, topRef.current];
    const ac = new AbortController();
    let made: Tour | null = null;
    const take = (t: Tour) => {
      made = engineRef.current = t;
      setEngine(t);
    };
    if (k && k.lite === compact && k.reduced === reduced) {
      take(k.t);
      k.t.park(false);
      k.t.setScroll(scrollY); // the first resumed frame draws where the page is
    } else k?.t.dispose();
    if (!made)
      import("@/three/tour")
        .then(async ({ createTour }) => {
          if (ac.signal.aborted) return;
          const t = await createTour(
            {
              container: el,
              lite: compact,
              reduced,
              eager: !lean(),
              start: Promise.race([intro, new Promise((r) => setTimeout(r, INTRO_CAP_MS))]),
              onFrame: (f) => {
                frameRef.current?.(f);
                if (topWait.current) {
                  topWait.current = false;
                  hold("top", false);
                }
              },
              onBricks: (info) => {
                setBricks(info);
                reportLoad(1);
              },
              onLive: () => {
                setLive(true);
                hold("end", false);
              },
              onVeil,
              onLost: () => setLost(true),
              onRestored: () => setLost(false),
            },
            ac.signal,
          );
          if (!t) return void (ac.signal.aborted || setFailed(true));
          if (ac.signal.aborted) return t.dispose();
          take(t);
        })
        .catch((e) => {
          console.error("[world]", e);
          setFailed(true);
        });
    return () => {
      ac.abort();
      const t: Tour | null = made;
      engineRef.current = null;
      setEngine(null);
      const reset = () => {
        setLive(false);
        setLost(false);
      };
      if (t && pastRef.current) {
        // Kept (one more resident context while Process runs; only one renders): re-entry from below is then a
        // resume, not a rebuild whose links and uploads stall the scroll. Parked at once, so a stopped engine never
        // draws its stale view when the stage comes back on screen.
        t.park(true);
        const k = (kept.current = { t, lite: compact, reduced });
        if (!compact) return;
        // Phones free the context in the next scroll lull, unless the visitor came back first.
        const flush = inLull(() => {
          if (parked === flush) parked = null;
          if (kept.current !== k) return;
          kept.current = null;
          // Phones: the way back in (from below, or a jump to the top) shows this engine's view of that spot, held
          // until the rebuilt engine has drawn it (never a stale frame, never the empty paper).
          holdRef.current = { end: !!end && t.snapshot(end), top: !!top && t.snapshot(top, track.current.h0) };
          pick();
          t.dispose();
          reset();
          if (!lean()) void import("@/three/tour").then((m) => m.prewarm(compact)).catch(() => undefined);
        });
        parked = flush;
      } else {
        t?.dispose();
        reset();
      }
    };
  }, [active, exploreGL, compact, reduced, onVeil, reportLoad, hold, pick, intro]);

  // Page scroll and the two tracks feed the engine; layout is read on resize only. Spans are measured against the
  // sticky stage's own height (svh), the unit Explore's pull-up uses, so the tour starts exactly where the build ends.
  const seamRef = useRef(false);
  useEffect(() => {
    const el = wrap.current;
    if (!engine || !el) return;
    const measure = () => {
      const hero = el.querySelector<HTMLElement>("#top");
      const tour = el.querySelector<HTMLElement>("#explore");
      if (!hero || !tour) return;
      const vh = host.current?.clientHeight || innerHeight;
      const h0 = hero.getBoundingClientRect().top + scrollY;
      const h1 = h0 + hero.offsetHeight - vh;
      track.current = { h0, h1, t0: h1, t1: h1 + tour.offsetHeight - vh };
      engine.setTrack(track.current);
    };
    // Past the walkthrough with the world still not up (a jump to the film): no clay stand-in at the seam, the stage
    // goes to the film's ink instead.
    const onScroll = () => {
      engine.setScroll(scrollY);
      const { t0, t1 } = track.current;
      const next = !live && scrollY > t0 + TOUR.crane * (t1 - t0);
      if (next === seamRef.current) return;
      seamRef.current = next;
      if (host.current) host.current.style.visibility = next ? "hidden" : "";
      if (stick.current) stick.current.style.backgroundColor = next ? "var(--color-ink)" : "";
    };
    measure();
    onScroll();
    // The page-top still goes with this engine's next frame: the hero's effects (intro) have fed it by then.
    topWait.current = true;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener("resize", measure);
    addEventListener("scroll", onScroll, { passive: true });
    return () => {
      ro.disconnect();
      removeEventListener("resize", measure);
      removeEventListener("scroll", onScroll);
    };
  }, [engine, hold, live]);

  // The world loads in the background from the start; its GPU work waits for moments when nothing on screen moves
  // (no scroll, intro played). On Save-Data / 2g only once the visitor is halfway through the build.
  useEffect(() => {
    if (!engine) return;
    if (!lean()) return void engine.warm();
    const check = () => {
      const { h0, h1 } = track.current;
      if (scrollY > (h0 + h1) / 2) engine.warm();
    };
    check();
    addEventListener("scroll", check, { passive: true });
    return () => removeEventListener("scroll", check);
  }, [engine]);

  const value = useMemo<WorldState>(
    () => ({ engine, bricks, live, failed, compact, frameRef, setRoaming, setPushed }),
    [engine, bricks, live, failed, compact],
  );

  return (
    <Ctx.Provider value={value}>
      {/* Paper under the sticky stage too: a compositor frame where the stage lags the scroll never shows the body. */}
      <div ref={wrap} className={`relative ${gl ? "bg-[#ecece2]" : ""}`}>
        {gl && (
          // Sticky through both tracks; -mb lets the hero start under it.
          <div ref={stick} aria-hidden="true" className="sticky top-0 -mb-[100svh] h-svh overflow-hidden bg-[#ecece2]">
            <MotionConfig reducedMotion="user">
              <motion.div
                className="absolute inset-0"
                initial={false}
                animate={{ x: pushed ? "16vw" : 0 }}
                transition={pushed ? { duration: 0.32, ease: EASE.expo } : { duration: 0.18, ease: EASE.inout }}
              >
                {/* Desktop applies the grade in the engine's finish pass; lite renders straight to the canvas, so CSS grades
                    it (bricks and tour alike, so the hand-off matches). */}
                <div ref={host} className={`absolute inset-0 ${compact ? "[filter:contrast(1.07)_saturate(1.06)]" : ""}`} />
                {/* The CSS grade is not in the copied pixels: graded the same as the live canvas. */}
                <canvas ref={endRef} className={`pointer-events-none invisible absolute inset-0 size-full ${compact ? "[filter:contrast(1.07)_saturate(1.06)]" : ""}`} />
                <canvas ref={topRef} className={`pointer-events-none invisible absolute inset-0 size-full ${compact ? "[filter:contrast(1.07)_saturate(1.06)]" : ""}`} />
                {lost && (
                  <picture className="pointer-events-none absolute inset-0 [filter:contrast(1.07)_saturate(1.06)]">
                    <source media={COMPACT} srcSet={clayMobile.srcSet} sizes="100vw" />
                    <img {...clayDesk} alt="" className="object-cover" />
                  </picture>
                )}
                {reduced && <div ref={veil} className="pointer-events-none absolute inset-0 bg-paper opacity-0" />}
              </motion.div>
            </MotionConfig>
          </div>
        )}
        {children}
      </div>
    </Ctx.Provider>
  );
}
