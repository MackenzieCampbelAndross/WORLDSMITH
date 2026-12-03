// Motion tokens shared by motion and anime.js (spec §3.4). Mirrors the --ease-* CSS vars in globals.css.
import { cubicBezier } from "animejs/easings";

type Bezier = readonly [number, number, number, number];

/** Cubic-bezier tuples: pass straight to motion (`ease: EASE.expo`). */
export const EASE = {
  expo: [0.16, 1, 0.3, 1], // enters, drawer, snaps
  quart: [0.25, 1, 0.5, 1], // exits, cards
  inout: [0.65, 0, 0.35, 1], // closes, reversals
  in: [0.7, 0, 0.84, 0], // loader curtain
} as const satisfies Record<string, Bezier>;

/** The same curves as anime.js easing functions (`ease: ANIME_EASE.expo`). */
export const ANIME_EASE = {
  expo: cubicBezier(...EASE.expo),
  quart: cubicBezier(...EASE.quart),
  inout: cubicBezier(...EASE.inout),
  in: cubicBezier(...EASE.in),
};

/** Durations in ms; divide by 1000 for motion. */
export const DUR = { xs: 80, s: 120, m: 180, card: 220, drawer: 320, curtain: 450, reveal: 700 } as const;

/** Stagger steps in ms. */
export const STAGGER = { pins: 35, beats: 50, windows: 70, rows: 180 } as const;

/** Smoothing rates for `damp` (sequences 10, cameras 3). */
export const RATE = { sequence: 10, camera: 3 } as const;

/** Frame-rate independent lerp factor: `x += (target - x) * damp(RATE.sequence, dt)`, dt in seconds. */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-dt * rate);
