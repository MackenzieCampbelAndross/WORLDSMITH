"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  animate,
  motion,
  useAnimationFrame,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useScroll,
  useTransform,
} from "motion/react";
import { BEATS, BUILD, HERO_P, HUD, POLYGONS, POLYGON_TIP, SEQ_STARTS, STILL_FRAMES, type Beat } from "@/content/hero";
import { SKIP } from "@/content/site";
import { EASE, RATE, damp } from "@/lib/ease";
import { HERO_FRAMES, blendPair, buildAt, coverDpr, drawCover, firstPassSize, frameAt, frameSrc, fromMaster, preloadOrder, stepAt } from "@/lib/sequence";
import { useLanding } from "./context";
import { Beats } from "./beats";
import { Hud } from "./hud";
import { useWorld } from "./world";

const WORLD = BEATS.length - 1; // B3: the finished house (photoreal frames, paper text, dark tone without WebGL)
const MASTER = HERO_FRAMES.d.count;
/** Beat switch points, then the outro edge where copy and HUD leave. */
const edges = (starts: readonly number[]) => [...starts.slice(1), HERO_P.hudOut[0]];
const marks = (starts: readonly number[]) => BEATS.map((b, i) => ({ at: starts[i], label: b.mark }));
const BUILD_STARTS = BEATS.map((b) => b.range[0]);
const PATH = {
  build: { edges: edges(BUILD_STARTS), marks: marks(BUILD_STARTS) },
  seq: { edges: edges(SEQ_STARTS), marks: marks(SEQ_STARTS) },
};
const pad = (n: number) => String(Math.round(n)).padStart(3, "0");
// Over the build every beat is ink on the clay and paper backdrop, with the copy that describes the bricks.
const INK_BEATS: readonly Beat[] = BEATS.map((b) => ({ ...b, ...b.build, tone: "ink" }));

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

/** painted: the canvas holds a frame (cleared by a resize). */
type Player = { n: number; stills: number[]; painted: boolean; draw: (x: number) => void };

/**
 * Hero, "Plan to world": the DOM layer over the shared engine's brick build (intro, then scroll), which ends on
 * the tour's opening pose (world.tsx); without WebGL the image sequence.
 */
export function Hero() {
  const { ready, reduced, reportLoad, hasWebGL } = useLanding();
  const { engine, bricks: built, failed } = useWorld();
  const webgl = hasWebGL === true && !failed; // the shared probe asks for WebGL2, all three r186 renders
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
  const engineP = useTransform([p, intro], ([v, i]: number[]) => buildAt(v, i, BUILD.end));
  // Thousands commas (412 / 3,423) without Intl on the frame path; tabular-nums holds the width, no zero padding.
  // `land` is an input only so the count updates while the released bricks land.
  const brickCount = useTransform([engineP, land], ([v]: number[]) => String(built?.laid(v) ?? 0).replace(/\B(?=(\d{3})+$)/g, ","));
  const seqFrame = useTransform(shown, (v) => pad(frameAt(v, MASTER, HERO_P.scrubStart, HERO_P.scrubEnd) + 1));
  // Motion runs range-mapped scroll opacity on a native ViewTimeline, whose WAAPI keyframes do not clamp outside
  // the given range (they drift back to the inline value) and apply `ease` across the whole 0..1 timeline.
  // So these ranges span 0..1 explicitly.
  const seqScrim = useTransform(p, [0, ...HERO_P.scrimIn, 1], [0, 0, 1, 1]);
  // Vellum scrim behind the ink copy over the frames (hatching, travertine, pool), out as B3's dark scrim comes in.
  const seqVeil = useTransform(p, [0, HERO_P.scrimIn[0], HERO_P.scrimIn[0] + 0.02, 1], [1, 1, 0, 0]);
  // Build path: a vellum veil under the copy for the whole build, out with the HUD.
  const buildVeil = useTransform(p, [0, HERO_P.hudOut[0], HERO_P.hudOut[1], 1], [1, 1, 0, 0]);
  // The section box ignores the pointer (its last viewport lies over Explore's pinned stage); the stage takes it back
  // until the copy leaves.
  const hits = useTransform(p, (v) => (v >= HERO_P.hudOut[0] ? "none" : "auto"));

  const [step, setStep] = useState(0);
  const [live, setLive] = useState(false); // polygons armed while frame 113 holds (image-sequence path)
  useMotionValueEvent(p, "change", (v) => {
    setStep((prev) => stepAt(v, path.edges, prev, HERO_P.hysteresis));
    setLive(v >= HERO_P.scrubEnd && v < HERO_P.hudOut[0]);
  });

  // The engine takes the autoplayed share and the landing of the bricks it released.
  useEffect(() => {
    if (!engine) return;
    const send = () => engine.setIntro(intro.get());
    const sendLand = () => engine.land(BUILD.intro.to, land.get());
    send();
    sendLand();
    const a = intro.on("change", send);
    const b = land.on("change", sendLand);
    return () => {
      a();
      b();
    };
  }, [engine, intro, land]);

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
        // Courses overlap, so bricks are always mid-fall when the intro stops: those keep falling at the intro's pace and
        // land (from just under the engine's eased p, so none jumps; to past the longest fall), and no new brick starts.
        if (land.get() < to) void animate(land, [to - 0.01, to + 0.03], { duration: 0.04 / rate, ease: "linear" });
      },
    });
    return () => a.stop();
  }, [ready, built, reduced, intro, land]);

  // Frame loading and drawing (image-sequence path). Re-runs when the set (orientation) or reduced motion changes.
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || portrait === null || hasWebGL === null || webgl) return;

    const set = portrait ? HERO_FRAMES.m : HERO_FRAMES.d;
    const n = set.count;
    const stills = STILL_FRAMES.map((f) => fromMaster(f, n));
    const net = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    const lean = Boolean(net?.saveData) || /2g/.test(net?.effectiveType ?? "");
    // Reduced motion needs only the four stills; Save-Data / 2g stops after the keyframe pass and blends those.
    const order = reduced ? stills : preloadOrder(n);
    const gate = reduced ? stills.length : firstPassSize(n); // leading queue entries the loader counts
    const queue = lean ? order.slice(0, gate) : order;

    const imgs: HTMLImageElement[] = [];
    const ok = new Uint8Array(n);
    let next = 0;
    let inflight = 0;
    let gated = 0;
    let dirty = true;
    let lastX = -1;
    let decodedAt = -99;

    const pump = () => {
      while (inflight < 6 && next < queue.length) {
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
  }, [portrait, reduced, reportLoad, hasWebGL, webgl]);

  useAnimationFrame((_, delta) => {
    if (!inView) return;
    const s = smooth.current;
    const dt = Math.min(delta / 1000, 0.05);
    const raw = p.get();
    s.p = Math.abs(raw - s.p) < 1e-4 ? raw : s.p + (raw - s.p) * damp(RATE.sequence, dt);
    shown.set(s.p);
    const pl = player.current;
    if (!pl) return;
    // Reduced motion: no scrub; time-based crossfade between the four stills (only those are loaded).
    const target = reduced ? pl.stills[Math.min(step, pl.stills.length - 1)] : frameAt(s.p, pl.n, HERO_P.scrubStart, HERO_P.scrubEnd);
    if (s.x < 0 || !reduced) s.x = target;
    else s.x = Math.abs(target - s.x) < 0.01 ? target : s.x + (target - s.x) * damp(8, dt);
    pl.draw(s.x);
  });

  // Dark tone only over the image sequence's photoreal last beat; the build ends on clay and paper.
  const dark = !webgl && step === WORLD;
  const outro = step > WORLD;
  const counter = !webgl
    ? { label: HUD.frame, value: seqFrame, total: MASTER }
    : built && !reduced
      ? { label: HUD.bricks, value: brickCount, total: built.total }
      : undefined;

  // With WebGL the section is a transparent DOM layer over the shared sticky canvas (world.tsx): the build takes
  // ~126vh of scroll on desktop (99vh on phones) after the intro, and Explore's track follows directly.
  return (
    <section
      ref={track}
      id="top"
      data-tone={dark ? "dark" : "light"}
      aria-label="Plan to world"
      // Sized for the build until WebGL is known to be missing (SSR too), so a #explore jump lands where it will stay.
      className={`pointer-events-none relative text-ink ${hasWebGL !== false && !failed ? "h-[210vh] desk:h-[240vh]" : "h-[320vh] desk:h-[420vh]"} ${hasWebGL === false ? "bg-[#f1f1ee]" : ""}`}
    >
      <a
        href={HUD.skip}
        className="absolute left-[var(--inset)] top-24 z-30 -translate-y-[200%] inline-flex min-h-11 items-center rounded-full bg-ink px-4 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-paper opacity-0 focus-visible:translate-y-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-ink"
      >
        {SKIP}
      </a>
      <motion.div className="sticky top-0 h-svh overflow-hidden" style={{ pointerEvents: hits }}>
        {!webgl && (
          <div className="absolute inset-0 bg-sand">
            <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 size-full" />
            <motion.div
              aria-hidden="true"
              className="absolute inset-0 bg-[linear-gradient(to_top,rgba(11,16,13,.62)_0%,rgba(11,16,13,.34)_38%,transparent_66%)] [@media(max-height:520px)]:bg-[linear-gradient(to_right,rgba(11,16,13,.75)_0%,rgba(11,16,13,.55)_45%,transparent_80%)] desk:bg-[radial-gradient(130%_110%_at_0%_100%,rgba(11,16,13,.72)_0%,rgba(11,16,13,.64)_45%,rgba(11,16,13,.4)_72%,transparent_96%)]"
              style={{ opacity: seqScrim }}
            />
          </div>
        )}
        {/* Vellum behind the ink copy: over the bricks and the clay house the whole way; over the busier frames a denser
            one sized to the beat stack (AA against their darkest hatching). */}
        <motion.div
          aria-hidden="true"
          className={`absolute inset-0 ${
            webgl
              ? "bg-[linear-gradient(to_top,rgba(240,237,227,.78)_0%,rgba(240,237,227,.5)_28%,transparent_58%)] desk:bg-[radial-gradient(90%_75%_at_0%_100%,rgba(240,237,227,.62)_0%,rgba(240,237,227,.3)_40%,transparent_70%)]"
              : "bg-[linear-gradient(to_top,rgba(240,237,227,.92)_0%,rgba(240,237,227,.85)_35%,rgba(240,237,227,.5)_55%,transparent_75%)] desk:bg-[radial-gradient(85%_95%_at_0%_100%,rgba(240,237,227,.92)_0%,rgba(240,237,227,.88)_50%,rgba(240,237,227,.6)_72%,transparent_95%)]"
          }`}
          style={{ opacity: webgl ? buildVeil : seqVeil }}
        />

        {!webgl && fine && live && portrait !== null && <Polygons portrait={portrait} />}

        <Hud
          progress={shown}
          counter={counter}
          tone={dark ? "dark" : "light"}
          visible={ready && !outro}
          marks={path.marks}
          active={Math.min(step, WORLD)}
        />
        <h1 className="sr-only">
          {BEATS[0].lead} {BEATS[0].accent}
        </h1>
        <Beats beats={webgl ? INK_BEATS : BEATS} active={step} show={ready} reduced={reduced} />
      </motion.div>
    </section>
  );
}

/** End-state polygons over frame 113: hover outline + glass tooltip, click into Explore. Desktop fine pointer only. */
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
