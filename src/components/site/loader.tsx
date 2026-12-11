"use client";

import { useEffect, useRef, useState } from "react";
import { animate, createScope, createTimeline, createTimer, stagger, svg, utils } from "animejs";
import { LOADER } from "@/content/site";
import { ANIME_EASE, DUR, RATE, STAGGER, damp } from "@/lib/ease";
import { useLanding } from "./context";

const SEEN = "cl:loaded";
const MIN_MS = 1200;
const CAP_MS = 6000;

// Parts start hidden in the server HTML so the drawing never flashes before the timeline takes over.
const HIDE = { opacity: 0 };
const BOTTOM = { transformBox: "fill-box", transformOrigin: "50% 100%" } as const;
const GLOW = "drop-shadow(0 0 6px rgb(159 232 196 / 0.35))";
const SLATS = Array.from({ length: 29 }, (_, i) => 84 + i * 5);
// The drawing plays in ~0.8 s: the 3D engine's shader links wait for it (they would stutter it), so it is on the
// first visit's critical path.
const PACE = 0.65;
const ms = (t: number) => Math.round(t * PACE);

/**
 * Loader: our villa's line elevation assembles part by part while the counter tracks the hero's load
 * (the brick engine's first frame with WebGL, the first-pass frames without), then the panel lifts like a curtain
 * and calls markReady(). Never blocks for more than 6 s.
 */
export function Loader() {
  const { markReady, markIntro, loadProgress, reduced } = useLanding();
  const [done, setDone] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const load = useRef(loadProgress);

  useEffect(() => {
    load.current = loadProgress;
  }, [loadProgress]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let repeat = false;
    try {
      repeat = sessionStorage.getItem(SEEN) === "1";
    } catch {}
    const finish = () => {
      try {
        sessionStorage.setItem(SEEN, "1");
      } catch {}
      markReady();
      setDone(true);
    };
    const count = el.querySelector<HTMLElement>("[data-count]")!;
    const bar = el.querySelector<HTMLElement>("[data-bar]")!;

    let fonts = false;
    void document.fonts?.ready.then(() => (fonts = true));

    const scope = createScope({ root: el }).add((self) => {
      self?.add("exit", () => {
        el.dataset.exit = ""; // the page scrolls again as the curtain lifts (globals.css)
        animate(el, {
          ...(still ? { opacity: 0, duration: 200, ease: "linear" } : { translateY: ["0%", "-100%"], duration: DUR.curtain, ease: ANIME_EASE.in }),
          onComplete: finish,
        });
      });

      if (repeat || still) markIntro();
      if (repeat) {
        animate(el, { opacity: 0, duration: 300, ease: "linear", onComplete: finish });
        return;
      }

      let drawn = still;
      if (!still) {
        const [ground, pool] = svg.createDrawable(["[data-ground]", "[data-pool]"]);
        utils.set([ground, pool], { draw: "0 0", opacity: 1 });
        createTimeline({
          defaults: { ease: "outExpo" },
          onComplete: () => {
            drawn = true;
            markIntro();
          },
        })
          .add(ground, { draw: "0 1", duration: ms(300), ease: "inOutQuad" }, 0)
          .add("[data-p=base]", { translateY: [12, 0], opacity: [0, 1], duration: ms(220) }, ms(100))
          .add("[data-p=upper]", { translateX: [-24, 0], opacity: [0, 1], duration: ms(260) }, ms(200))
          .add("[data-p=word]", { opacity: [0, 1], duration: ms(300) }, ms(300))
          .add("[data-p=slat]", { scaleY: [0, 1], opacity: [0, 1], duration: ms(240) }, ms(400))
          .add(pool, { draw: "0 1", duration: ms(300) }, ms(500))
          .add("[data-p=tree]", { scale: [0.6, 1], opacity: [0, 1], duration: ms(420), ease: "outBack(1.7)" }, stagger(ms(80), { start: ms(600) }))
          .add("[data-p=win]", { opacity: [0, 1], duration: ms(DUR.m), ease: "outQuad" }, stagger(ms(STAGGER.windows), { start: ms(700) }));
      }

      // Counter: max(time floor, real first-pass progress), damped and never decreasing. The floor reaches 100 % at the cap.
      const t0 = performance.now();
      let last = t0;
      let shown = 0;
      const timer = createTimer({
        onUpdate: () => {
          const now = performance.now();
          const t = now - t0;
          const floor = 1 - (1 - Math.min(t / CAP_MS, 1)) ** 2;
          const real = fonts ? load.current : Math.min(load.current, 0.99);
          const target = Math.max(floor, real);
          shown += (target - shown) * damp(RATE.sequence, (now - last) / 1000);
          if (target - shown < 0.003 || t >= CAP_MS) shown = target;
          last = now;
          count.textContent = `${String(Math.round(shown * 100)).padStart(3, "0")}%`;
          bar.style.transform = `scaleX(${shown})`;
          if ((shown >= 1 && t >= MIN_MS && drawn) || t >= CAP_MS) {
            timer.cancel();
            self?.methods.exit();
          }
        },
      });
    });

    return () => {
      scope.revert();
    };
  }, [markReady, markIntro]);

  if (done) return null;
  const hide = reduced ? undefined : HIDE;

  return (
    <div id="loader" ref={root} aria-hidden="true" className="fixed inset-0 z-90 overflow-hidden bg-ink text-paper">
      {/* Without JS nothing would lift the curtain. */}
      <noscript>
        <style>{"#loader{display:none}html{overflow:visible!important;background:none!important}"}</style>
      </noscript>
      <div className="absolute inset-x-0 top-[38svh] flex flex-col items-center px-4">
        <svg viewBox="0 20 400 160" className="h-auto w-[max(220px,26vw)] overflow-visible" fill="none">
          <path data-ground d="M0 160.5H400" stroke="var(--color-paper)" strokeOpacity={0.9} vectorEffect="non-scaling-stroke" style={hide} />
          <g data-p="base" style={hide}>
            <rect x="60" y="152" width="300" height="8" fill="var(--color-sand)" />
            <rect x="50" y="126" width="30" height="26" fill="var(--color-vellum)" />
            <rect x="80" y="102" width="96" height="50" fill="var(--color-vellum)" />
            <rect x="176" y="102" width="120" height="50" fill="var(--color-ink-2)" />
            <rect x="296" y="102" width="7" height="50" fill="var(--color-vellum)" />
          </g>
          <g data-p="upper" style={hide}>
            <path d="M68 30H342V102H68Z M80 42V90H228V42Z M228 42V90H330V42Z" fill="var(--color-vellum)" fillRule="evenodd" />
            <rect x="236" y="42" width="94" height="48" fill="var(--color-ink-2)" />
            <rect x="228" y="42" width="8" height="48" fill="var(--color-ink)" />
          </g>
          <g data-p="slat" style={hide ? { ...hide, ...BOTTOM } : BOTTOM}>
            <rect x="80" y="42" width="148" height="48" fill="var(--color-timber)" />
            <path d={SLATS.map((x) => `M${x} 42V90`).join("")} stroke="var(--color-ink)" strokeOpacity={0.3} vectorEffect="non-scaling-stroke" />
          </g>
          <path data-pool d="M196 160.5V169.5H354V160.5" stroke="var(--color-signal)" strokeWidth={1.25} vectorEffect="non-scaling-stroke" style={hide} />
          {[
            { x: 26, top: 126, r: 14 },
            { x: 376, top: 132, r: 12 },
          ].map((t) => (
            <g key={t.x} data-p="tree" style={hide ? { ...hide, ...BOTTOM } : BOTTOM}>
              <path d={`M${t.x} 160V${t.top}`} stroke="var(--color-paper)" strokeOpacity={0.8} vectorEffect="non-scaling-stroke" />
              <circle cx={t.x} cy={t.top - t.r + 2} r={t.r} fill="var(--color-forest)" />
            </g>
          ))}
          {/* Lit glazing bays: ground floor left to right, then upstairs, then the glass balustrade rail. */}
          {[
            [180, 106, 34, 46],
            [218, 106, 34, 46],
            [256, 106, 36, 46],
            [239, 45, 44, 45],
            [287, 45, 40, 45],
          ].map(([x, y, w, h]) => (
            <rect key={`${x}-${y}`} data-p="win" x={x} y={y} width={w} height={h} fill="var(--color-signal)" style={{ ...hide, filter: GLOW }} />
          ))}
          <path data-p="win" d="M236 70.5H330" stroke="var(--color-ink)" strokeOpacity={0.45} vectorEffect="non-scaling-stroke" style={hide} />
        </svg>
        <p data-p="word" className="mt-9 pl-[0.18em] font-cormorant text-[22px] font-medium tracking-[0.18em]" style={hide}>
          {LOADER.wordmark}
        </p>
        <p data-p="word" className="mt-1.5 font-body text-[11px] font-light text-paper/50" style={hide}>
          {LOADER.tagline}
        </p>
      </div>
      <span data-count className="absolute bottom-[3.5svh] left-[3.5vw] font-display text-[12px] font-medium tabular-nums lining-nums text-paper/80">
        000%
      </span>
      <span data-bar className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-signal" style={{ transform: "scaleX(0)" }} />
    </div>
  );
}
