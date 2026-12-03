"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  animate,
  cubicBezier,
  motion,
  transform,
  useAnimationFrame,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useScroll,
  useTransform,
} from "motion/react";
import { BEATS, BUILD, HERO_P, HUD, POLYGONS, POLYGON_TIP, SEQ_STARTS, STILL_FRAMES } from "@/content/hero";
import { SKIP } from "@/content/site";
import { EASE, RATE, damp } from "@/lib/ease";
import { HERO_FRAMES, blendPair, buildAt, coverDpr, drawCover, firstPassSize, frameAt, frameSrc, fromMaster, preloadOrder, ramp, stepAt } from "@/lib/sequence";
import { useLanding } from "./context";
import { Beats } from "./beats";
import { Bricks } from "./bricks";
import { Hud } from "./hud";

const WORLD = BEATS.length - 1; // B3: photoreal frames, paper text, dark tone
const MASTER = HERO_FRAMES.d.count;
/** Beat switch points, then the outro edge where copy and HUD leave (spec §2.2 choreography). */
const edges = (starts: readonly number[]) => [...starts.slice(1), HERO_P.hudOut[0]];
const marks = (starts: readonly number[]) => BEATS.map((b, i) => ({ at: starts[i], label: b.mark }));
const BUILD_STARTS = BEATS.map((b) => b.range[0]);
const PATH = {
  build: { edges: edges(BUILD_STARTS), marks: marks(BUILD_STARTS) },
  seq: { edges: edges(SEQ_STARTS), marks: marks(SEQ_STARTS) },
};
const pad = (n: number) => String(Math.round(n)).padStart(3, "0");
// Dive ease-in: a softer curve than --ease-in (the loader curtain), which would spend the whole zoom in the last ~40 px.
const dive = transform([...HERO_P.dive], [0, 1], { ease: cubicBezier(0.45, 0, 0.8, 0.4) });

const media = (query: string) => ({
  subscribe: (cb: () => void) => {
    const mq = matchMedia(query);
    mq.addEventListener("change", cb);
    return () => mq.removeEventListener("change", cb);
  },
  get: () => matchMedia(query).matches,
});
// Portrait screens get the 864×1080 centre-crop set (sharper and lighter there); null until hydrated.
const PORTRAIT = media("(max-aspect-ratio: 1/1)");
const FINE = media("(pointer: fine) and (min-width: 900px)");
const unknown = () => null;

/** first: lowest frame index this path ever shows. painted: the canvas holds a frame (cleared by a resize). */
type Player = { n: number; first: number; stills: number[]; painted: boolean; draw: (x: number) => void };

/** §2.2 Hero, "Plan to world": brick build (intro, then scroll) dissolving into photoreal frames 88-113, or without WebGL the image sequence. */
export function Hero() {
  const { ready, reduced, reportLoad, hasWebGL, introDone, setIntroDone } = useLanding();
  const [glFailed, setGlFailed] = useState(false);
  const webgl = hasWebGL === true && !glFailed; // the shared probe asks for WebGL2, all three r186 renders
  const path = webgl ? PATH.build : PATH.seq;
  const track = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<Player | null>(null);
  const smooth = useRef({ p: 0, x: -1 });
  const portrait = useSyncExternalStore(PORTRAIT.subscribe, PORTRAIT.get, unknown);
  const fine = useSyncExternalStore(FINE.subscribe, FINE.get, unknown);
  const inView = useInView(track);

  const { scrollYProgress: p } = useScroll({ target: track, offset: ["start start", "end end"] });
  const shown = useMotionValue(0); // smoothed p: frames, ruler, counter
  const intro = useMotionValue(0); // autoplayed share of the build, 0..BUILD.intro.to
  const land = useMotionValue(0); // after the intro: the progress the bricks it released fall on to, so none hang mid-air
  // Raw (unsmoothed) scroll: the engine eases on its own.
  const engineP = useTransform([p, intro], ([v, i]: number[]) => buildAt(v, i, BUILD.end));
  const laid = useRef<((p: number) => number) | null>(null);
  const [bricks, setBricks] = useState(0); // brick total, once the engine is up
  // Thousands commas (412 / 3,423) without Intl on the frame path; tabular-nums holds the width, no zero padding.
  // `land` is an input only so the count updates while the released bricks land.
  const brickCount = useTransform([engineP, land], ([v]: number[]) => String(laid.current?.(v) ?? 0).replace(/\B(?=(\d{3})+$)/g, ","));
  const lastFrame = useMotionValue(pad(MASTER));
  const photoFrame = useTransform(shown, (v) => pad(BUILD.photoFrom + (MASTER - BUILD.photoFrom) * ramp(v, BUILD.end, HERO_P.scrubEnd)));
  const seqFrame = useTransform(shown, (v) => pad(frameAt(v, MASTER, HERO_P.scrubStart, HERO_P.scrubEnd) + 1));
  // Motion runs range-mapped scroll opacity on a native ViewTimeline, whose WAAPI keyframes do not clamp outside
  // the given range (they drift back to the inline value) and apply `ease` across the whole 0..1 timeline.
  // So these ranges span 0..1 explicitly, and the eased dive is a plain function (JS-driven, like the scale).
  const seqScrim = useTransform(p, [0, ...HERO_P.scrimIn, 1], [0, 0, 1, 1]);
  // Vellum veil behind the ink copy on the frames (B2's colour), the image-sequence path's own.
  const seqVeil = useTransform(p, [0, 0.42, 0.5, 0.7, 0.725, 1], [0, 0, 1, 1, 0, 0]);
  const diveScale = useTransform(p, (v) => 1 + 0.6 * dive(v));
  const diveFade = useTransform(p, (v) => 1 - dive(v));
  // The section box ignores the pointer (its last viewport lies over Explore's pinned stage); the stage takes it back
  // until the dive, then lets clicks through to Explore while it fades.
  const hits = useTransform(p, (v) => (v >= HERO_P.dive[0] ? "none" : "auto"));

  const [step, setStep] = useState(0);
  const [live, setLive] = useState(false); // polygons armed while frame 113 holds
  const [built, setBuilt] = useState(false); // the brick engine has shown a frame (sticky across remounts)
  const [covered, setCovered] = useState(false); // photoreal fully over the bricks: their loop can stop
  useMotionValueEvent(p, "change", (v) => {
    setStep((prev) => stepAt(v, path.edges, prev, HERO_P.hysteresis));
    setLive(v >= HERO_P.scrubEnd && v < HERO_P.hudOut[0]);
    if (v > 0.002) setIntroDone(true);
  });

  // Build path: the bricks (posed still for frame 88) dissolve to the photo in time, together with the copy switch, the
  // veil-out and the scrim-in. No scroll position can then hold a double exposure or put either copy on the other's backdrop.
  const swap = useMotionValue(0);
  const buildVeil = useTransform(swap, (v) => 1 - v);
  const lastStep = useRef(step);
  useEffect(() => {
    const to = step >= WORLD ? 1 : 0;
    // A jump across several beats (nav #top from Explore) cuts; only a scroll across the B2/B3 edge dissolves.
    const jumped = Math.abs(step - lastStep.current) > 1;
    lastStep.current = step;
    if (jumped) return void swap.jump(to);
    const a = animate(swap, to, { duration: 0.5, ease: "easeInOut" });
    return () => a.stop();
  }, [step, swap]);

  const onBricks = useCallback(
    (info: { total: number; laid: (p: number) => number }) => {
      laid.current = info.laid;
      setBricks(info.total);
      setBuilt(true);
      reportLoad(1);
    },
    [reportLoad],
  );
  const onBricksError = useCallback(() => setGlFailed(true), []);

  // The engine's onReady needs its stage on screen, so a hero below the fold (deep link, restored scroll) cannot report it.
  useEffect(() => {
    if (!webgl || ready || inView) return;
    const t = setTimeout(() => reportLoad(1), 300);
    return () => clearTimeout(t);
  }, [webgl, ready, inView, reportLoad]);

  // The opening plays on its own once the curtain is up and bricks are on screen; buildAt keeps mid-intro scroll continuous.
  // Linear: bricks fall at a pure function of p, so any ease-out would slow them mid-air.
  useEffect(() => {
    if (!ready || !built || reduced) return;
    const to = BUILD.intro.to;
    const rate = to / BUILD.intro.secs;
    const a = animate(intro, to, {
      duration: BUILD.intro.secs,
      ease: "linear",
      onComplete: () => {
        setIntroDone(true);
        // Courses overlap, so bricks are always mid-fall when the intro stops: those keep falling at the intro's pace and
        // land (from just under the engine's eased p, so none jumps; to past the longest fall), and no new brick starts.
        if (land.get() < to) void animate(land, [to - 0.01, to + 0.03], { duration: 0.04 / rate, ease: "linear" });
      },
    });
    return () => a.stop();
  }, [ready, built, reduced, intro, land, setIntroDone]);

  // Nothing to wait for: Explore may take the GPU at once (no intro to play, or the hero is off screen: deep link).
  useEffect(() => {
    if (ready && (reduced || !webgl || !inView)) setIntroDone(true);
  }, [ready, reduced, webgl, inView, setIntroDone]);

  // Frame loading and drawing. Re-runs when the set (orientation), the path or reduced motion changes.
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    // WebGL path: photoreal frames wait until the bricks are up, so they never compete with the engine's load.
    if (!el || !ctx || portrait === null || hasWebGL === null || (webgl && !built)) return;

    const set = portrait ? HERO_FRAMES.m : HERO_FRAMES.d;
    const n = set.count;
    const first = webgl ? fromMaster(BUILD.photoFrom, n) : 0;
    const stills = STILL_FRAMES.map((f) => fromMaster(f, n));
    const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    const lean = Boolean(net?.saveData) || /2g/.test(net?.effectiveType ?? "");
    let queue: number[];
    let gate = 0; // leading queue entries the loader counts (image-sequence path only)
    if (webgl) {
      // Nearest-first from the dissolve frame, low priority; reduced motion and Save-Data / 2g blend the two ends.
      const ends = [first, n - 1];
      queue = reduced || lean ? ends : Array.from({ length: n - first }, (_, i) => first + i);
    } else {
      // Reduced motion needs only the four stills; Save-Data / 2g stops after the keyframe pass and blends those.
      const order = reduced ? stills : preloadOrder(n);
      gate = reduced ? stills.length : firstPassSize(n);
      queue = lean ? order.slice(0, gate) : order;
    }

    const imgs: HTMLImageElement[] = [];
    const ok = new Uint8Array(n);
    let next = 0;
    let inflight = 0;
    let gated = 0;
    let dirty = true;
    let lastX = -1;
    let decodedAt = -99;

    const pump = () => {
      while (inflight < (webgl ? 3 : 6) && next < queue.length) {
        const rank = next++;
        const i = queue[rank];
        const img = new Image();
        img.decoding = "async";
        img.fetchPriority = rank < gate ? "high" : "low";
        const settle = (loaded: boolean) => {
          inflight--;
          if (loaded) {
            ok[i] = 1;
            dirty = true;
          }
          // A failed keyframe still counts, so the loader can never stall on one bad request.
          if (rank < gate) reportLoad(++gated / gate);
          pump();
        };
        img.onload = () => settle(true);
        img.onerror = () => settle(false);
        img.src = frameSrc(set.dir, i);
        imgs[i] = img;
        inflight++;
      }
    };

    const pl: Player = {
      n,
      first,
      stills,
      painted: false,
      draw(x) {
        if (!dirty && Math.abs(x - lastX) < 0.002) return;
        const pair = blendPair(x, n, (i) => ok[i] === 1);
        if (!pair) return;
        drawCover(ctx, imgs[pair.a], el.width, el.height);
        if (pair.t > 0.004) drawCover(ctx, imgs[pair.b], el.width, el.height, pair.t);
        dirty = false;
        lastX = x;
        pl.painted = true;
        // Keep only a ±8 window decoded ahead of the scrub, so drawImage never decodes on the scroll path
        // and the browser is free to evict the rest (113 decoded frames would be ~650 MB).
        const c = Math.round(x);
        if (Math.abs(c - decodedAt) >= 4) {
          decodedAt = c;
          for (let i = Math.max(0, c - 8); i <= Math.min(n - 1, c + 8); i++) if (ok[i]) imgs[i].decode().catch(() => {});
        }
      },
    };
    const resize = () => {
      // Backing store no denser than the visible frame pixels: extra DPR only multiplies fill cost per scroll frame.
      const dpr = coverDpr(set.w, set.h, el.clientWidth || 1, el.clientHeight || 1, devicePixelRatio || 1);
      el.width = Math.max(1, Math.round(el.clientWidth * dpr));
      el.height = Math.max(1, Math.round(el.clientHeight * dpr));
      dirty = true;
      pl.painted = false;
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();
    pump();

    smooth.current.x = -1;
    player.current = pl;

    return () => {
      ro.disconnect();
      player.current = null;
      next = queue.length;
      for (const img of imgs) {
        if (!img) continue;
        img.onload = img.onerror = null;
        img.src = "";
      }
    };
  }, [portrait, reduced, reportLoad, hasWebGL, webgl, built]);

  useAnimationFrame((_, delta) => {
    if (!inView) return;
    const s = smooth.current;
    const dt = Math.min(delta / 1000, 0.05);
    const raw = p.get();
    s.p = Math.abs(raw - s.p) < 1e-4 ? raw : s.p + (raw - s.p) * damp(RATE.sequence, dt);
    shown.set(s.p);
    const pl = player.current;
    if (!pl) return;
    let target: number;
    if (webgl) {
      const o = swap.get();
      const cover = o >= 1 && pl.painted;
      if (cover !== covered) setCovered(cover);
      if (o <= 0) return;
      // Reduced: frame 113 only once the photo fully covers bricks posed for frame 88.
      target = reduced ? (step >= WORLD && o >= 1 ? pl.n - 1 : pl.first) : pl.first + frameAt(s.p, pl.n - pl.first, BUILD.end, HERO_P.scrubEnd);
    } else {
      // Reduced motion: no scrub; time-based crossfade between the four stills (only those are loaded).
      target = reduced ? pl.stills[Math.min(step, pl.stills.length - 1)] : frameAt(s.p, pl.n, HERO_P.scrubStart, HERO_P.scrubEnd);
    }
    if (s.x < 0 || !reduced) s.x = target;
    else s.x = Math.abs(target - s.x) < 0.01 ? target : s.x + (target - s.x) * damp(8, dt);
    pl.draw(s.x);
  });

  const world = step === WORLD;
  const outro = step > WORLD;
  const counter = !webgl
    ? { label: HUD.frame, value: seqFrame, total: MASTER }
    : step >= WORLD
      ? { label: HUD.frame, value: reduced ? lastFrame : photoFrame, total: MASTER }
      : bricks && !reduced
        ? { label: HUD.bricks, value: brickCount, total: bricks }
        : undefined;

  // With WebGL, Explore slides under the hero's last viewport plus the dive (explore.tsx), so the dive fades straight onto
  // its pinned clay hold; z-35 keeps the hero over Explore's z-20/30 layers and under the nav (z-40). The image-sequence
  // path (no WebGL, no overlap) fades onto the section background, the lit clay hold's tone.
  return (
    <section
      ref={track}
      id="top"
      data-tone={world ? "dark" : "light"}
      aria-label="Plan to world"
      className={`pointer-events-none relative z-35 h-[320vh] text-ink desk:h-[420vh] ${hasWebGL === false ? "bg-[#f1f1ee]" : ""}`}
    >
      <a
        href={HUD.skip}
        className="absolute left-[var(--inset)] top-24 z-30 -translate-y-[200%] rounded-full bg-ink px-4 py-2 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-paper opacity-0 focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ink"
      >
        {SKIP}
      </a>
      <motion.div className="sticky top-0 h-svh overflow-hidden" style={{ pointerEvents: hits }}>
        {/* Reduced motion: the dive is a plain fade (no zoom), so Explore's clay hold still shows through. */}
        <motion.div
          className="absolute inset-0 bg-sand"
          style={reduced ? { opacity: diveFade } : { scale: diveScale, opacity: diveFade, transformOrigin: "50% 56%" }}
        >
          {/* Off-stage once covered, so the engine's own visibility observer stops its loop. Stays mounted off screen:
              a remount rebuilds the whole engine (blank sheet on a #top jump, ~110 ms frame on the way back up). */}
          {webgl && (
            <div aria-hidden="true" className={`absolute inset-0 ${covered ? "invisible -translate-x-[110%]" : ""}`}>
              {/* Reduced motion: one settled state per beat, switching on the beat edges (the wrapper snaps each to its end). */}
              <Bricks
                progress={reduced ? [0, 0.5, 1][Math.min(step, 2)] : engineP}
                land={{ cut: BUILD.intro.to, at: land }}
                hold={!introDone}
                onReady={onBricks}
                onError={onBricksError}
                className="size-full"
              />
            </div>
          )}
          <motion.canvas ref={canvas} aria-hidden="true" className="absolute inset-0 size-full" style={{ opacity: webgl ? swap : 1 }} />
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 bg-[linear-gradient(to_top,rgba(240,237,227,.78)_0%,rgba(240,237,227,.5)_28%,transparent_58%)] desk:bg-[radial-gradient(90%_75%_at_0%_100%,rgba(240,237,227,.62)_0%,rgba(240,237,227,.3)_40%,transparent_70%)]"
            style={{ opacity: webgl ? buildVeil : seqVeil }}
          />
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 bg-[linear-gradient(to_top,rgba(11,16,13,.62)_0%,rgba(11,16,13,.34)_38%,transparent_66%)] [@media(max-height:520px)]:bg-[linear-gradient(to_right,rgba(11,16,13,.75)_0%,rgba(11,16,13,.55)_45%,transparent_80%)] desk:bg-[radial-gradient(110%_100%_at_0%_100%,rgba(11,16,13,.68)_0%,rgba(11,16,13,.6)_42%,rgba(11,16,13,.32)_72%,transparent_96%)]"
            style={{ opacity: webgl ? swap : seqScrim }}
          />
        </motion.div>

        {fine && live && portrait !== null && <Polygons portrait={portrait} />}

        <Hud
          progress={shown}
          counter={counter}
          tone={world ? "dark" : "light"}
          visible={ready && !outro}
          marks={path.marks}
          active={Math.min(step, WORLD)}
        />
        <h1 className="sr-only">
          {BEATS[0].lead} {BEATS[0].accent}
        </h1>
        <Beats beats={BEATS} active={step} show={ready} reduced={reduced} />
      </motion.div>
    </section>
  );
}

/** V3 end-state polygons over frame 113: hover outline + glass tooltip, click into Explore. Desktop fine pointer only. */
function Polygons({ portrait }: { portrait: boolean }) {
  const [tip, setTip] = useState<string | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const follow = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    x.set(e.clientX - r.left);
    y.set(e.clientY - r.top);
  };

  return (
    <div
      className="absolute inset-0 z-[5]"
      // Over as well as move: frame 113 can arrive under a still cursor (wheel scroll), which fires no move.
      onPointerOver={follow}
      onPointerMove={follow}
    >
      {/* Same cover maths as the canvas; the mobile set is the 864 px centre crop of the 1920 master. */}
      <svg viewBox={portrait ? "528 0 864 1080" : "0 0 1920 1080"} preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full">
        <motion.g
          aria-hidden="true"
          className="pointer-events-none fill-none stroke-paper [stroke-width:1.5px]"
          initial={{ opacity: 0.75 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 1.4, delay: 0.25, ease: EASE.quart }}
        >
          {POLYGONS.map((poly) => (
            <path key={poly.id} d={poly.d} style={{ vectorEffect: "non-scaling-stroke" }} />
          ))}
        </motion.g>
        {POLYGONS.map((poly) => (
          <a
            key={poly.id}
            href={POLYGON_TIP.href}
            aria-label={`${poly.label}: ${POLYGON_TIP.meta}`}
            className="group outline-none"
            onPointerEnter={() => setTip(poly.label)}
            onPointerLeave={() => setTip(null)}
          >
            <path
              d={poly.d}
              style={{ vectorEffect: "non-scaling-stroke" }}
              className="cursor-pointer fill-paper/0 stroke-paper/0 [stroke-width:1.5px] transition-[fill,stroke] duration-100 group-hover:fill-paper/20 group-hover:stroke-paper/90 group-focus-visible:fill-paper/20 group-focus-visible:stroke-paper"
            />
          </a>
        ))}
      </svg>
      {tip && (
        <motion.div
          aria-hidden="true"
          className="glass-d pointer-events-none absolute left-0 top-0 ml-4 mt-5 rounded-[10px] border border-line-d px-3.5 py-2.5 text-paper shadow-[0_12px_32px_-12px_rgba(11,16,13,.6)]"
          style={{ x, y }}
        >
          <p className="font-body text-[14px] font-semibold leading-tight">{tip}</p>
          <p className="mt-1 flex items-center gap-1.5 font-display text-[11px] font-medium tracking-[0.02em] text-paper/70">
            <span className="size-1.5 rounded-full bg-signal" />
            {POLYGON_TIP.meta} →
          </p>
        </motion.div>
      )}
    </div>
  );
}
