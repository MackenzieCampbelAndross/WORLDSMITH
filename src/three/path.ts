// Explore camera rail: authored camera keys (eye position + view heading) keyed to pinned progress q. Points were
// authored against the world in top view (dev `?rail` overlay in tour.ts). Every interior key sits at eye height with a
// level, slightly lowered view, and the camera turns while it moves so no frame is a whip-pan or a blank wall.
import * as THREE from "three";
import { STOP_PART, TOUR, stopStart } from "@/content/rooms";
import { OPENING } from "./plan";

type P = readonly [number, number, number];
interface Key {
  pos: P;
  look: P;
}

/** Eye height: 1.55 m above the 0.27 m interior floor. */
const E = 0.27 + 1.55;
/** Roof (and ceiling) show once the camera drops below this, closing the rooms. */
export const ROOF_Y = 4.3;

// The opening pose the brick build ends on (plan.ts), so the rail starts exactly where the build stops.
const DOLL_T: P = OPENING.target;
const DOLL_P: P = OPENING.pos;
const ORBIT = THREE.MathUtils.degToRad(20);

/** Eye at (x, y, z) looking along compass heading h (degrees; 0 = +z, the back of the house; 90 = +x) tilted `tilt`° down. */
const k = (x: number, z: number, h: number, tilt = 4, y = E): Key => {
  const a = THREE.MathUtils.degToRad(h);
  const t = THREE.MathUtils.degToRad(tilt);
  return { pos: [x, y, z], look: [x + 4 * Math.sin(a) * Math.cos(t), y - 4 * Math.sin(t), z + 4 * Math.cos(a) * Math.cos(t)] };
};

/** Per stop (STOPS order): dwell start and end. The camera drifts between them while the card is up, panning slowly. */
const DWELL: Array<[Key, Key]> = [
  [k(-2.75, -5.72, -80), k(-2.95, -5.15, -50)], // living: the west glass, panning to the sofa and the dining opening
  [k(-3.3, -0.55, -38), k(-3.1, 0.0, -14)], // dining: table and westward window, panning to the kitchen opening
  [k(-3.0, 4.7, 8), k(-3.15, 5.5, 40)], // kitchen: the garden-facing sink, then the fridge and the passage door
  [k(2.6, 5.35, 104), k(2.85, 5.6, 86)], // bed 2: the east window, then the bed
  [k(2.65, 1.85, 108), k(2.9, 1.75, 126)], // bed 3: bed and the east garden door, then the bed and wardrobe
  [k(2.6, -4.6, 138), k(2.9, -4.75, 120)], // master: the front garden window, then the bed and east window
  [k(0.0, -9.15, 206, 4, 0.29 + 1.55), k(0.45, -9.4, 238, 4, 0.29 + 1.55)], // porch: the front garden, then the sit-out and its bench
];

/**
 * Travel waypoints from the end of dwell i to the start of dwell i + 1. Doors are crossed close to square, and the view
 * leads through the next opening. Leaving a bedroom the camera backs out looking into it; in the passage it keeps to
 * the far side, so the passage walls it swings past stay distant and oblique.
 */
const TRAVEL: Key[][] = [
  // living → dining: north through the z = −1.6 opening, eyes on the dining room beyond it
  [k(-2.85, -4.0, -26), k(-3.15, -2.2, -22)],
  // dining → kitchen through the z = 4.0 opening
  [k(-3.15, 1.9, -8), k(-3.2, 3.95, 0)],
  // kitchen → passage → bed 2: out through the kitchen door toward the garden door, turning to bed 2 on the threshold
  [k(-2.75, 6.75, 60), k(-1.85, 7.05, 98), k(-0.9, 6.75, 114), k(0.3, 6.0, 113), k(1.0, 5.6, 108), k(1.8, 5.4, 105)],
  // bed 2 → passage (past the art between the doors) → bed 3
  [k(1.8, 5.45, 92), k(0.1, 5.25, 98), k(-0.9, 4.25, 104), k(-0.85, 2.6, 108), k(0.4, 2.05, 106), k(1.8, 1.95, 106)],
  // bed 3 → down the passage → master: the view lines up on the master door from mid-passage, never on the foyer mirror beside it
  [k(1.8, 1.95, 120), k(0.2, 2.75, 120), k(-1.05, 3.0, 130), k(-1.15, 1.4, 146), k(-0.95, -1.2, 144), k(-0.3, -3.2, 132), k(0.8, -4.35, 128), k(1.8, -4.58, 132)],
  // master → foyer → out of the front door
  [k(1.8, -4.6, 128), k(0.6, -4.8, 148), k(-0.15, -5.6, 168), k(-0.1, -7.4, 180), k(-0.05, -8.6, 184)],
];

/**
 * Dollhouse (after the +20° orbit) down to the porch and in at the front door. Inside, the camera drifts to the east side
 * of the foyer (clear of the open door leaf) while the view swings left, so the living room shows through its opening
 * (x = −1.8, z −6.4..−5.0) before the camera crosses it square.
 */
const DIVE: Key[] = [
  { pos: [2.4, 10.5, -17.6], look: [0.03, 5.0, -9.05] },
  { pos: [0.6, 4.6, -14.2], look: [-0.62, 2.95, -8.54] },
  k(0, -10.9, -12, 4),
  k(0, -8.6, -16),
  k(0.15, -7.15, -48),
  k(-0.7, -6.1, -68),
  k(-1.8, -5.72, -78),
];

/** Porch up and back to the outro's wide dollhouse. */
const CRANE: Key[] = [
  k(3.4, -12.4, -100, 10, 2.9),
  { pos: [7.0, 9.6, -15.6], look: [0.3, 4.75, -9.98] },
];

const v = (p: P) => new THREE.Vector3(...p);
/** Look samples per orbit key: the pre-dive orbit is drawn as arc keys on the same spline as the walk. */
const ORBIT_KEYS = 5;
/** Arc-length samples per key interval (the time-warp reads distances at exact key indices). */
const DIV = 160;
/** Metres of travel one radian of view turn counts as: turns take scroll in proportion, so none is a whip-pan. */
const TURN = 16;
/**
 * The camera leaves the orbit a little before the pins go (TOUR.dive), and reaches the porch at PORCH_AT: the descent
 * and the turn through the foyer into the living room each get their own share of scroll.
 */
const DIVE_AT = TOUR.pins;
const PORCH_AT = 0.116;

export interface Rail {
  /** Writes the camera position and look-at target for q into pos/look. */
  pose: (q: number, pos: THREE.Vector3, look: THREE.Vector3) => void;
  /** The camera curve, for the dev overlay. */
  curves: THREE.CatmullRomCurve3[];
}

const dwellRange = (i: number) => [stopStart(i) + STOP_PART.dwell[0] * TOUR.stop, stopStart(i) + STOP_PART.dwell[1] * TOUR.stop];

/** Ramp share of a span: the speed eases in and out over it and cruises in between (a lower peak than a cubic's). */
const RAMP = 0.25;
/**
 * Distance share at t ∈ [0, 1] of a span with end speeds m0, m1 (in units of the mean speed): smoothstep ramps to a
 * constant cruise, so speed is continuous and its peak stays near the mean.
 */
const cruise = (t: number, m0: number, m1: number) => {
  const a = RAMP;
  const V = (1 - (a * (m0 + m1)) / 2) / (1 - a);
  const ramp = (x: number) => x * x * x - (x * x * x * x) / 2; // ∫ smoothstep
  if (t <= a) return m0 * t + (V - m0) * a * ramp(t / a);
  const s0 = m0 * a + ((V - m0) * a) / 2;
  if (t <= 1 - a) return s0 + V * (t - a);
  const u = t - (1 - a);
  return s0 + V * (1 - 2 * a) + V * u + (m1 - V) * a * ramp(u / a);
};

/** C1 interpolant through ys at x = 0, 1, 2…; slopes are harmonic means of the neighbouring steps (no overshoot). */
function monotone(ys: number[]): (x: number) => number {
  const n = ys.length;
  const s = ys.slice(1).map((y, i) => y - ys[i]);
  const m = ys.map((_, i) => (i === 0 || i === n - 1 || s[i - 1] * s[i] <= 0 ? 0 : (2 * s[i - 1] * s[i]) / (s[i - 1] + s[i])));
  return (x) => {
    const i = Math.min(n - 2, Math.max(0, Math.floor(x)));
    const t = Math.min(1, Math.max(0, x - i));
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * m[i] + (3 * t2 - 2 * t3) * ys[i + 1] + (t3 - t2) * m[i + 1];
  };
}

/**
 * Builds the rail: one centripetal Catmull-Rom through every key position (orbit, dive, dwells, travels, crane), the
 * view as heading, tilt and look distance interpolated per key (so the view never swings through the camera), and a
 * C1 time-warp from q to the travel measure along it: every span between pinned keys eases between end speeds shared
 * with its neighbours (zero only where the build hands over and at the outro).
 * `fit` scales the exterior (dollhouse) distances so the model fits portrait screens.
 */
export function createRail(fit = 1): Rail {
  const target = v(DOLL_T);
  const doll = v(DOLL_P).sub(target).multiplyScalar(fit).add(target);
  const outro = v(DOLL_P).sub(target).multiplyScalar(1.15 * fit).add(target);
  // The exterior keys pull back with the dollhouse, so the descent and the crane keep their shape (and pace) on phones.
  const porch = v(DIVE[2].pos);
  const far = (key: Key): Key => ({
    pos: v(key.pos).sub(porch).multiplyScalar(fit).add(porch).toArray(),
    look: v(key.look).sub(porch).multiplyScalar(fit).add(porch).toArray(),
  });

  // Keys, and the q each pinned key is reached at. Pins carry the span kind that follows them.
  const keys: Key[] = [];
  const pins: Array<{ q: number; k: number }> = [];
  const pin = (q: number) => pins.push({ q, k: keys.length - 1 });
  for (let i = 0; i < ORBIT_KEYS; i++) {
    const a = (ORBIT * i) / (ORBIT_KEYS - 1);
    keys.push({ pos: doll.clone().sub(target).applyAxisAngle(THREE.Object3D.DEFAULT_UP, a).add(target).toArray(), look: DOLL_T });
    if (i === 0) pin(0);
  }
  pin(DIVE_AT);
  keys.push(...DIVE.slice(0, 2).map(far), DIVE[2]);
  pin(PORCH_AT);
  keys.push(...DIVE.slice(3));
  DWELL.forEach(([a, b], i) => {
    const [qa, qb] = dwellRange(i);
    keys.push(a);
    pin(qa);
    keys.push(b);
    pin(qb);
    if (i < DWELL.length - 1) keys.push(...TRAVEL[i]);
  });
  keys.push(CRANE[0], far(CRANE[1]), { pos: outro.toArray(), look: DOLL_T });
  pin(TOUR.outro);

  const posCurve = new THREE.CatmullRomCurve3(keys.map((k) => v(k.pos)), false, "centripetal");
  // The view per key as heading (unwrapped to the nearest turn from the key before), tilt and look distance.
  const heading: number[] = [];
  const tilt: number[] = [];
  const reach: number[] = [];
  for (const key of keys) {
    const d = v(key.look).sub(v(key.pos));
    const r = d.length();
    let h = Math.atan2(d.x, d.z);
    if (heading.length) h += Math.round((heading[heading.length - 1] - h) / (2 * Math.PI)) * 2 * Math.PI;
    heading.push(h);
    tilt.push(Math.asin(d.y / r));
    reach.push(r);
  }
  const hAt = monotone(heading);
  const tAt_ = monotone(tilt);
  const rAt = monotone(reach);
  const last = keys.length - 1;
  /** Camera position and look target at curve parameter u. */
  const at_ = (u: number, pos: THREE.Vector3, look: THREE.Vector3) => {
    posCurve.getPoint(u, pos);
    const x = u * last;
    const h = hAt(x);
    const t = tAt_(x);
    const r = rAt(x);
    look.set(Math.sin(h) * Math.cos(t), Math.sin(t), Math.cos(h) * Math.cos(t)).multiplyScalar(r).add(pos);
  };

  // Travel measure: per step the larger of the metres moved and TURN metres per radian the view turns, so a turn takes
  // scroll in proportion and a turn made while walking costs nothing extra. Metres moved high above the house, or on
  // the exterior keys phones pull back by fit, count less (the scene slides by slower), so the descent's tilt and the
  // crane's swing spread evenly instead of bunching up.
  const n = last * DIV + 1;
  const L = new Float64Array(n);
  {
    const p0 = new THREE.Vector3();
    const p1 = new THREE.Vector3();
    const f0 = new THREE.Vector3();
    const f1 = new THREE.Vector3();
    const lk = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      at_(i / (n - 1), p1, lk);
      f1.copy(lk).sub(p1).normalize();
      const out = THREE.MathUtils.smoothstep(p1.y, E, ROOF_Y);
      const slide = Math.min(4, Math.max(E, p1.y) / E) * (1 + (fit - 1) * out);
      if (i) L[i] = L[i - 1] + Math.max(p1.distanceTo(p0) / slide, TURN * f1.angleTo(f0));
      p0.copy(p1);
      f0.copy(f1);
    }
  }
  const total = L[n - 1];
  const d = pins.map((p) => L[p.k * DIV]);
  /** Curve parameter at travel measure x (binary search, linear within a sample). */
  const uAt = (x: number) => {
    if (x <= 0) return 0;
    if (x >= total) return 1;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (L[mid] <= x) lo = mid;
      else hi = mid;
    }
    const span = L[hi] - L[lo];
    return (lo + (span > 0 ? (x - L[lo]) / span : 0)) / (n - 1);
  };

  // Slopes (measure per unit q) at each pin: zero at both ends, otherwise the harmonic mean of the neighbouring
  // secants (at most twice the slower one, so every span stays monotone).
  const secant = (j: number) => (d[j + 1] - d[j]) / (pins[j + 1].q - pins[j].q);
  const slope = pins.map((_, j) => {
    if (j === 0 || j === pins.length - 1) return 0;
    const a = secant(j - 1);
    const b = secant(j);
    return a > 0 && b > 0 ? (2 * a * b) / (a + b) : 0;
  });

  /** Travel measure along the curve at q. */
  const dist = (q: number) => {
    if (q <= 0) return 0;
    if (q >= TOUR.outro) return d[d.length - 1];
    let j = 0;
    while (j < pins.length - 2 && q >= pins[j + 1].q) j++;
    const span = pins[j + 1].q - pins[j].q;
    const t = (q - pins[j].q) / span;
    const dd = d[j + 1] - d[j];
    return d[j] + dd * (dd > 1e-6 ? cruise(t, (slope[j] * span) / dd, (slope[j + 1] * span) / dd) : t);
  };

  const pose = (q: number, pos: THREE.Vector3, look: THREE.Vector3) => at_(uAt(dist(q)), pos, look);

  return { pose, curves: [posCurve] };
}
