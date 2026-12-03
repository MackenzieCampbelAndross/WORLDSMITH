// Explore camera rail (spec §2.3): authored camera and look-at CatmullRom splines keyed to pinned
// progress q. Points were authored against the world in top view (dev `?rail` overlay in tour.ts).
// Waypoints sit 0.6–1.0 m either side of door jambs so walls sweep across the lens (V2 wipes).
import * as THREE from "three";
import { STOP_PART, TOUR, stopStart } from "@/content/rooms";

type P = readonly [number, number, number];
interface Key {
  pos: P;
  look: P;
}

/** Eye height above the 0.27 m interior floor (spec: 1.55 m). */
const E = 0.27 + 1.55;
/** Roof (and ceiling) show once the camera drops below this, closing the rooms. */
export const ROOF_Y = 4.3;

// DEFAULT_VIEWS.dollhouse, pulled back 22 % and re-centred on house + porch so the model sits
// whole above the caption with room around it (V4's clay hold).
const DOLL_T: P = [0, 0.8, -1.2];
const DOLL_P: P = [12.8, 23.2, -18.8];
const ORBIT = THREE.MathUtils.degToRad(20);
const DOLLY = 0.4;
const DRIFT = THREE.MathUtils.degToRad(4);

/** Dwell start pose per stop, in STOPS order. The dwell dollies 0.4 m toward `look` and pans ±4°. */
const DWELL: Key[] = [
  { pos: [-2.9, E, -3.0], look: [-5.9, 1.2, -6.9] }, // living: crab in from the foyer door, then over the rug to the corner glass
  { pos: [-2.15, E, 3.5], look: [-6.0, 1.25, -0.6] }, // dining: crab back from the living room; table, then the westward window
  { pos: [-3.0, E, 5.0], look: [-3.35, 1.2, 8.4] }, // kitchen: the run to the garden-facing sink
  { pos: [2.6, E, 5.45], look: [5.9, 1.15, 7.2] }, // bed 2: bed and the rear corner windows
  { pos: [2.55, E, 2.0], look: [6.0, 1.2, 1.1] }, // bed 3: bed and the east garden door
  { pos: [2.55, E, -4.5], look: [5.6, 1.25, -6.8] }, // master: bed and the front garden window
  { pos: [2.6, 0.29 + 1.55, -9.75], look: [-3.0, 1.35, -10.4] }, // balcony: dolly back along the covered porch
];

/** Travel waypoints from the end of dwell i to the start of dwell i + 1 (door jambs ±0.8 m). */
const TRAVEL: Key[][] = [
  // living → dining: a sideways track north through the z = −1.6 opening, eyes on the west glass
  [
    { pos: [-3.3, E, -2.3], look: [-6.4, 1.3, -3.6] },
    { pos: [-3.0, E, -1.6], look: [-6.4, 1.3, -1.9] },
    { pos: [-2.45, E, 1.0], look: [-6.3, 1.3, -0.6] },
  ],
  // dining → kitchen through the z = 4.0 opening
  [
    { pos: [-2.75, E, 3.5], look: [-6.0, 1.3, 4.6] },
    { pos: [-3.25, E, 4.1], look: [-4.6, 1.3, 7.6] },
  ],
  // kitchen → passage → bed 2
  [
    { pos: [-2.6, E, 6.5], look: [-0.4, 1.5, 7.4] },
    { pos: [-1.8, E, 7.1], look: [1.0, 1.5, 6.4] },
    { pos: [-0.4, E, 6.8], look: [2.4, 1.45, 5.2] },
    { pos: [0.9, E, 5.5], look: [4.6, 1.35, 5.4] },
    { pos: [1.8, E, 5.35], look: [5.4, 1.25, 6.4] },
  ],
  // bed 2 → passage → bed 3
  [
    { pos: [1.8, E, 5.35], look: [-0.8, 1.5, 3.9] },
    { pos: [0.4, E, 4.3], look: [0.2, 1.5, 1.2] },
    { pos: [0.4, E, 2.6], look: [3.6, 1.4, 1.9] },
    { pos: [1.8, E, 1.95], look: [5.4, 1.3, 1.5] },
  ],
  // bed 3 → hall → master
  [
    { pos: [1.8, E, 1.95], look: [-0.6, 1.5, 0.6] },
    { pos: [0.3, E, 0.8], look: [0.2, 1.5, -2.8] },
    { pos: [0.3, E, -3.4], look: [3.2, 1.45, -4.8] },
    { pos: [1.8, E, -4.6], look: [5.2, 1.3, -5.8] },
  ],
  // master → foyer → out of the front door → onto the porch
  [
    { pos: [1.8, E, -4.6], look: [-0.6, 1.5, -6.0] },
    { pos: [0.3, E, -6.2], look: [0.0, 1.5, -10.2] },
    { pos: [-0.05, E, -8.6], look: [0.4, 1.45, -12.4] },
    { pos: [0.4, 0.29 + 1.55, -9.75], look: [-2.6, 1.4, -11.4] },
  ],
];

/** Dollhouse (after the +20° orbit) down to the porch, in at the front door, across the foyer. */
const DIVE: Key[] = [
  { pos: [2.2, 8.6, -16.6], look: [0, 1.9, -8.8] },
  { pos: [0.3, 3.0, -13.6], look: [0, 1.85, -7.4] },
  { pos: [-0.05, E, -10.9], look: [0, 1.75, -6.4] },
  { pos: [-0.05, E, -8.6], look: [-0.5, 1.65, -5.4] },
  { pos: [-0.5, E, -6.3], look: [-3.8, 1.5, -5.4] },
  { pos: [-1.8, E, -5.7], look: [-5.6, 1.4, -6.0] },
  { pos: [-2.5, E, -4.5], look: [-6.1, 1.3, -6.2] },
];

/** Porch up and back to the outro's wide dollhouse. */
const CRANE: Key[] = [
  { pos: [3.4, 2.9, -12.4], look: [-0.8, 1.3, -7.4] },
  { pos: [7.0, 9.6, -15.6], look: [0, 1.0, -2.0] },
];

const v = (p: P) => new THREE.Vector3(...p);
const inout = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * t);
const linear = (t: number) => t;

interface Leg {
  q0: number;
  q1: number;
  pos: THREE.CatmullRomCurve3;
  look: THREE.CatmullRomCurve3;
  ease: (t: number) => number;
}

export interface Rail {
  /** Writes the camera position and look-at target for q into pos/look. */
  pose: (q: number, pos: THREE.Vector3, look: THREE.Vector3) => void;
  /** Every leg's camera curve, for the dev overlay. */
  curves: THREE.CatmullRomCurve3[];
}

const dwellRange = (i: number) => [stopStart(i) + STOP_PART.dwell[0] * TOUR.stop, stopStart(i) + STOP_PART.dwell[1] * TOUR.stop];

/**
 * Builds the rail. `fit` scales the exterior (dollhouse) distances so the model fits portrait screens.
 */
export function createRail(fit = 1): Rail {
  const target = v(DOLL_T);
  const doll = v(DOLL_P).sub(target).multiplyScalar(fit).add(target);
  const orbited = doll.clone().sub(target).applyAxisAngle(THREE.Object3D.DEFAULT_UP, ORBIT).add(target);
  const outro = v(DOLL_P).sub(target).multiplyScalar(1.15 * fit).add(target);

  // Dwell end pose: dolly forward, look panned by the full drift.
  const dwellEnd = (k: Key): Key => {
    const p = v(k.pos);
    const dir = v(k.look).sub(p).setY(0).normalize();
    const end = p.clone().addScaledVector(dir, DOLLY);
    return { pos: end.toArray(), look: k.look };
  };
  const leg = (q0: number, q1: number, keys: Key[], ease: (t: number) => number): Leg => ({
    q0,
    q1,
    pos: new THREE.CatmullRomCurve3(keys.map((k) => v(k.pos)), false, "centripetal"),
    look: new THREE.CatmullRomCurve3(keys.map((k) => v(k.look)), false, "centripetal"),
    ease,
  });

  const legs: Leg[] = [];
  const first = dwellRange(0)[0];
  legs.push(leg(TOUR.dive, first, [{ pos: orbited.toArray(), look: DOLL_T }, ...DIVE, DWELL[0]], inout));
  DWELL.forEach((k, i) => {
    const [a, b] = dwellRange(i);
    legs.push(leg(a, b, [k, dwellEnd(k)], linear));
    if (i < DWELL.length - 1) legs.push(leg(b, dwellRange(i + 1)[0], [dwellEnd(k), ...TRAVEL[i], DWELL[i + 1]], inout));
  });
  const last = DWELL[DWELL.length - 1];
  legs.push(leg(dwellRange(DWELL.length - 1)[1], TOUR.outro, [dwellEnd(last), ...CRANE, { pos: outro.toArray(), look: DOLL_T }], inout));

  const tmp = new THREE.Vector3();
  const pose = (q: number, pos: THREE.Vector3, look: THREE.Vector3) => {
    if (q < TOUR.dive) {
      // Clay hold, then the scrubbed +20° orbit while the pins are up.
      const t = THREE.MathUtils.clamp((q - TOUR.pins) / (TOUR.dive - TOUR.pins), 0, 1);
      pos.copy(doll).sub(target).applyAxisAngle(THREE.Object3D.DEFAULT_UP, ORBIT * inout(t)).add(target);
      look.copy(target);
      return;
    }
    if (q >= TOUR.outro) {
      pos.copy(outro);
      look.copy(target);
      return;
    }
    const l = legs.find((g) => q < g.q1) ?? legs[legs.length - 1];
    const s = l.ease(THREE.MathUtils.clamp((q - l.q0) / (l.q1 - l.q0), 0, 1));
    // Arc-length speed for the camera; the look curve shares its key index so turns land on the keys.
    const u = l.pos.getUtoTmapping(s, 0); // distance 0 = use u
    l.pos.getPoint(u, pos);
    l.look.getPoint(u, look);
    if (l.ease === linear) {
      // Dwell: pan the look ±4° about the camera.
      tmp.copy(look).sub(pos).applyAxisAngle(THREE.Object3D.DEFAULT_UP, DRIFT * (1 - 2 * s));
      look.copy(pos).add(tmp);
    }
  };

  return { pose, curves: legs.map((l) => l.pos) };
}
