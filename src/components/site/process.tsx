"use client";

import { animate, createTimeline, type JSAnimation, type Timeline } from "animejs";
import { motion } from "motion/react";
import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Pill } from "@/components/ui/pill";
import { PROCESS, STEPS } from "@/content/process";
import { EASE } from "@/lib/ease";
import { inLull } from "@/lib/lull";
import type { BuildEngine } from "@/three/build";
import { useLanding } from "./context";

/** a: plan only · build: timeline playing · b: built · strip: reversing to a. */
type Phase = "a" | "build" | "b" | "strip";

const SCRIM =
  "linear-gradient(to top, rgba(11,16,13,.6) 0%, rgba(11,16,13,.6) 22%, rgba(11,16,13,0) 62%), linear-gradient(to right, rgba(11,16,13,.6), rgba(11,16,13,0) 48%)";

/** Mobile quality for the engine (and the villa it prewarms). */
const isLite = () => matchMedia("(max-width: 899px), (pointer: coarse)").matches;

/** Ring around a pill grows ~14 px on every side and fades (anime owns the ring's transform and opacity). */
const pulse = (el: HTMLElement, duration: number, loop = 0): JSAnimation =>
  animate(el, {
    scaleX: [1, 1 + 28 / el.offsetWidth],
    scaleY: [1, 1 + 28 / el.offsetHeight],
    opacity: [0.9, 0],
    duration,
    loop,
    ease: "outQuad",
  });

/** Process: one 100svh screen on ink, not pinned. Click "Build it" to assemble the villa live. */
export function Process() {
  const { reduced, hasWebGL, exploreGL } = useLanding();
  const [phase, setPhase] = useState<Phase>("a");
  const [lit, setLit] = useState(1);
  const [noGL, setNoGL] = useState(false);
  const fallback = hasWebGL === false || noGL;

  const sectionRef = useRef<HTMLElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const posterRef = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLSpanElement>(null);
  const pctRef = useRef<HTMLSpanElement>(null);
  const buildRing = useRef<HTMLSpanElement>(null);
  const demoRing = useRef<HTMLSpanElement>(null);
  const engine = useRef<BuildEngine | null>(null);
  const tl = useRef<Timeline | null>(null);
  const st = useRef({ p: 0, cam: 0 }); // anime tweens these; everything else reads them
  const hadFocus = useRef(false);
  const pulsed = useRef(false);

  // One writer per frame: rig, step track, counter and lit steps all follow st.
  const sync = () => {
    const { p, cam } = st.current;
    engine.current?.set(p, cam);
    if (fillRef.current) fillRef.current.style.transform = `scaleY(${p})`;
    if (pctRef.current) pctRef.current.textContent = String(Math.round(p * 100)).padStart(3, "0");
    setLit(STEPS.filter((s) => p >= s.from).length);
  };

  const play = (to: 0 | 1, onDone: () => void) => {
    tl.current?.cancel();
    // onRender fires after the child tweens write st (onUpdate runs before them). No WebGL: the same
    // timeline plays in 1.2 s under the stills crossfade (playbackRate, since stretch() never completes).
    const rate = fallback && to && !reduced ? 6500 / 1200 : 1;
    const t = createTimeline({ onRender: sync, onComplete: onDone, playbackRate: rate });
    if (reduced) {
      t.add(st.current, { p: to, cam: to, duration: 200, ease: () => 1 }, 0); // jump at once; hold for the copy fade
    } else if (to === 1) {
      t.add(st.current, { cam: 1, duration: 6500, ease: "inOutSine" }, 0)
        .add(st.current, { p: 0.56, duration: 3200, ease: "inOutQuad" }, 0) // slabs and walls rise
        .add(st.current, { p: 0.88, duration: 2400, ease: "outQuad" }, 3200) // glass, water, world, glow
        .add(st.current, { p: 1, duration: 900, ease: "outExpo" }, 5600);
    } else {
      t.add(st.current, { p: 0, cam: 0, duration: 1400, ease: "inOutQuad" }, 0);
    }
    tl.current = t;
  };

  const go = (to: 0 | 1) => {
    hadFocus.current = !!copyRef.current?.contains(document.activeElement);
    setPhase(to ? "build" : "strip");
    play(to, () => setPhase(to ? "b" : "a"));
  };

  // Poster: the plan sheet drawn in CSS where the 3D sheet will be, so the section never scrolls in as bare ink
  // while Explore still holds the page's one WebGL context. The engine hides it once it has faded in. The villa
  // is prewarmed (CPU only) at the same time.
  useEffect(() => {
    const box = posterRef.current;
    const section = sectionRef.current;
    if (!box || !section || !hasWebGL) return;
    let drop: (() => void) | undefined;
    let stopWarm: (() => void) | undefined;
    let gone = false;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting || drop) return;
        io.disconnect();
        import("@/three/build").then(({ createPoster, prewarm }) => {
          if (gone) return;
          drop = createPoster(box);
          stopWarm = prewarm(isLite());
        });
      },
      // Three viewports out: time for the villa to build in idle slices before Explore lets go of the context.
      { rootMargin: "300% 0px" },
    );
    io.observe(section);
    return () => {
      gone = true;
      io.disconnect();
      drop?.();
      stopWarm?.();
    };
  }, [hasWebGL]);

  // Engine: mounts within one viewport of the section, disposes beyond it, and never while Explore holds the context.
  useEffect(() => {
    const el = stageRef.current;
    const section = sectionRef.current;
    const poster = posterRef.current;
    if (!el || !section || !poster || !hasWebGL) return;
    const lite = isLite();
    let near = false;
    let gone = false;
    let parked: (() => void) | null = null; // a far engine waiting for a scroll lull to free its context
    const io = new IntersectionObserver(
      ([e]) => {
        near = e.isIntersecting;
        if (near && !engine.current) {
          // While Explore holds the context this only warms the chunk; the effect re-runs when it lets go.
          import("@/three/build").then(({ createBuild }) =>
            // Context creation and first links are long tasks: they wait for a scroll lull (the poster holds till then).
            inLull(() => {
              if (gone || !near || exploreGL || engine.current) return;
              parked?.();
              // Usually built in view (Explore only lets go once scrolled past): the canvas stays hidden over the
              // poster until the engine's first real frame, then fades in with a CSS transition (the layer already
              // exists, so the swap costs no main-thread task), then the poster stops being composited.
              el.style.transition = "none";
              el.style.opacity = "0";
              const onReady = () => {
                el.style.transition = `opacity ${reduced ? 0 : 600}ms ease-out`;
                el.style.opacity = "1";
                window.setTimeout(() => engine.current && (poster.style.visibility = "hidden"), reduced ? 0 : 650);
              };
              engine.current = createBuild(el, { lite, still: reduced, onReady });
              if (!engine.current) return setNoGL(true);
              engine.current.set(st.current.p, st.current.cam);
            }),
          );
        } else if (!near && engine.current) {
          // A viewport away its loop has stopped: free the context in the next scroll lull, not mid-scroll.
          const e = engine.current;
          engine.current = null;
          poster.style.visibility = "";
          parked = inLull(() => {
            parked = null;
            e.dispose();
          });
        }
      },
      { rootMargin: "100% 0px" },
    );
    io.observe(section);
    return () => {
      near = false;
      gone = true;
      io.disconnect();
      parked?.();
      engine.current?.dispose();
      engine.current = null;
      poster.style.visibility = "";
    };
  }, [hasWebGL, reduced, exploreGL]);

  // Idle nudge: ≥ 60 % visible for 2 s without a click pulses "Build it" twice. Once per mount; never autoplays.
  useEffect(() => {
    const section = sectionRef.current;
    const ring = buildRing.current;
    if (!section || !ring || reduced || phase !== "a" || pulsed.current) return;
    let timer = 0;
    let anim: JSAnimation | undefined;
    const io = new IntersectionObserver(
      ([e]) => {
        clearTimeout(timer);
        if (e.intersectionRatio < 0.6) return;
        timer = window.setTimeout(() => {
          pulsed.current = true;
          anim = pulse(ring, 1600, 1);
        }, 2000);
      },
      { threshold: [0, 0.6] },
    );
    io.observe(section);
    return () => {
      io.disconnect();
      clearTimeout(timer);
      anim?.revert();
    };
  }, [phase, reduced]);

  // Copy is back: one pulse on "Book a demo", and return keyboard focus that the hidden copy dropped.
  useEffect(() => {
    if (phase !== "a" && phase !== "b") return;
    if (hadFocus.current) {
      hadFocus.current = false;
      copyRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    }
    const ring = demoRing.current;
    if (phase !== "b" || reduced || !ring) return;
    const anim = pulse(ring, 1100);
    return () => {
      anim.revert();
    };
  }, [phase, reduced]);

  // Activity hide (or unmount): drop the built state so the section comes back as the plan.
  useLayoutEffect(() => {
    const s = st.current;
    const fill = fillRef.current;
    const pct = pctRef.current;
    return () => {
      tl.current?.cancel();
      tl.current = null;
      s.p = s.cam = 0;
      // The track and counter are written imperatively, so reset them with the state.
      if (fill) fill.style.transform = "scaleY(0)";
      if (pct) pct.textContent = "000";
      setPhase("a");
      setLit(1);
    };
  }, []);

  const shown = phase === "a" || phase === "b";
  const copy = phase === "b" || phase === "strip" ? PROCESS.b : PROCESS.a;
  const fade = { duration: reduced ? 0.2 : shown ? 0.22 : 0.26, ease: EASE.quart };

  return (
    <section
      ref={sectionRef}
      id="process"
      data-tone="dark"
      aria-labelledby="process-title"
      className="relative h-svh overflow-hidden bg-ink text-paper"
    >
      <div ref={posterRef} aria-hidden="true" className="absolute inset-0 overflow-hidden" />
      <div ref={stageRef} aria-hidden="true" className="absolute inset-0 will-change-[opacity]" />

      {fallback && (
        <div aria-hidden="true" className="absolute inset-0">
          <Image src="/stills/plan.jpg" alt="" fill sizes="100vw" className="object-cover" />
          <motion.div
            className="absolute inset-0"
            initial={false}
            animate={{ opacity: phase === "build" || phase === "b" ? 1 : 0 }}
            transition={{ duration: reduced ? 0.2 : 1.2, ease: EASE.inout }}
          >
            <Image src="/stills/world.jpg" alt="" fill sizes="100vw" className="object-cover" />
          </motion.div>
        </div>
      )}

      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: SCRIM }}
        initial={false}
        animate={{ opacity: shown ? 1 : 0 }}
        transition={fade}
      />

      <motion.div
        ref={copyRef}
        inert={!shown}
        initial={false}
        animate={{ opacity: shown ? 1 : 0 }}
        transition={fade}
        className="absolute bottom-[var(--stack-bottom)] left-[var(--inset)] right-[var(--inset)] desk:right-auto"
      >
        <Eyebrow>{copy.eyebrow}</Eyebrow>
        <h2
          id="process-title"
          className="mt-5 font-anton text-[clamp(44px,min(11vw,9svh),64px)] uppercase leading-[0.9] desk:text-[clamp(56px,6.2vw,112px)]"
        >
          {copy.headline.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </h2>
        <p className="mt-5 max-w-[40ch] font-body text-[15px] font-light leading-[1.55] text-paper/80 desk:text-base [@media(max-height:480px)]:hidden">
          {copy.body}
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-3">
          {copy === PROCESS.a ? (
            <span className="relative inline-flex">
              <span ref={buildRing} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full border border-signal opacity-0" />
              <Pill icon="play" onClick={() => go(1)}>
                {PROCESS.a.build}
              </Pill>
            </span>
          ) : (
            <>
              <span className="relative inline-flex">
                <span ref={demoRing} aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-full border border-signal opacity-0" />
                <Pill href={PROCESS.b.primary.href} icon="diag">
                  {PROCESS.b.primary.label}
                </Pill>
              </span>
              <Pill variant="ghost" icon="none" onClick={() => go(0)}>
                {PROCESS.b.reset}
              </Pill>
            </>
          )}
        </div>
      </motion.div>

      <div className="glass-d absolute bottom-[var(--stack-bottom)] right-[var(--gutter)] hidden rounded-[14px] p-5 font-display text-[11px] font-semibold uppercase tracking-[0.16em] tabular-nums desk:block">
        <p className="mb-5 flex justify-between gap-8 text-paper/55">
          <span>{PROCESS.sequence}</span>
          <span aria-hidden="true">
            <span ref={pctRef}>000</span>%
          </span>
        </p>
        <div className="relative pl-5">
          <span aria-hidden="true" className="absolute bottom-1 left-0 top-1 w-px bg-line-d">
            <span ref={fillRef} className="absolute inset-0 origin-top bg-signal" style={{ transform: "scaleY(0)" }} />
          </span>
          <ol aria-label={PROCESS.sequence} className="grid gap-3.5">
            {STEPS.map((s, i) => (
              <li
                key={s.index}
                aria-current={i === lit - 1 ? "step" : undefined}
                className={`flex gap-4 transition-colors duration-200 ${i < lit ? "text-signal" : "text-paper/60"}`}
              >
                <span>{s.index}</span>
                <span>{s.label}</span>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {phase === "build" ? PROCESS.status.building : phase === "b" ? PROCESS.status.built : ""}
      </p>
    </section>
  );
}
