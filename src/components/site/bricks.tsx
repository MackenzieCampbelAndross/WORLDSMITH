"use client";

import { useEffect, useRef, useState } from "react";
import { isMotionValue, useReducedMotion, type MotionValue } from "motion/react";
import type { BricksEngine } from "@/three/bricks";

/** Beat ends: reduced motion shows each beat's finished state instead of the falling bricks. */
const BEAT_ENDS = [0.12, 0.6, 0.72, 0.85, 1];
const settled = (p: number) => BEAT_ENDS.find((b) => p < b) ?? 1;

export interface BricksProps {
  /** Build progress 0..1 (the hero maps scroll to it). */
  progress: MotionValue<number> | number;
  /** Fewer, bigger bricks and no shadows. Default: coarse pointer. */
  lite?: boolean;
  /** Bricks released at or before progress `cut` are drawn at progress `at` or later (lands them when the intro stops). */
  land?: { cut: number; at: MotionValue<number> };
  /** Hold the quality ladder (no resolution change mid-intro). Default false. */
  hold?: boolean;
  /** First frame is up; info counts the bricks. */
  onReady?: (info: Pick<BricksEngine, "total" | "laid">) => void;
  /** The engine cannot run (no WebGL2, chunk or build failure). */
  onError?: (err: unknown) => void;
  className?: string;
}

/**
 * Real-time brick build: bricks rain onto the drawn plan and lay the villa course by course. The engine (and
 * three.js) loads lazily; the plan still shows until its first frame is up. The stage pauses itself off screen.
 */
export function Bricks({ progress, lite, land, hold = false, onReady, onError, className = "" }: BricksProps) {
  const host = useRef<HTMLDivElement>(null);
  const engine = useRef<BricksEngine | null>(null);
  const ready = useRef(onReady);
  const error = useRef(onError);
  const push = useRef(() => {}); // sends the current progress to a freshly built engine
  const pushLand = useRef(() => {});
  const held = useRef(hold);
  const [failed, setFailed] = useState(false);
  const reduced = useReducedMotion() ?? false;

  useEffect(() => {
    ready.current = onReady;
    error.current = onError;
  }, [onReady, onError]);

  // Engine lifetime. Progress is pushed separately so a new value never rebuilds the scene.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ac = new AbortController();
    let drawn = false; // the first frame can land before the engine promise settles
    const announce = () => engine.current && ready.current?.(engine.current);
    import("@/three/bricks")
      .then(({ createBricks }) =>
        createBricks({
          container: el,
          lite: lite ?? matchMedia("(pointer: coarse)").matches,
          signal: ac.signal,
          onReady: () => {
            drawn = true;
            announce();
          },
        }),
      )
      .then((e) => {
        if (!e) {
          if (ac.signal.aborted) return;
          setFailed(true); // no WebGL
          return void error.current?.(new Error("no WebGL2"));
        }
        if (ac.signal.aborted) return e.dispose();
        engine.current = e;
        e.hold(held.current);
        push.current();
        pushLand.current();
        if (drawn) announce();
      })
      .catch((err) => {
        console.error("[bricks]", err);
        setFailed(true);
        error.current?.(err);
      });
    return () => {
      ac.abort();
      engine.current?.dispose();
      engine.current = null;
    };
  }, [lite]);

  useEffect(() => {
    const send = (v: number) => engine.current?.setProgress(reduced ? settled(v) : v, reduced);
    push.current = () => send(isMotionValue(progress) ? progress.get() : progress);
    push.current();
    return isMotionValue(progress) ? progress.on("change", send) : undefined;
  }, [progress, reduced]);

  useEffect(() => {
    held.current = hold;
    engine.current?.hold(hold);
  }, [hold]);

  const cut = land?.cut;
  const at = land?.at;
  useEffect(() => {
    if (cut === undefined || !at) return;
    const send = (v: number) => engine.current?.land(cut, v);
    pushLand.current = () => send(at.get());
    pushLand.current();
    return at.on("change", send);
  }, [cut, at]);

  return (
    <div className={`relative overflow-hidden bg-[#d9c8ab] ${className}`}>
      <div ref={host} aria-hidden="true" className="absolute inset-0" />
      {/* While loading, the paper tone is the poster (the engine fades its drawn plan in over it); the photographed
          plan is a different house, so it only stands in when WebGL is unavailable. */}
      {failed && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-cover bg-center" style={{ backgroundImage: "url(/stills/plan.jpg)" }} />
      )}
    </div>
  );
}
