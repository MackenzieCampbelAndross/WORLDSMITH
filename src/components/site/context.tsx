"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

export interface Landing {
  /** Loader has finished (curtain cleared). */
  ready: boolean;
  /** Loader calls this once its exit has played. A safety net calls it after 8 s regardless. */
  markReady: () => void;
  /**
   * Hero load fraction 0..1 (the brick engine's first frame with WebGL, first-pass frames without;
   * a hero below the fold reports 1 at once). Never decreases. Drives the loader counter.
   */
  loadProgress: number;
  /** Hero reports its load fraction (see loadProgress). */
  reportLoad: (p: number) => void;
  /**
   * Settles once the loader's drawing has played (at once on a repeat visit or with reduced motion). The 3D engine
   * waits for it: each shader link holds the GPU process for 50-100 ms on some GPUs, which would stutter the drawing.
   */
  intro: Promise<void>;
  markIntro: () => void;
  /** prefers-reduced-motion: reduce. False during SSR. */
  reduced: boolean;
  /** WebGL2 probe (three.js needs WebGL2); null until known on the client. */
  hasWebGL: boolean | null;
  /** Explore (or its free roam) holds the page's one WebGL context; Process waits until it lets go. */
  exploreGL: boolean;
  setExploreGL: (on: boolean) => void;
}

const Ctx = createContext<Landing | null>(null);

/** Landing state for every section. Throws outside <LandingProvider>. */
export function useLanding(): Landing {
  const value = useContext(Ctx);
  if (!value) throw new Error("useLanding must be used inside <LandingProvider>");
  return value;
}

const REDUCED = "(prefers-reduced-motion: reduce)";
const subscribeReduced = (cb: () => void) => {
  const mq = matchMedia(REDUCED);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

let webgl: boolean | undefined;
const probeWebGL = () => {
  if (webgl === undefined) {
    try {
      const gl = document.createElement("canvas").getContext("webgl2");
      webgl = !!gl;
      gl?.getExtension("WEBGL_lose_context")?.loseContext(); // free the probe context straight away
    } catch {
      webgl = false;
    }
  }
  return webgl;
};
const noop = () => () => {};

const READY_CAP_MS = 8000; // loader's own cap is 6 s + curtain; this only guards a broken loader

/**
 * Landing context plus the tone probe: the section root whose box crosses y = 24 px sets
 * document.documentElement.dataset.tone. Tone elements are the outermost `[data-tone]` nodes under
 * this provider; a section may change its own data-tone at runtime (the hero does at B3).
 */
export function LandingProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [loadProgress, setLoad] = useState(0);
  const [exploreGL, setExploreGL] = useState(false);
  const reduced = useSyncExternalStore(subscribeReduced, () => matchMedia(REDUCED).matches, () => false);
  const hasWebGL = useSyncExternalStore<boolean | null>(noop, probeWebGL, () => null);
  const root = useRef<HTMLDivElement>(null);

  const markReady = useCallback(() => setReady(true), []);
  const reportLoad = useCallback((p: number) => setLoad((prev) => Math.max(prev, Math.min(1, p))), []);
  const [gate] = useState(() => {
    let open = () => {};
    const done = new Promise<void>((r) => (open = r));
    return { done, open };
  });

  useEffect(() => {
    if (ready) return;
    const t = setTimeout(markReady, READY_CAP_MS);
    return () => clearTimeout(t);
  }, [ready, markReady]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const html = document.documentElement;
    const hits = new Set<HTMLElement>();
    const apply = () => {
      const hit = [...hits].at(-1);
      if (hit?.dataset.tone) html.dataset.tone = hit.dataset.tone;
    };
    const targets = [...el.querySelectorAll<HTMLElement>("[data-tone]")].filter((n) => !n.parentElement?.closest("[data-tone]"));

    let io: IntersectionObserver | null = null;
    const observe = () => {
      io?.disconnect();
      hits.clear();
      // The root box is the 1 px line at y = 24.
      io = new IntersectionObserver(
        (entries) => {
          for (const e of entries) {
            const t = e.target as HTMLElement;
            if (e.isIntersecting) hits.add(t);
            else hits.delete(t);
          }
          apply();
        },
        { rootMargin: `-24px 0px ${25 - innerHeight}px 0px` },
      );
      targets.forEach((t) => io!.observe(t));
    };
    observe();
    addEventListener("resize", observe);
    const mo = new MutationObserver(apply);
    targets.forEach((t) => mo.observe(t, { attributes: true, attributeFilter: ["data-tone"] }));

    return () => {
      io?.disconnect();
      mo.disconnect();
      removeEventListener("resize", observe);
      delete html.dataset.tone;
    };
  }, []);

  const value = useMemo<Landing>(
    () => ({ ready, markReady, loadProgress, reportLoad, intro: gate.done, markIntro: gate.open, reduced, hasWebGL, exploreGL, setExploreGL }),
    [ready, markReady, loadProgress, reportLoad, gate, reduced, hasWebGL, exploreGL],
  );

  return (
    <Ctx.Provider value={value}>
      {/* display:contents: a scope for the tone probe that adds no box. */}
      <div ref={root} className="contents">
        {children}
      </div>
    </Ctx.Provider>
  );
}
