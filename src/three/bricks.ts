// Brick build of Casa Verdant. The tour world's own plan (plan.ts) is drawn on a sheet, then laid as running-bond
// masonry that rains down course by course; slabs lower, frames and glass slide in, timber drops. All motion runs in
// the vertex shader off one progress uniform, so a frame is a pure function of e and scrubbing back reverses cleanly.
// The layer is scene-agnostic (createBrickLayer); the landing's engine (tour.ts) hosts it in the tour's scene.
import * as THREE from "three";
import { lathe, rng, spline } from "./shapes";
import {
  CLAY,
  DOOR,
  FASCIA,
  FLOOR,
  FLOORS,
  GLAZING,
  OPENING,
  PIERS,
  PLATE_H,
  PLATE_Y,
  PLINTH,
  PORCH,
  SCREEN,
  T_EXT,
  WALL_H,
  WALLS,
  fit,
  fov,
  openingPose,
  type Block,
  type WallRun,
} from "./plan";

/** Distance from the house centre with a slow wobble, so the reveal front reads as a drawn edge rather than a circle. */
export const CLAY_R_FN = "float clayR(vec2 p) { return length(p) + 0.9 * sin(p.x * 0.21 + p.y * 0.17) + 0.6 * sin(p.y * 0.43 - p.x * 0.11); }";
/** Width (m) of the band behind the reveal front where clay turns to colour (and the drawing gives way). */
export const BAND = 10;

export interface BrickLayer {
  /** Everything the layer draws (sheet included); add it to a scene, or pass `scene` to createBrickLayer. */
  group: THREE.Group;
  /** The drawing the house is built on: it stays under the clay house until the reveal front (`front`) passes it. */
  sheet: THREE.Mesh;
  /** Meshes that cast shadows (each with its customDepthMaterial), for compiling the depth variants up front. */
  casters: THREE.Mesh[];
  /** Objects in a few batches for staged first-use warm-up renders. */
  warm: THREE.Object3D[][];
  /** Textures to upload before the first frame (renderer.initTexture). */
  textures: THREE.Texture[];
  /** Number of masonry units. */
  total: number;
  /** Progress currently drawn (after smoothing). */
  readonly progress: number;
  /** Build progress e in [0, 1]. reduced: snap to the finished state of the current beat (no falling). */
  setProgress: (e: number, reduced?: boolean) => void;
  /** Bricks released at or before e `cut` are drawn at progress max(e, `at`): lands the ones mid-fall when an intro stops. */
  land: (cut: number, at: number) => void;
  /** Masonry units landed by e (landing included). */
  laid: (e: number) => number;
  /** Advance the smoothing by dt (s). 0: nothing changed; 1: draw a frame; 2: draw and refresh the shadow map. */
  update: (dt: number) => 0 | 1 | 2;
  /**
   * 0..1: flattens the masonry and columns to the clay colour (and the plinth's print out) for the clay hand-off.
   * Frames, glass, slabs and timber keep their finish, as the clay world's do (FINISH_KEPT in materials.ts).
   */
  setClay: (k: number) => void;
  /** Camera for build progress e: spirals from above the plan down to exactly the tour's opening pose at e = 1. */
  pose: (e: number, aspect: number, camera: THREE.PerspectiveCamera) => void;
  dispose: () => void;
}

export interface BrickLayerOptions {
  /** Added to it when given. */
  scene?: THREE.Object3D;
  /** Mobile: bigger, fewer bricks and a smaller sheet. */
  lite?: boolean;
  signal?: AbortSignal;
  /** Spring stiffness (1/s) for the progress smoothing; 0 = draw e as set (the host smooths). Default 0. */
  ease?: number;
  /** Sheet texture anisotropy. Default 1. */
  anisotropy?: number;
  /** Reveal front radius (m): the drawing fades out behind it. Default: never. */
  front?: { value: number };
}

// ---------------------------------------------------------------------------------------------------------------
// Timeline (e). Each set's pieces move inside its window.

const BEAT = {
  ink: [0, 0.12],
  plinth: [0.1, 0.17],
  porch: [0.14, 0.2],
  walls: [0.17, 0.7],
  plates: [0.66, 0.74],
  columns: [0.68, 0.76],
  frames: [0.72, 0.82],
  glass: [0.76, 0.86],
  timber: [0.8, 0.9],
} as const;
/** Geometry moves only inside this range: outside it the shadow map never needs a refresh. */
const MOVING: readonly [number, number] = [BEAT.plinth[0], BEAT.timber[1]];
/** Finished states shown under reduced motion: the inked plan, the walls up, the house complete, the opening pose. */
const SETTLED = [BEAT.ink[1], BEAT.walls[1], BEAT.timber[1], 1];
const DEV = process.env.NODE_ENV !== "production";

/** Masonry sits on the plinth. */
const BASE = PLINTH.y + PLINTH.h / 2;
/** Plan centre the build ripples around. */
const CENTRE = [0, 0] as const;

// Camera keys: e, pitch (deg above horizon), yaw (deg; 0 = camera on +z, 180 = in front), radius, target xyz.
// The last key is the tour's opening pose; Hermite end slopes are zero, so the glide settles into it.
const KEYS: number[][] = (() => {
  const [tx, ty, tz] = OPENING.target;
  const [dx, dy, dz] = [OPENING.pos[0] - tx, OPENING.pos[1] - ty, OPENING.pos[2] - tz];
  const r = Math.hypot(dx, dy, dz);
  const deg = THREE.MathUtils.radToDeg;
  return [
    [0, 84, 196, 27.5, 0, 0, -1.7],
    // The walls-phase keys sit back far enough that the far wall heads stay below the nav and the caption pill.
    [BEAT.ink[1], 80, 191, 28.6, 0, 0.1, -1.6],
    [0.38, 66, 174, 30.8, 0, 0.4, -1.4],
    [0.62, 56, 160, 32.4, 0, 0.6, -1.3],
    [0.86, 48.6, 148.5, 32.4, 0, 0.75, -1.22],
    [1, deg(Math.asin(dy / r)), deg(Math.atan2(dx, dz)), r, tx, ty, tz],
  ];
})();

/** Sheet in plan metres. Drawn so it reads upright from the front (-z): canvas left = +x, canvas top = +z. */
const SHEET = { x1: 18.4, z1: 11.4, w: 36.8, d: 26 };

const COLOR = {
  frameDark: "#2a2b2a",
  oak: "#bd9a74",
  paint: "#f3efe6",
  travertine: "#e6dccb",
  plaster: "#dcd8d0",
  walnut: "#5e4130",
  fascia: "#efe9df",
  cedar: ["#7a4e33", "#8a5b3c", "#6e452d", "#93633f"],
  floor: { stone: "#ddd5c6", tile: "#e7e4dd", wood: "#b9916a" },
};
/** Brick palette (sRGB) and pick weights: creams and buffs with a few blush and terracotta units. */
const BRICKS: [string, number][] = [
  ["#ece3d2", 0.2],
  ["#e5d7bf", 0.18],
  ["#dbc7a6", 0.15],
  ["#e9e5dc", 0.12],
  ["#d2b590", 0.1],
  ["#dcb8a0", 0.1],
  ["#d3a68d", 0.08],
  ["#c58b6e", 0.04],
  ["#b9a48a", 0.03],
];
const LINTEL = "#e9e1d0";

// ---------------------------------------------------------------------------------------------------------------
// Masonry layout from the shared plan: every brick sits on a drawn wall and inside the clay wall's volume.

type V2 = readonly [number, number];
interface Hole {
  /** Along the wall from its start node. */
  a: number;
  b: number;
  /** World heights. */
  sill: number;
  head: number;
  door: boolean;
}
interface BWall {
  run: WallRun;
  a: V2;
  ux: number;
  uz: number;
  L: number;
  t: number;
  /** Bonded corners (perimeter): the runs along x go through on even courses, the runs along z on odd ones. */
  bond: boolean;
  /** Retraction at an end that abuts another wall's face. */
  cut: [number, number];
  open: Hole[];
}

/** Half the thickness of the wall whose centreline the point (x, z) lies on, crossing `w` (0 if free). */
function abut(w: WallRun, x: number, z: number) {
  for (const o of WALLS) {
    if (o === w || o.horizontal === w.horizontal) continue;
    const [along, across] = o.horizontal ? [x, z] : [z, x];
    if (Math.abs(across - o.fixed) < 1e-6 && along > o.from - 1e-6 && along < o.to + 1e-6) return o.t / 2;
  }
  return 0;
}

const WALL_LIST: BWall[] = WALLS.map((w) => {
  const a: V2 = w.horizontal ? [w.from, w.fixed] : [w.fixed, w.from];
  const b: V2 = w.horizontal ? [w.to, w.fixed] : [w.fixed, w.to];
  return {
    run: w,
    a,
    ux: w.horizontal ? 1 : 0,
    uz: w.horizontal ? 0 : 1,
    L: w.to - w.from,
    t: w.t,
    bond: w.ext,
    cut: w.ext ? [0, 0] : [abut(w, ...a), abut(w, ...b)],
    open: w.openings.map((o) => {
      const sill = o.sill ?? 0;
      return { a: o.a - w.from, b: o.b - w.from, sill, head: o.head ?? WALL_H, door: sill < 0.02 };
    }),
  };
});

/** Run of a wall in course c along its length: bonded corners alternate through/stopped, abutting ends retract. */
function extent(w: BWall, c: number): [number, number] {
  if (!w.bond) return [w.cut[0], w.L - w.cut[1]];
  const through = (c % 2 === 0) === w.run.horizontal;
  return through ? [-w.t / 2, w.L + w.t / 2] : [w.t / 2, w.L - w.t / 2];
}
/** Plan extent: the union of both course parities. */
const planExtent = (w: BWall): [number, number] => (w.bond ? [-w.t / 2, w.L + w.t / 2] : [w.cut[0], w.L - w.cut[1]]);

function subtract(runs: [number, number][], a: number, b: number): [number, number][] {
  return runs.flatMap(([r0, r1]): [number, number][] =>
    b <= r0 || a >= r1
      ? [[r0, r1]]
      : ([
          [r0, a],
          [b, r1],
        ] as [number, number][]).filter(([p, q]) => q - p > 0.03),
  );
}

interface Bond {
  /** Unit length incl. joint, nominal course height incl. joint, joint width. */
  unit: number;
  course: number;
  joint: number;
}

interface Brick {
  x: number;
  y: number;
  z: number;
  yaw: number;
  len: number;
  h: number;
  d: number;
  course: number;
  /** 0 brick, 1 lintel, 2 packer under a sill or a lintel bearing. */
  kind: 0 | 1 | 2;
}

const BEARING = 0.24; // lintel bearing past each jamb
const EPS = 1e-4;

/**
 * Lays every wall in running bond. Courses divide the wall height exactly; openings keep their exact sill and head:
 * the course a sill falls in gets a packer up to it, and a lintel sits on the exact head (with packers under its
 * bearings), so the openings match the clay walls'.
 */
function lay(walls: BWall[], bond: Bond, minH: number) {
  const H = WALL_H - BASE;
  const C = Math.max(1, Math.round(H / bond.course));
  const ch = H / C;
  const min = bond.unit * 0.3; // closers shorter than this merge into their neighbour
  const out: Brick[] = [];
  for (const w of walls) {
    const yaw = Math.atan2(-w.uz, w.ux);
    const emit = (p0: number, p1: number, y0: number, y1: number, course: number, kind: Brick["kind"]) => {
      const len = p1 - p0 - bond.joint;
      const h = y1 - y0 - bond.joint;
      if (len < 0.05 || h < minH) return;
      const s = (p0 + p1) / 2;
      out.push({ x: w.a[0] + w.ux * s, y: BASE + (y0 + y1) / 2, z: w.a[1] + w.uz * s, yaw, len, h, d: w.t - bond.joint, course, kind });
    };
    const open = w.open.map((o) => ({ a: o.a, b: o.b, y0: Math.max(0, o.sill - BASE), y1: Math.min(H, o.head - BASE) }));
    // Lintels on the exact heads; neighbours at the same height closer than half a unit become one beam.
    const lintels = open
      .filter((o) => o.y1 < H - EPS)
      .map((o) => {
        const k = Math.floor((o.y1 + EPS) / ch);
        let top = (k + 1) * ch;
        if (top - o.y1 < 0.06 && k + 2 <= C) top += ch;
        return { a: o.a - BEARING, b: o.b + BEARING, oa: o.a, ob: o.b, y0: o.y1, y1: Math.min(top, H) };
      })
      .sort((p, q) => p.a - q.a);
    const beams: typeof lintels = [];
    for (const l of lintels) {
      const last = beams[beams.length - 1];
      if (last && l.a < last.b + bond.unit / 2 && Math.abs(l.y0 - last.y0) < EPS && Math.abs(l.y1 - last.y1) < EPS) {
        last.b = Math.max(last.b, l.b);
        last.ob = l.ob;
        continue;
      }
      if (last && l.a < last.b) {
        const mid = (last.ob + l.oa) / 2;
        last.b = Math.min(last.b, mid);
        l.a = Math.max(l.a, mid);
      }
      beams.push({ ...l });
    }
    for (let c = 0; c < C; c++) {
      const yb = c * ch;
      const yt = yb + ch;
      const [s0, s1] = extent(w, c);
      let runs: [number, number][] = [[s0, s1]];
      const extra: [number, number, number, number, Brick["kind"]][] = [];
      const holes = open.filter((o) => yb < o.y1 - EPS && yt > o.y0 + EPS);
      for (const o of holes) {
        runs = subtract(runs, o.a, o.b);
        if (o.y0 > yb + 0.02) extra.push([o.a, o.b, yb, o.y0, 2]);
      }
      for (const m of beams) {
        const k0 = Math.floor((m.y0 + EPS) / ch);
        const k1 = Math.ceil((m.y1 - EPS) / ch) - 1;
        if (c < k0 || c > k1) continue;
        const a = Math.max(s0, m.a);
        const b = Math.min(s1, m.b);
        runs = subtract(runs, a, b);
        if (c !== k0) continue;
        if (m.y0 > yb + 0.02) {
          let under: [number, number][] = [[a, b]];
          for (const o of holes) under = subtract(under, o.a, o.b);
          for (const [p, q] of under) extra.push([p, q, yb, m.y0, 2]);
        }
        extra.push([a, b, m.y0, m.y1, 1]);
      }
      // Running bond: perpends on a grid from the start node, offset half a unit every other course.
      const phase = c % 2 ? bond.unit / 2 : 0;
      for (const [r0, r1] of runs) {
        const cuts = [r0];
        for (let j = Math.ceil((r0 - phase) / bond.unit) * bond.unit + phase; j < r1 - 1e-6; j += bond.unit) if (j > r0 + 1e-6) cuts.push(j);
        cuts.push(r1);
        if (cuts.length > 2 && cuts[1] - cuts[0] < min) cuts.splice(1, 1);
        if (cuts.length > 2 && cuts[cuts.length - 1] - cuts[cuts.length - 2] < min) cuts.splice(cuts.length - 2, 1);
        for (let i = 0; i < cuts.length - 1; i++) emit(cuts[i], cuts[i + 1], yb, yt, c, 0);
      }
      for (const [p, q, y0, y1, kind] of extra) emit(p, q, y0, y1, c, kind);
    }
  }
  return { list: out, C, ch };
}

// ---------------------------------------------------------------------------------------------------------------
// Geometry

/**
 * Chamfered box, 24 vertices / 44 triangles. Each vertex keeps the normal of the face it belongs to, so the bevels
 * shade as rounded edges (what RoundedBoxGeometry segments = 1 gives with 108 non-indexed triangles).
 */
function chamferBox(w: number, h: number, d: number, r: number): THREE.BufferGeometry {
  const half = [w / 2, h / 2, d / 2];
  const pos: number[] = [];
  const nor: number[] = [];
  const id = new Map<string, number>();
  const signs = [-1, 1];
  for (let k = 0; k < 3; k++)
    for (const sx of signs)
      for (const sy of signs)
        for (const sz of signs) {
          const s = [sx, sy, sz];
          id.set(`${k}${sx}${sy}${sz}`, pos.length / 3);
          for (let j = 0; j < 3; j++) {
            pos.push(s[j] * (j === k ? half[j] : half[j] - r));
            nor.push(j === k ? s[j] : 0);
          }
        }
  const v = (k: number, s: number[]) => id.get(`${k}${s[0]}${s[1]}${s[2]}`)!;
  const index: number[] = [];
  const P = (i: number) => new THREE.Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const tri = (a: number, b: number, c: number) => {
    // Wind counter-clockwise seen from outside (the centroid points outward on a convex solid).
    const pa = P(a);
    const n = P(b).sub(pa).cross(P(c).sub(pa));
    if (n.dot(pa.add(P(b)).add(P(c))) < 0) index.push(a, c, b);
    else index.push(a, b, c);
  };
  const quad = (a: number, b: number, c: number, d2: number) => {
    tri(a, b, c);
    tri(a, c, d2);
  };
  for (let k = 0; k < 3; k++) {
    const [i, j] = [0, 1, 2].filter((x) => x !== k);
    for (const sk of signs) {
      const at = (si: number, sj: number) => {
        const s = [0, 0, 0];
        s[k] = sk;
        s[i] = si;
        s[j] = sj;
        return v(k, s);
      };
      quad(at(1, 1), at(1, -1), at(-1, -1), at(-1, 1)); // face
    }
  }
  for (let l = 0; l < 3; l++) {
    const [i, j] = [0, 1, 2].filter((x) => x !== l);
    for (const si of signs)
      for (const sj of signs) {
        const at = (k: number, sl: number) => {
          const s = [0, 0, 0];
          s[i] = si;
          s[j] = sj;
          s[l] = sl;
          return v(k, s);
        };
        quad(at(i, 1), at(i, -1), at(j, -1), at(j, 1)); // edge bevel
      }
  }
  for (const sx of signs) for (const sy of signs) for (const sz of signs) tri(v(0, [sx, sy, sz]), v(1, [sx, sy, sz]), v(2, [sx, sy, sz])); // corner
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(index);
  return g;
}

// ---------------------------------------------------------------------------------------------------------------
// Shaders

const NOISE = /* glsl */ `
float bHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float bNoise(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(bHash(i), bHash(i + vec3(1, 0, 0)), f.x), mix(bHash(i + vec3(0, 1, 0)), bHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(bHash(i + vec3(0, 0, 1)), bHash(i + vec3(1, 0, 1)), f.x), mix(bHash(i + vec3(0, 1, 1)), bHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

const DITHER_FN = /* glsl */ `
float bBayer(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
float bDither(vec2 p) { return bBayer(p * 0.5) * 0.25 + bBayer(p); }`;

const LAND = "0.72"; // share of a brick's window spent falling; the rest is the settle

const MOTION_VERT = /* glsl */ `
uniform float uP;
uniform float uStretch;
uniform vec2 uLand; // x: release cut, y: progress the pieces released by then are drawn at (at least)
attribute vec3 aSize;
attribute vec4 aAnim; // start e, duration, drop height (m), seed
#ifdef SLIDE
attribute vec3 aDir;
#endif
varying float vFade;
#ifndef DEPTH
varying vec3 vBox;
varying vec3 vHalf;
varying vec3 vLocal;
varying float vSeed;
varying float vLand;
#ifdef PRINT
varying vec3 vWorld;
varying float vUp;
#endif
#endif
float bT() { return clamp(((aAnim.x <= uLand.x ? max(uP, uLand.y) : uP) - aAnim.x) / aAnim.y, 0.0, 1.0); }
mat3 bRot(float f) {
  // Long pieces (lintels, slats, columns) tumble less, so their ends never swing through the wall.
  float a = (1.0 - f) * (1.0 - f) * min(1.0, 0.5 / max(aSize.x, aSize.y));
  vec3 r = (fract(aAnim.w * vec3(12.9898, 78.233, 37.719)) - 0.5) * vec3(0.55, 0.8, 0.55) * a;
  float cx = cos(r.x), sx = sin(r.x), cy = cos(r.y), sy = sin(r.y), cz = cos(r.z), sz = sin(r.z);
  return mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx) * mat3(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0);
}`;

const MOTION_NORMAL = /* glsl */ `
#include <beginnormal_vertex>
#if !defined(SLIDE) && !defined(LOWER)
objectNormal = bRot(min(bT() / ${LAND}, 1.0)) * objectNormal;
#endif
#if defined(PRINT) && !defined(DEPTH)
vUp = objectNormal.y;
#endif`;

const MOTION_BEGIN = /* glsl */ `
#include <begin_vertex>
// Stretch the unit piece to this instance's size by moving each half, which keeps the chamfer radius true.
transformed += sign(transformed) * (aSize - 1.0) * 0.5 * uStretch;
float bt = bT();
vFade = 1.0;
#ifndef DEPTH
vBox = transformed;
vHalf = aSize * 0.5;
vLocal = transformed + aAnim.w * 23.0;
vSeed = aAnim.w;
vLand = 1.0;
#endif
#if defined(SLIDE)
  transformed += aDir * pow(1.0 - bt, 3.0);
  vFade = smoothstep(0.0, 0.6, bt);
#elif defined(LOWER)
  // Crane-like descent with a few millimetres of settle, fading in on the way down.
  float le = smoothstep(0.0, 0.85, bt);
  float ls = bt > 0.85 ? sin((bt - 0.85) / 0.15 * 3.14159) * 0.012 : 0.0;
  transformed.y += aAnim.z * (1.0 - le) - ls;
  vFade = smoothstep(0.0, 0.35, bt);
#else
  // Gravity: y = h (1 - f^2). Then a short squash about the base that recovers without a bounce.
  float bf = min(bt / ${LAND}, 1.0);
  float bs = clamp((bt - ${LAND}) / (1.0 - ${LAND}), 0.0, 1.0);
  float bk = sin(3.14159 * bs) * (1.0 - bs);
  float hy = aSize.y * 0.5;
  transformed.y = (transformed.y + hy) * (1.0 - 0.14 * bk) - hy;
  transformed.xz *= 1.0 + 0.05 * bk;
  transformed = bRot(bf) * transformed * smoothstep(0.0, 0.2, bf);
  transformed.y += aAnim.z * (1.0 - bf * bf);
  #ifndef DEPTH
  vLand = smoothstep(0.85, 1.0, bf);
  #endif
#endif
if (bt <= 0.0) transformed = vec3(0.0); // not yet released: collapsed, nothing rasterised`;

const PRINT_WORLD = /* glsl */ `
#include <project_vertex>
#if defined(PRINT) && !defined(DEPTH)
{
  vec4 pw = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
  pw = instanceMatrix * pw;
  #endif
  vWorld = (modelMatrix * pw).xyz;
}
#endif`;

/** Sheet-to-uv for a world point (sheet drawn upright from the front: u grows toward -x, v toward +z). */
const SHEET_UV = /* glsl */ `vec2 bSheetUv(vec2 xz) { return vec2((${SHEET.x1.toFixed(3)} - xz.x) / ${SHEET.w.toFixed(3)}, 1.0 - (${SHEET.z1.toFixed(3)} - xz.y) / ${SHEET.d.toFixed(3)}); }`;

type Uniform<T> = { value: T };
interface Shared {
  p: Uniform<number>;
  land: Uniform<THREE.Vector2>;
  clay: Uniform<number>;
  clayColor: Uniform<THREE.Color>;
  ink: Uniform<number>;
  sheet: Uniform<THREE.Texture | null>;
}
interface MotionOpts {
  slide?: boolean;
  lower?: boolean;
  dither?: boolean;
  vein?: boolean;
  mortar?: boolean;
  print?: boolean;
  nostretch?: boolean;
  depth?: boolean;
  /** Keeps its finish through the clay flatten. */
  keep?: boolean;
}

/**
 * Patches a lit material (or a depth material with depth = true) for GPU piece motion and the clay flatten. Only what
 * changes the shader's structure is a define; the finish switches are per-material uniforms, so pieces that differ by
 * them alone share one program (each link stalls the GPU process). PRINT is defined wherever `print` is given.
 */
function motion(mat: THREE.Material, u: Shared, o: MotionOpts) {
  const flags: [boolean | undefined, string][] = [
    [o.slide, "SLIDE"],
    [o.lower, "LOWER"],
    [o.dither, "DITHER"],
    [!o.depth && "print" in o, "PRINT"],
    [o.depth, "DEPTH"],
  ];
  const on = flags.filter(([f]) => f).map(([, d]) => d);
  const defines = on.map((d) => `#define ${d}`).join("\n");
  const finish = {
    uStretch: { value: o.nostretch ? 0 : 1 },
    uVein: { value: o.vein ? 1 : 0 },
    uMortar: { value: o.mortar ? 1 : 0 },
    uKeep: { value: o.keep ? 1 : 0 },
    uPrint: { value: o.print ? 1 : 0 },
  };
  mat.onBeforeCompile = (s) => {
    s.uniforms.uP = u.p;
    s.uniforms.uLand = u.land;
    s.uniforms.uStretch = finish.uStretch;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `${defines}\n#include <common>\n${MOTION_VERT}`)
      .replace("#include <beginnormal_vertex>", MOTION_NORMAL)
      .replace("#include <begin_vertex>", MOTION_BEGIN)
      .replace("#include <project_vertex>", PRINT_WORLD);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `${defines}\n#include <common>\nvarying float vFade;\n${DITHER_FN}`)
      .replace("#include <clipping_planes_fragment>", "#include <clipping_planes_fragment>\n#ifdef DITHER\nif (bDither(gl_FragCoord.xy) >= vFade) discard;\n#endif");
    if (o.depth) return;
    s.uniforms.uClay = u.clay;
    s.uniforms.uClayColor = u.clayColor;
    s.uniforms.uInk = u.ink;
    s.uniforms.uSheet = u.sheet;
    Object.assign(s.uniforms, { uVein: finish.uVein, uMortar: finish.uMortar, uKeep: finish.uKeep, uPrint: finish.uPrint });
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uClay;
        uniform vec3 uClayColor;
        uniform float uVein;
        uniform float uMortar;
        uniform float uKeep;
        #define bClay (uClay * (1.0 - uKeep))
        varying vec3 vBox;
        varying vec3 vHalf;
        varying vec3 vLocal;
        varying float vSeed;
        varying float vLand;
        #ifdef PRINT
        uniform sampler2D uSheet;
        uniform float uInk;
        uniform float uPrint;
        varying vec3 vWorld;
        varying float vUp;
        ${SHEET_UV}
        #endif
        ${NOISE}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        {
          float shade = 1.0;
          if (uVein > 0.5) {
          // Travertine and clay body: soft horizontal veins and a scatter of pores, in local metres.
          float bv = bNoise(vLocal * vec3(1.6, 15.0, 1.6)) * 0.65 + bNoise(vLocal * vec3(5.0, 42.0, 5.0)) * 0.35;
          float bp = smoothstep(0.74, 0.9, bNoise(vLocal * vec3(34.0, 52.0, 34.0)));
          shade *= 0.9 + 0.17 * bv - 0.16 * bp;
          }
          if (uMortar > 0.5) {
          // Mortar line: darken toward each face's edges (the second-nearest face plane), plus contact AO at the bed.
          vec3 ed = max(vHalf - abs(vBox), 0.0);
          float lo = min(ed.x, min(ed.y, ed.z));
          float hi = max(ed.x, max(ed.y, ed.z));
          shade *= mix(0.8, 1.0, smoothstep(0.0, 0.02, ed.x + ed.y + ed.z - lo - hi));
          shade *= mix(1.0, 0.72 + 0.28 * smoothstep(0.0, 0.45, vBox.y / max(2.0 * vHalf.y, 0.001) + 0.5), vLand);
          }
          #ifdef PRINT
          // Setting-out: the drawn plan carries on across the slab's top.
          if (uPrint > 0.5 && vUp > 0.5) {
            vec2 suv = bSheetUv(vWorld.xz);
            float ink = clamp(1.0 - dot(texture2D(uSheet, suv).rgb, vec3(0.299, 0.587, 0.114)) / 0.78, 0.0, 1.0);
            float sw = suv.x * 0.58 + (1.0 - suv.y) * 0.42;
            ink *= mix(0.5, 1.0, smoothstep(0.0, 1.0, clamp((uInk * 1.45 - sw) / 0.45, 0.0, 1.0)));
            shade *= 1.0 - 0.7 * ink * (1.0 - uClay);
          }
          #endif
          diffuseColor.rgb = mix(diffuseColor.rgb * shade, uClayColor, bClay);
          #ifdef SLIDE
          diffuseColor.a = mix(diffuseColor.a, 1.0, bClay) * vFade;
          #endif
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        "#include <roughnessmap_fragment>\nroughnessFactor = mix(clamp(roughnessFactor * (0.82 + 0.36 * vSeed), 0.04, 1.0), 0.9, bClay);",
      )
      .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor *= 1.0 - bClay;");
  };
  mat.customProgramCacheKey = () => `bricks-${on.join("-").toLowerCase()}`;
}

// ---------------------------------------------------------------------------------------------------------------
// The plan, drawn from the same walls.

const INK = "38,36,33";

function* drawPlan(cw: number, walls: BWall[]): Generator<string, HTMLCanvasElement> {
  const chH = Math.round((cw * SHEET.d) / SHEET.w);
  const cv = document.createElement("canvas");
  cv.width = cw;
  cv.height = chH;
  // CPU-backed from the start: the per-section reads would demote it on the first one (a 30 ms GPU-to-CPU copy).
  const g = cv.getContext("2d", { alpha: false, willReadFrequently: true })!;
  const k = cw / SHEET.w; // px per metre
  // Line widths, dashes and jitter are in design px at 96 px/m, so the drawing reads the same at any resolution.
  const px = (v: number) => v / 96;
  const rand = rng(11);
  // Plan metres to canvas: a half turn, so the drawing reads upright from the front of the house.
  const M = () => g.setTransform(-k, 0, 0, -k, SHEET.x1 * k, SHEET.z1 * k);
  const P = () => g.setTransform(1, 0, 0, 1, 0, 0);
  const X = (x: number) => (SHEET.x1 - x) * k;
  const Z = (z: number) => (SHEET.z1 - z) * k;
  const fs = (m: number) => Math.round(m * k); // font size in px for a height in metres
  // Recorded canvas commands rasterize on first read; a 1 px read per section keeps each task short.
  const flush = () => void g.getImageData(0, 0, 1, 1);
  const xMin = SHEET.x1 - SHEET.w;
  const zMin = SHEET.z1 - SHEET.d;

  // Paper: warm cotton vellum with fibre and a little edge toning.
  P();
  g.fillStyle = "#efe8da";
  g.fillRect(0, 0, cw, chH);
  const tone = g.createRadialGradient(cw * 0.48, chH * 0.46, cw * 0.08, cw * 0.5, chH * 0.5, cw * 0.72);
  tone.addColorStop(0, "rgba(255,252,244,0.5)");
  tone.addColorStop(0.65, "rgba(236,227,208,0.15)");
  tone.addColorStop(1, "rgba(205,190,162,0.5)");
  g.fillStyle = tone;
  // Full-sheet fills go in halves: one whole fill rasterizes for over 30 ms.
  g.fillRect(0, 0, cw, chH / 2);
  flush();
  yield "paper tone";
  g.fillRect(0, chH / 2, cw, chH / 2);
  flush();
  yield "paper tone";
  // Fibre: specks on a 512 px tile, laid as one pattern fill (thousands of rects would dominate the raster).
  const tile = document.createElement("canvas");
  tile.width = tile.height = 512;
  const tg = tile.getContext("2d")!;
  for (let i = 0; i < 1400; i++) {
    tg.fillStyle = rand() > 0.5 ? `rgba(120,106,84,${0.03 + rand() * 0.05})` : `rgba(255,255,250,${0.05 + rand() * 0.08})`;
    tg.fillRect(rand() * 512, rand() * 512, 1 + rand() * 2.2, 0.8 + rand() * 1.2);
  }
  g.fillStyle = g.createPattern(tile, "repeat")!;
  g.fillRect(0, 0, cw, chH / 2);
  flush();
  yield "paper";
  g.fillRect(0, chH / 2, cw, chH / 2);
  flush();
  yield "paper";

  M();
  g.lineCap = "round";
  g.lineJoin = "round";
  /** Graphite line: slight wobble, overshoot past the ends like a hand-drafted stroke. */
  const line = (x1: number, z1: number, x2: number, z2: number, w = 1.2, a = 0.7, over = 0.1, dash?: number[]) => {
    const L = Math.hypot(x2 - x1, z2 - z1) || 1;
    const ux = (x2 - x1) / L;
    const uz = (z2 - z1) / L;
    const n = Math.max(2, Math.ceil(L / 0.9));
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const t = -over + ((L + 2 * over) * i) / n;
      const j = (rand() - 0.5) * px(0.9);
      const x = x1 + ux * t - uz * j;
      const z = z1 + uz * t + ux * j;
      if (i) g.lineTo(x, z);
      else g.moveTo(x, z);
    }
    g.setLineDash(dash ?? []);
    g.lineWidth = px(w * 1.7);
    g.strokeStyle = `rgba(${INK},${Math.min(1, a * 1.15)})`;
    g.stroke();
  };
  const rect = (x0: number, z0: number, x1: number, z1: number, w = 1, a = 0.5, over = 0.05, dash?: number[]) => {
    line(x0, z0, x1, z0, w, a, over, dash);
    line(x1, z0, x1, z1, w, a, over, dash);
    line(x1, z1, x0, z1, w, a, over, dash);
    line(x0, z1, x0, z0, w, a, over, dash);
  };
  /** Axis-aligned box from its centre and size in plan. */
  const boxAt = (x: number, z: number, sx: number, sz: number, w = 0.9, a = 0.42, dash?: number[]) => rect(x - sx / 2, z - sz / 2, x + sx / 2, z + sz / 2, w, a, 0.03, dash);
  const circle = (x: number, z: number, r: number, w = 1, a = 0.5, dash?: number[]) => {
    g.beginPath();
    g.arc(x, z, r, 0, Math.PI * 2);
    g.setLineDash(dash ?? []);
    g.lineWidth = px(w * 1.7);
    g.strokeStyle = `rgba(${INK},${Math.min(1, a * 1.15)})`;
    g.stroke();
  };
  const text = (s: string, x: number, z: number, size: number, font: string, a = 0.7, align: CanvasTextAlign = "center", sp = 0) => {
    P();
    g.font = `${font.replace("@", `${fs(size)}px`)}`;
    g.textAlign = align;
    g.textBaseline = "middle";
    g.letterSpacing = `${sp}px`;
    g.fillStyle = `rgba(${INK},${a})`;
    g.fillText(s, X(x), Z(z));
    M();
  };
  const SERIF = "italic @ Georgia, 'Times New Roman', serif";
  const CAPS = "500 @ 'Helvetica Neue', Arial, sans-serif";
  const MONO = "500 @ ui-monospace, Menlo, monospace";

  // Light pencil construction: the drafting grid and long overshooting set-out lines.
  // The faint metre grid is ruled, not drawn: one straight path, one stroke.
  g.beginPath();
  for (let x = Math.ceil(xMin); x <= SHEET.x1; x++) {
    g.moveTo(x, zMin + 0.6);
    g.lineTo(x, SHEET.z1 - 0.6);
  }
  for (let z = Math.ceil(zMin); z <= SHEET.z1; z++) {
    g.moveTo(xMin + 0.6, z);
    g.lineTo(SHEET.x1 - 0.6, z);
  }
  g.lineWidth = px(1);
  g.strokeStyle = `rgba(${INK},0.07)`;
  g.stroke();
  flush();
  yield "ruled grid";
  // Structural axes on the wall centrelines, numbered left to right as the sheet reads (from +x), lettered front to back.
  const AX = [6.6, 1.8, -1.8, -6.6];
  const AZ = [-8.6, -1.6, 4.0, 8.6];
  const chain = [px(26), px(6), px(3), px(6)];
  for (const [i, x] of AX.entries()) {
    line(x, -13.0, x, 9.7, 0.8, 0.22, 0, chain);
    circle(x, 10.2, 0.36, 1.2, 0.6);
    text(String(i + 1), x, 10.2, 0.34, SERIF, 0.72);
  }
  for (const [i, z] of AZ.entries()) {
    line(-9.9, z, 9.9, z, 0.8, 0.22, 0, chain);
    circle(10.35, z, 0.36, 1.2, 0.6);
    text("ABCD"[i], 10.35, z, 0.34, SERIF, 0.72);
  }
  line(-15.6, -12.4, 15.6, -12.4, 0.7, 0.12, 0.4);
  line(-15.6, 9.4, 15.6, 9.4, 0.7, 0.12, 0.4);
  flush();
  yield "grid";

  // Site: boundary walls and gates, walk and drive, planting beds, trees.
  const BW = 0.3;
  for (const [x0, x1] of [
    [-11.2, -1.35],
    [0.85, 3.15],
    [6.55, 11.2],
  ])
    rect(x0, -14 - BW / 2, x1, -14 + BW / 2, 1.2, 0.5, 0.05);
  rect(-11.2 - BW / 2, -14, -11.2 + BW / 2, SHEET.z1 - 0.9, 1.2, 0.5, 0.05);
  rect(11.2 - BW / 2, -14, 11.2 + BW / 2, SHEET.z1 - 0.9, 1.2, 0.5, 0.05);
  for (const gx of [-1.35, 0.85, 3.15, 6.55]) boxAt(gx, -14, 0.5, 0.5, 1.2, 0.6);
  boxAt(0, -12.75, 2.4, 2.9, 0.8, 0.35);
  for (let z = -14.2; z < -11.3; z += 0.6) line(-1.2, z, 1.2, z, 0.6, 0.16, 0);
  boxAt(4.85, -11.55, 2.8, 5.2, 0.8, 0.3, [px(10), px(6)]);
  boxAt(-5.1, -9.4, 3.0, 1.0, 0.9, 0.4);
  for (const [x, z, r] of [
    [-10.2, -6.0, 0.95],
    [10.0, -4.6, 1.15],
    [-10.2, 5.0, 0.95],
    [10.0, 8.0, 1.1],
    [-8.2, -12.4, 1.0],
    [8.6, -12.6, 0.9],
  ]) {
    circle(x, z, r, 1.1, 0.42, [px(10), px(7)]);
    line(x - 0.25, z, x + 0.25, z, 1, 0.5, 0);
    line(x, z - 0.25, x, z + 0.25, 1, 0.5, 0);
  }
  flush();
  yield "site";

  // Porch: deck paving, steps, columns, the canopy above dashed.
  const D = PORCH.deck;
  g.save();
  g.beginPath();
  g.rect(D.x - D.w / 2, D.z - D.d / 2, D.w, D.d);
  g.clip();
  for (let x = D.x - D.w / 2; x < D.x + D.w / 2; x += 0.6) line(x, D.z - D.d / 2, x, D.z + D.d / 2, 0.6, 0.16, 0);
  g.restore();
  boxAt(D.x, D.z, D.w, D.d, 1.2, 0.5);
  for (const s of PORCH.steps) boxAt(s.x, s.z, s.w, s.d, 1, 0.5);
  for (const c of PORCH.columns) {
    boxAt(c.x, c.z, PORCH.base.w, PORCH.base.d, 1, 0.5);
    circle(c.x, c.z, 0.14, 1.2, 0.6);
  }
  boxAt(0, -9.95, 7.4, 3.0, 0.8, 0.3, [px(14), px(8)]);
  flush();
  yield "porch";

  // Walls: union outline (stroke wide, then fill over the inner half), hatched poché, overshooting face lines.
  const at = (w: BWall, s: number, n: number): V2 => [w.a[0] + w.ux * s - w.uz * n, w.a[1] + w.uz * s + w.ux * n];
  const CUT = 1.1; // plan cut height above ground
  const pieces = (list: BWall[]) =>
    list.flatMap((w) => {
      let runs: [number, number][] = [planExtent(w)];
      for (const o of w.open) if (o.sill <= CUT && o.head > CUT) runs = subtract(runs, o.a, o.b);
      const h = w.t / 2;
      return runs.map(([s0, s1]) => [at(w, s0, -h), at(w, s1, -h), at(w, s1, h), at(w, s0, h)]);
    });
  const poche = (list: BWall[], fill: string, stroke: number, hatch: number) => {
    const ps = pieces(list);
    const path = () => {
      g.beginPath();
      for (const pts of ps) {
        g.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < 4; i++) g.lineTo(pts[i][0], pts[i][1]);
        g.closePath();
      }
    };
    g.setLineDash([]);
    path();
    g.lineWidth = px(stroke * 3.4);
    g.strokeStyle = `rgba(${INK},0.9)`;
    g.lineJoin = "miter";
    g.stroke();
    g.fillStyle = fill;
    g.fill();
    g.save();
    path();
    g.clip();
    g.beginPath();
    for (let d = -8 - 22; d < 8; d += 0.075) {
      g.moveTo(d, -13);
      g.lineTo(d + 22, 9);
    }
    g.lineWidth = px(1.5);
    g.strokeStyle = `rgba(${INK},${hatch})`;
    g.stroke();
    g.restore();
    g.lineJoin = "round";
    for (const pts of ps) {
      line(pts[0][0], pts[0][1], pts[1][0], pts[1][1], 0.8, 0.35, 0.16);
      line(pts[3][0], pts[3][1], pts[2][0], pts[2][1], 0.8, 0.35, 0.16);
    }
  };
  poche(
    walls.filter((w) => !w.bond),
    "#a79e91",
    1.6,
    0.4,
  );
  flush();
  yield "partitions";
  poche(
    walls.filter((w) => w.bond),
    "#958c7f",
    2.4,
    0.55,
  );
  flush();
  yield "walls";

  // Openings: glazing (frame lines, glass line, mullions), high windows dashed, door leaves and swings.
  for (const w of walls) {
    const [e0, e1] = planExtent(w);
    const mid = at(w, w.L / 2, 0);
    const inward = Math.sign((CENTRE[0] - mid[0]) * -w.uz + (CENTRE[1] - mid[1]) * w.ux) || 1;
    for (const o of w.open) {
      const a = Math.max(o.a, e0);
      const b = Math.min(o.b, e1);
      const seg = (s0: number, n0: number, s1: number, n1: number, wt: number, al: number, dash?: number[]) => {
        const p = at(w, s0, n0);
        const r = at(w, s1, n1);
        line(p[0], p[1], r[0], r[1], wt, al, 0.02, dash);
      };
      if (!(o.sill <= CUT && o.head > CUT)) {
        seg(a, 0, b, 0, 0.9, 0.5, [px(8), px(6)]);
        continue;
      }
      if (o.door) {
        const r = Math.min(1, b - a);
        const hinge = at(w, a, inward * (w.t / 2));
        const leaf = at(w, a, inward * (w.t / 2 + r));
        line(hinge[0], hinge[1], leaf[0], leaf[1], 1.6, 0.75, 0);
        // Quarter swing from the open leaf back to the closed position along the wall.
        const aw = Math.atan2(w.uz, w.ux);
        const al = Math.atan2(leaf[1] - hinge[1], leaf[0] - hinge[0]);
        const sweep = Math.atan2(Math.sin(aw - al), Math.cos(aw - al));
        g.beginPath();
        g.arc(hinge[0], hinge[1], r, al, aw, sweep < 0);
        g.setLineDash([px(5), px(5)]);
        g.lineWidth = px(1.5);
        g.strokeStyle = `rgba(${INK},0.55)`;
        g.stroke();
        continue;
      }
      seg(a, -w.t / 2, b, -w.t / 2, 0.9, 0.55);
      seg(a, w.t / 2, b, w.t / 2, 0.9, 0.55);
      seg(a, -0.03, b, -0.03, 1.1, 0.7);
      seg(a, 0.03, b, 0.03, 1.1, 0.7);
      const n = Math.max(1, Math.round((o.b - o.a) / GLAZING.bay));
      for (let i = 1; i < n; i++) seg(o.a + ((o.b - o.a) * i) / n, -0.09, o.a + ((o.b - o.a) * i) / n, 0.09, 1.4, 0.7);
    }
  }
  flush();
  yield "openings";

  // Furniture and fittings, lightly.
  boxAt(-5.85, -3.15, 1.0, 2.7); // living: sofa, lounge chairs, rug, low table
  boxAt(-4.9, -7.1, 0.86, 0.84);
  boxAt(-3.5, -7.1, 0.86, 0.84);
  boxAt(-4.35, -4.95, 4.0, 4.2, 0.8, 0.22, [px(9), px(6)]);
  boxAt(-4.5, -4.6, 0.7, 1.3);
  boxAt(-4.6, 1.1, 2.0, 1.1); // dining: table and chairs
  for (const [x, z] of [
    [-5.15, -0.1],
    [-4.05, -0.1],
    [-5.15, 2.3],
    [-4.05, 2.3],
    [-5.95, 1.1],
  ])
    boxAt(x, z, 0.46, 0.45, 0.9, 0.34);
  boxAt(-3.2, 8.15, 2.6, 0.6); // kitchen run, rug
  boxAt(-3.22, 6.35, 1.0, 2.6, 0.8, 0.22, [px(9), px(6)]);
  boxAt(5.25, -6.1, 2.1, 2.05); // master: bed, wardrobe
  boxAt(3.35, -8.15, 2.4, 0.6);
  boxAt(5.35, 0.55, 2.0, 1.6); // bed 3
  boxAt(2.95, 0.2, 0.55, 1.5);
  boxAt(5.35, 6.9, 2.0, 1.8); // bed 2
  boxAt(3.05, 3.95, 0.55, 1.6);
  boxAt(0, -6.9, 1.6, 2.2, 0.8, 0.22, [px(9), px(6)]); // foyer and passage runners
  boxAt(0, 5.0, 1.1, 3.4, 0.8, 0.22, [px(9), px(6)]);
  flush();
  yield "furniture";

  // Dimensions: extension lines, 45° ticks, figures beside the line.
  const dim = (x1: number, z1: number, x2: number, z2: number, label: string) => {
    const hor = Math.abs(z2 - z1) < 1e-6;
    line(x1, z1, x2, z2, 0.9, 0.55, 0.22);
    for (const [x, z] of [
      [x1, z1],
      [x2, z2],
    ]) {
      line(x - 0.12, z + 0.12, x + 0.12, z - 0.12, 1.6, 0.7, 0);
      if (hor) line(x, z - 0.25, x, z + 0.25, 0.7, 0.4, 0);
      else line(x - 0.25, z, x + 0.25, z, 0.7, 0.4, 0);
    }
    const mx = (x1 + x2) / 2;
    const mz = (z1 + z2) / 2;
    if (hor) text(label, mx, mz + 0.22, 0.24, MONO, 0.66);
    else {
      P();
      g.save();
      g.translate(X(mx + 0.22), Z(mz));
      g.rotate(-Math.PI / 2);
      g.font = MONO.replace("@", `${fs(0.24)}px`);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = `rgba(${INK},0.66)`;
      g.fillText(label, 0, 0);
      g.restore();
      M();
    }
  };
  const EX = 6.6 + T_EXT / 2;
  const EZ = 8.6 + T_EXT / 2;
  const f2 = (v: number) => v.toFixed(2);
  const ax = [...AX].sort((p, q) => p - q);
  for (let i = 0; i < ax.length - 1; i++) dim(ax[i], 9.3, ax[i + 1], 9.3, f2(ax[i + 1] - ax[i]));
  dim(-EX, -13.2, EX, -13.2, f2(2 * EX));
  for (let i = 0; i < AZ.length - 1; i++) dim(-8.2, AZ[i], -8.2, AZ[i + 1], f2(AZ[i + 1] - AZ[i]));
  dim(-8.9, -EZ, -8.9, EZ, f2(2 * EZ));
  flush();
  yield "dims";

  // Room names and areas from the floor plates, north point, notes, border and title block.
  for (const f of FLOORS) {
    text(f.label.toUpperCase(), f.x, f.z + 0.18, f.d > 3 ? 0.3 : 0.24, SERIF, 0.66);
    text(`${Math.round(f.w * f.d)} m²`, f.x, f.z - 0.2, 0.17, MONO, 0.5);
  }
  text("PORCH", 0, -10.25, 0.26, SERIF, 0.6);
  text(`+${FLOOR.toFixed(2)}`, -0.9, -7.6, 0.16, MONO, 0.5);
  text("±0.00", 2.0, -12.75, 0.16, MONO, 0.5);
  const NX = -15.6;
  const NZ = 8.2;
  circle(NX, NZ, 0.7, 1.2, 0.6);
  line(NX, NZ - 0.55, NX, NZ + 0.9, 1.4, 0.75, 0);
  g.beginPath();
  g.moveTo(NX, NZ + 0.9);
  g.lineTo(NX + 0.22, NZ + 0.3);
  g.lineTo(NX, NZ + 0.42);
  g.closePath();
  g.fillStyle = `rgba(${INK},0.7)`;
  g.fill();
  text("N", NX, NZ + 1.25, 0.3, SERIF, 0.7);
  text("GENERAL NOTES", 17.4, 10.4, 0.2, CAPS, 0.6, "left", fs(0.04));
  [
    "1. ALL DIMENSIONS IN METRES. DO NOT SCALE.",
    `2. LOADBEARING MASONRY ${T_EXT * 1000}, PARTITIONS 160.`,
    "3. CLAY UNITS 480 × 160, STRETCHER BOND.",
    `4. WALL HEAD +${WALL_H.toFixed(2)}, ONE STOREY.`,
  ].forEach((s, i) => text(s, 17.4, 9.95 - i * 0.34, 0.15, MONO, 0.48, "left"));
  g.setLineDash([]);
  g.lineWidth = px(2.2);
  g.strokeStyle = `rgba(${INK},0.5)`;
  g.strokeRect(xMin + 0.5, zMin + 0.5, SHEET.w - 1, SHEET.d - 1);
  g.lineWidth = px(1);
  g.strokeRect(xMin + 0.62, zMin + 0.62, SHEET.w - 1.24, SHEET.d - 1.24);
  const TB = { x0: -9.6, z0: -11.6, x1: xMin + 0.85, z1: zMin + 0.85 };
  rect(TB.x0, TB.z0, TB.x1, TB.z1, 1.4, 0.6, 0);
  line(TB.x0, TB.z0 - 0.8, TB.x1, TB.z0 - 0.8, 1, 0.5, 0);
  line(TB.x0 - 4.6, TB.z0 - 0.8, TB.x0 - 4.6, TB.z1, 1, 0.5, 0);
  text("CRESTION LABS  ·  CASA VERDANT", TB.x0 - 0.3, TB.z0 - 0.42, 0.3, "600 @ Georgia, serif", 0.78, "left", fs(0.02));
  text("GROUND FLOOR PLAN", TB.x0 - 0.3, TB.z0 - 1.15, 0.2, CAPS, 0.66, "left", fs(0.03));
  text("SHEET A-101   1:100", TB.x0 - 0.3, TB.z0 - 1.5, 0.17, MONO, 0.55, "left");
  text("REV 05", TB.x0 - 4.9, TB.z0 - 1.15, 0.17, MONO, 0.55, "left");
  text("12 · 2026", TB.x0 - 4.9, TB.z0 - 1.5, 0.17, MONO, 0.55, "left");
  // Graphite smudges where a hand has rested.
  P();
  for (const [x, z, r] of [
    [3, -13.6, 2.4],
    [-13.5, 6.8, 1.8],
    [14.4, -4.6, 2],
  ]) {
    const s = g.createRadialGradient(X(x), Z(z), 2, X(x), Z(z), r * k);
    s.addColorStop(0, "rgba(60,56,50,0.06)");
    s.addColorStop(1, "rgba(60,56,50,0)");
    g.fillStyle = s;
    g.fillRect(X(x + r), Z(z + r), 2 * r * k, 2 * r * k);
  }
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// Layer

const smooth01 = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Catmull-Rom through non-uniform keys (zero slope at the ends, so the camera settles). */
function track(keys: number[][], ch: number, p: number) {
  const n = keys.length;
  let i = 0;
  while (i < n - 2 && p > keys[i + 1][0]) i++;
  const [t0, t1] = [keys[i][0], keys[i + 1][0]];
  const slope = (j: number) => (j <= 0 || j >= n - 1 ? 0 : (keys[j + 1][ch] - keys[j - 1][ch]) / (keys[j + 1][0] - keys[j - 1][0]));
  const h = t1 - t0;
  const t = Math.min(1, Math.max(0, (p - t0) / h));
  const t2 = t * t;
  const t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * keys[i][ch] + (t3 - 2 * t2 + t) * h * slope(i) + (-2 * t3 + 3 * t2) * keys[i + 1][ch] + (t3 - t2) * h * slope(i + 1);
}

let sliceAt = 0;
const slices: [string, number][] = [];
/** Dev: records the synchronous stretch since the last yield (the build must never block for long). */
const slice = (label: string) => {
  const now = performance.now();
  if (DEV && sliceAt) slices.push([label, Math.round(now - sliceAt)]);
  sliceAt = now;
};
const yieldTask = (label = "") =>
  new Promise<void>((resolve) => {
    slice(label);
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      sliceAt = performance.now();
      resolve();
    };
    ch.port2.postMessage(0);
  });

/** One instanced piece: centre, yaw, size, release window and drop, colour, slide offset (local). */
interface Piece {
  x: number;
  y: number;
  z: number;
  yaw?: number;
  s: readonly [number, number, number];
  start: number;
  dur: number;
  drop?: number;
  color: THREE.Color;
  dir?: readonly [number, number, number];
}

/** Release order round the house, 0..1 from the back left. */
const around = (x: number, z: number) => (Math.atan2(z - CENTRE[1], x - CENTRE[0]) / (2 * Math.PI) + 1.37) % 1;

/**
 * Creates the brick layer (async: the plan sheet is drawn in short slices), or null if the signal aborts first.
 * Lights, background and the render loop belong to the host scene.
 */
export async function createBrickLayer(opts: BrickLayerOptions = {}): Promise<BrickLayer | null> {
  const { lite = false, signal, ease = 0 } = opts;
  sliceAt = performance.now();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  let bmp: ImageBitmap | null = null;
  const group = new THREE.Group();
  group.name = "bricks";
  const free = () => {
    group.removeFromParent();
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
    bmp?.close();
  };
  const keepG = <T extends THREE.BufferGeometry>(g: T) => (geos.push(g), g);
  const keepM = <T extends THREE.Material>(m: T) => (mats.push(m), m);

  // Masonry layout.
  const bond: Bond = lite ? { unit: 0.66, course: 0.25, joint: 0.016 } : { unit: 0.48, course: 0.16, joint: 0.012 };
  const chamfer = lite ? 0.02 : 0.016;
  // Thinner packers than the chamfer allows are left out: a slit the lintel's bed covers by eye.
  const { list: masonry, C } = lay(WALL_LIST, bond, 2 * chamfer + 0.004);
  await yieldTask("layout");
  if (signal?.aborted) return null;

  // The sheet: draw in slices, yielding between them so no task runs long.
  let t0 = performance.now();
  const plan = drawPlan(lite ? 1600 : 2560, WALL_LIST);
  let step = plan.next();
  while (!step.done) {
    if (performance.now() - t0 > 12) {
      await yieldTask(`plan ${step.value}`);
      if (signal?.aborted) return null;
      t0 = performance.now();
    }
    step = plan.next();
  }
  bmp = await createImageBitmap(step.value, { imageOrientation: "flipY", premultiplyAlpha: "none" });
  sliceAt = performance.now();
  if (signal?.aborted) {
    free();
    return null;
  }
  const sheetTex = new THREE.Texture(bmp);
  textures.push(sheetTex);
  sheetTex.flipY = false;
  sheetTex.needsUpdate = true;
  sheetTex.colorSpace = THREE.SRGBColorSpace;
  sheetTex.anisotropy = opts.anisotropy ?? 1;

  const u: Shared = {
    p: { value: 0 },
    land: { value: new THREE.Vector2(-1, 0) },
    clay: { value: 0 },
    clayColor: { value: new THREE.Color(CLAY) },
    ink: { value: 0 },
    sheet: { value: sheetTex },
  };
  const rand = rng(2026);
  const m4 = new THREE.Matrix4();
  const col = (hex: string) => new THREE.Color(hex);

  // Paper sheet with the ink-in sweep. It stays drawn under the clay house (the house never stands alone on the table)
  // and gives way to the garden as the reveal front passes: blended, no depth write, so the ground shows through.
  const paper = keepM(new THREE.MeshStandardMaterial({ map: sheetTex, roughness: 0.92, transparent: true, depthWrite: false }));
  const front = opts.front ?? { value: -1e5 };
  paper.onBeforeCompile = (s) => {
    s.uniforms.uInk = u.ink;
    s.uniforms.uFront = front;
    s.uniforms.uPaper = { value: new THREE.Color("#efe8da") };
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vSheetW;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvSheetW = (modelMatrix * vec4(transformed, 1.0)).xz;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uInk;\nuniform float uFront;\nuniform vec3 uPaper;\nvarying vec2 vSheetW;\n${CLAY_R_FN}`)
      .replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        // Ink-in: a diagonal sweep takes every line from light pencil to full ink.
        float sw = vMapUv.x * 0.58 + (1.0 - vMapUv.y) * 0.42;
        float rev = smoothstep(0.0, 1.0, clamp((uInk * 1.45 - sw) / 0.45, 0.0, 1.0));
        diffuseColor.rgb = mix(uPaper, diffuseColor.rgb, mix(0.5, 1.0, rev));
        // A pool of light on the drawing round the house, falling off toward the sheet's edges.
        vec2 dc = (vMapUv - vec2(${(SHEET.x1 / SHEET.w).toFixed(4)}, ${(1 - (SHEET.z1 + 1.7) / SHEET.d).toFixed(4)})) * vec2(${SHEET.w.toFixed(2)}, ${SHEET.d.toFixed(2)});
        diffuseColor.rgb *= mix(0.8, 1.0, smoothstep(26.0, 8.0, length(dc)));
        diffuseColor.a *= smoothstep(uFront - ${BAND.toFixed(1)}, uFront, clayR(vSheetW));`,
      );
  };
  paper.customProgramCacheKey = () => "bricks-paper";
  const sheetGeo = keepG(new THREE.PlaneGeometry(SHEET.w, SHEET.d));
  sheetGeo.rotateZ(Math.PI).rotateX(-Math.PI / 2);
  const sheet = new THREE.Mesh(sheetGeo, paper);
  sheet.position.set(SHEET.x1 - SHEET.w / 2, 0.004, SHEET.z1 - SHEET.d / 2);
  sheet.receiveShadow = true;
  group.add(sheet);

  const casters: THREE.Mesh[] = [];
  /** One instanced set: geometry, its lit and depth materials, per-instance size/anim/colour (and slide offset). */
  const instanced = (geo: THREE.BufferGeometry, mat: THREE.Material, list: Piece[], o: MotionOpts & { cast?: boolean } = {}) => {
    keepG(geo);
    motion(keepM(mat), u, o);
    const n = list.length;
    const size = new Float32Array(n * 3);
    const anim = new Float32Array(n * 4);
    const dir = o.slide ? new Float32Array(n * 3) : null;
    const mesh = new THREE.InstancedMesh(geo, mat, n);
    list.forEach((q, i) => {
      size.set(q.s, i * 3);
      anim.set([q.start, q.dur, q.drop ?? 0, rand()], i * 4);
      if (dir && q.dir) dir.set(q.dir, i * 3);
      mesh.setMatrixAt(i, m4.makeRotationY(q.yaw ?? 0).setPosition(q.x, q.y, q.z));
      mesh.setColorAt(i, q.color);
    });
    geo.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 3));
    geo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(anim, 4));
    if (dir) geo.setAttribute("aDir", new THREE.InstancedBufferAttribute(dir, 3));
    mesh.frustumCulled = false; // falling pieces leave any static bounds
    mesh.receiveShadow = true;
    if (o.cast !== false) {
      mesh.castShadow = true;
      const depth = keepM(new THREE.MeshDepthMaterial());
      motion(depth, u, { ...o, depth: true });
      mesh.customDepthMaterial = depth;
      casters.push(mesh);
    }
    group.add(mesh);
    return { mesh, anim };
  };

  // Masonry: courses climb through the walls beat, each rippling round the plan.
  const brickDur = 0.03;
  const ripple = 0.03;
  const [w0, w1] = BEAT.walls;
  const weights = BRICKS.reduce((a, [, w]) => a + w, 0);
  const palette = BRICKS.map(([hex, w]) => [col(hex), w / weights] as const);
  const pick = () => {
    let r = rand();
    for (const [c, w] of palette) if ((r -= w) <= 0) return c;
    return palette[0][0];
  };
  const lintelColor = col(LINTEL);
  const bricks = instanced(
    chamferBox(1, 1, 1, chamfer),
    new THREE.MeshStandardMaterial({ roughness: 0.8, metalness: 0 }),
    masonry.map((b) => {
      const when = w0 + (Math.min(b.course, C - 1) / Math.max(1, C - 1)) * (w1 - w0 - brickDur - ripple) + around(b.x, b.z) * ripple;
      const start = Math.max(w0, Math.min(w1 - brickDur, when + (rand() - 0.5) * brickDur * 0.3));
      const tone = (b.kind ? lintelColor : pick()).clone().multiplyScalar((b.kind ? 1.0 : 0.95 + rand() * 0.08) * (0.985 + 0.015 * Math.sin(b.course * 1.7)));
      return { x: b.x, y: b.y, z: b.z, yaw: b.yaw, s: [b.len, b.h, b.d] as const, start, dur: brickDur, drop: 1.6 + rand() * 1.2, color: tone };
    }),
    { vein: true, mortar: true },
  );
  // Laid count: end times sorted, for a binary search (every masonry unit shares one duration).
  const ends = new Float32Array(masonry.length);
  for (let i = 0; i < masonry.length; i++) ends[i] = bricks.anim[i * 4] + bricks.anim[i * 4 + 1];
  ends.sort();
  await yieldTask("bricks");
  if (signal?.aborted) {
    free();
    return null;
  }

  // Slabs lower into place: the plinth (the drawing carries on across its top), porch deck and steps, column bases, floor plates.
  const slab = (b: Block, beat: readonly [number, number], t: number, drop: number, color: THREE.Color): Piece => ({
    x: b.x,
    y: b.y,
    z: b.z,
    s: [b.w, b.h, b.d],
    start: beat[0] + t * (beat[1] - beat[0] - 0.05),
    dur: 0.05,
    drop,
    color,
  });
  instanced(chamferBox(1, 1, 1, 0.02), new THREE.MeshStandardMaterial({ roughness: 0.62 }), [slab(PLINTH, BEAT.plinth, 0, 5, col(COLOR.travertine))], {
    lower: true,
    dither: true,
    vein: true,
    print: true,
    keep: true,
  });
  const slabs: Piece[] = [
    slab(PORCH.deck, BEAT.porch, 0, 3, col(COLOR.travertine)),
    ...PORCH.steps.map((s, i) => slab(s, BEAT.porch, 0.4 + i * 0.3, 2.5, col(COLOR.travertine))),
    ...PORCH.columns.map((c, i) => slab({ ...PORCH.base, x: c.x, z: c.z }, BEAT.porch, 0.6 + i * 0.4, 2, col(COLOR.travertine))),
    ...FLOORS.map((f) => slab({ w: f.w, h: PLATE_H, d: f.d, x: f.x, y: PLATE_Y, z: f.z }, BEAT.plates, around(f.x, f.z), 2.5, col(COLOR.floor[f.finish]))),
  ];
  // print: false still carries the print code, so the slabs share the plinth's program.
  instanced(chamferBox(1, 1, 1, 0.012), new THREE.MeshStandardMaterial({ roughness: 0.6 }), slabs, { lower: true, dither: true, vein: true, print: false, keep: true });

  // Frames, mullions, transoms, sills and door linings slide along each opening, as world.ts builds them; glass follows.
  const frames: Piece[] = [];
  const panes: Piece[] = [];
  const G = GLAZING;
  for (const w of WALL_LIST) {
    const run = w.run;
    const out = Math.sign(run.fixed) || 1;
    const t = run.t;
    for (const o of run.openings) {
      const sill = o.sill ?? 0;
      const head = o.head ?? WALL_H;
      const gw = o.b - o.a;
      const gh = head - sill;
      const mid = (o.a + o.b) / 2;
      const order = around(run.horizontal ? mid : run.fixed, run.horizontal ? run.fixed : mid);
      const fStart = BEAT.frames[0] + order * (BEAT.frames[1] - BEAT.frames[0] - 0.03);
      const add = (list: Piece[], along: number, across: number, y: number, len: number, h: number, depth: number, color: THREE.Color, start: number, dur: number) =>
        list.push({
          x: run.horizontal ? along : run.fixed + across,
          y,
          z: run.horizontal ? run.fixed + across : along,
          yaw: run.horizontal ? 0 : -Math.PI / 2,
          s: [len, h, depth],
          start,
          dur,
          color,
          dir: [(rand() < 0.5 ? -1 : 1) * Math.min(1.2, gw * 0.9), 0, 0],
        });
      const frame = (along: number, across: number, y: number, len: number, h: number, depth: number, hex: string) =>
        add(frames, along, across, y, len, h, depth, col(hex), fStart + rand() * 0.01, 0.03);
      if (sill < 0.02) {
        if (run.ext) {
          const fz = out * (t / 2 - G.depth / 2 - G.inset);
          for (const j of [o.a + 0.03, o.b - 0.03]) frame(j, fz, head / 2, 0.06, head, G.depth, COLOR.oak);
          frame(mid, fz, head - 0.03, gw, 0.06, G.depth, COLOR.oak);
        } else {
          for (const j of [o.a + 0.015, o.b - 0.015]) frame(j, 0, FLOOR + (head - FLOOR) / 2, 0.03, head - FLOOR, t + 0.01, COLOR.oak);
          frame(mid, 0, head - 0.015, gw, 0.03, t + 0.01, COLOR.oak);
          for (const side of [-1, 1]) {
            for (const j of [o.a - 0.035, o.b + 0.035]) frame(j, side * (t / 2 + 0.009), FLOOR + (head - FLOOR + 0.035) / 2, 0.07, head - FLOOR + 0.035, 0.018, COLOR.paint);
            frame(mid, side * (t / 2 + 0.009), head + 0.035, gw + 0.14, 0.07, 0.018, COLOR.paint);
          }
        }
        continue;
      }
      if (gh <= 0.2) continue;
      const fw = G.frame;
      const fz = out * (t / 2 - G.depth / 2 - G.inset);
      for (const y of [sill + fw / 2, head - fw / 2]) frame(mid, fz, y, gw, fw, G.depth, COLOR.frameDark);
      for (const j of [o.a + fw / 2, o.b - fw / 2]) frame(j, fz, sill + gh / 2, fw, gh, G.depth, COLOR.frameDark);
      const n = Math.max(1, Math.round(gw / G.bay));
      for (let i = 1; i < n; i++) frame(o.a + (gw * i) / n, fz, sill + gh / 2, G.mullion, gh - fw * 2, G.mullionDepth, COLOR.frameDark);
      if (gh > G.transomOver) frame(mid, fz, Math.max(FLOOR + 2.35, head - 0.75), gw - fw * 2, G.mullion, G.mullionDepth, COLOR.frameDark);
      if (sill > FLOOR + 0.1) {
        frame(mid, out * (t / 2 + 0.02 - 0.08 + 0.04), sill - 0.02, gw + 0.1, 0.04, 0.16, COLOR.travertine);
        frame(mid, -out * (t / 2 - 0.055), sill + 0.015, gw + 0.06, 0.03, 0.15, COLOR.travertine);
      }
      const gStart = BEAT.glass[0] + order * (BEAT.glass[1] - BEAT.glass[0] - 0.035);
      add(panes, mid, fz, sill + gh / 2, gw - fw * 2, gh - fw * 2, 0.012, col("#6d8486"), gStart, 0.035);
    }
  }
  instanced(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ roughness: 0.48, metalness: 0.3 }), frames, { slide: true, dither: true, keep: true });
  const glassMat = new THREE.MeshPhysicalMaterial({ roughness: 0.04, metalness: 0.1, transparent: true, opacity: 0.5, envMapIntensity: 1.8, depthWrite: false });
  const glass = instanced(new THREE.BoxGeometry(1, 1, 1), glassMat, panes, { slide: true, cast: false, keep: true });
  glass.mesh.renderOrder = 2;

  // Timber and stone pieces drop in last: the cedar screen, the open front door, the entry piers, the fascia.
  const [tb0, tb1] = BEAT.timber;
  const timber: Piece[] = [];
  const cedar = COLOR.cedar.map(col);
  for (let i = 0; i < SCREEN.count; i++)
    timber.push({ x: SCREEN.x0 + i * SCREEN.pitch, y: SCREEN.y, z: SCREEN.z, s: [SCREEN.w, SCREEN.h, SCREEN.d], start: tb0 + (i / SCREEN.count) * 0.05, dur: 0.025, drop: 2.6 + rand(), color: cedar[Math.floor(rand() * cedar.length)] });
  timber.push({ x: DOOR.x, y: DOOR.y, z: DOOR.z, s: [DOOR.w, DOOR.h, DOOR.d], start: tb0 + 0.02, dur: 0.03, drop: 2.4, color: col(COLOR.walnut) });
  PIERS.forEach((p, i) => timber.push({ x: p.x, y: p.y, z: p.z, s: [p.w, p.h, p.d], start: tb0 + 0.03 + i * 0.012, dur: 0.03, drop: 2.8, color: col(COLOR.travertine) }));
  timber.push({ x: FASCIA.x, y: FASCIA.y, z: FASCIA.z, s: [FASCIA.w, FASCIA.h, FASCIA.d], start: tb1 - 0.03, dur: 0.03, drop: 2.2, color: col(COLOR.fascia) });
  instanced(chamferBox(1, 1, 1, 0.008), new THREE.MeshStandardMaterial({ roughness: 0.66 }), timber, { keep: true });

  // Turned porch columns, the same profile as the clay world's.
  const colGeo = lathe(spline(PORCH.profile, 24), lite ? 18 : 32);
  const colH = PORCH.profile[PORCH.profile.length - 1][1];
  colGeo.translate(0, -colH / 2, 0);
  instanced(
    colGeo,
    new THREE.MeshStandardMaterial({ roughness: 0.85 }),
    PORCH.columns.map((c, i) => ({ x: c.x, y: PORCH.columnY + colH / 2, z: c.z, s: [0.4, colH, 0.4] as const, start: BEAT.columns[0] + i * 0.03, dur: 0.035, drop: 3, color: col(COLOR.plaster) })),
    { nostretch: true },
  );
  if (opts.scene) opts.scene.add(group);

  // ---- state
  let target = 0;
  let shown = 0;
  let vel = 0;
  let snap = true;
  let changed = true; // something besides progress changed (land, clay): draw
  let shadowOwed = true;
  let frame = 0;
  let lastShadow = -2;
  const apply = (e: number) => {
    u.p.value = e;
    u.ink.value = smooth01(BEAT.ink[0], BEAT.ink[1], e);
  };
  apply(0);

  const pos = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  const pose = (e: number, aspect: number, camera: THREE.PerspectiveCamera) => {
    camera.fov = fov(aspect);
    camera.aspect = aspect;
    if (e >= 1) {
      const o = openingPose(aspect);
      pos.fromArray(o.pos);
      tgt.fromArray(o.target);
    } else {
      const pitch = THREE.MathUtils.degToRad(track(KEYS, 1, e));
      const yaw = THREE.MathUtils.degToRad(track(KEYS, 2, e));
      const r = track(KEYS, 3, e) * fit(aspect);
      tgt.set(track(KEYS, 4, e), track(KEYS, 5, e), track(KEYS, 6, e));
      pos.set(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).multiplyScalar(r).add(tgt);
    }
    camera.position.copy(pos);
    camera.lookAt(tgt);
    camera.updateProjectionMatrix(); // the caller frames the view clear of the copy (setViewOffset) after this
  };

  if (DEV)
    console.info(
      `[bricks] ${masonry.length} units (${C} courses), ${frames.length} frame bars, ${panes.length} panes, ${timber.length} timber, ${slabs.length + 1} slabs; ${((masonry.length * 44 + (frames.length + panes.length) * 12) / 1000).toFixed(0)}k tris; longest build slices ${JSON.stringify([...slices].sort((a, b) => b[1] - a[1]).slice(0, 4))}`,
    );

  const meshes = group.children as THREE.Mesh[];
  return {
    group,
    sheet,
    casters,
    warm: [[sheet], [bricks.mesh], meshes.filter((m) => m !== sheet && m !== bricks.mesh)],
    textures,
    total: masonry.length,
    get progress() {
      return shown;
    },
    setProgress(e, reduced = false) {
      e = Math.min(1, Math.max(0, e));
      if (reduced) {
        target = SETTLED.find((b) => e < b) ?? 1;
        snap = true;
      } else target = e;
    },
    land(cut, at) {
      u.land.value.set(cut, at);
      changed = shadowOwed = true;
    },
    laid(e) {
      // Same rule as bT() in the shader: a unit counts once max-or-plain progress passes its end.
      const { x: cut, y: at } = u.land.value;
      const p = Math.max(e, Math.min(at, cut + brickDur));
      let lo = 0;
      let hi = ends.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ends[mid] <= p) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    },
    update(dt) {
      frame++;
      let next = shown;
      if (snap || ease <= 0) {
        next = target;
        vel = 0;
        snap = false;
      } else if (next !== target || vel !== 0) {
        // Critically damped spring: no overshoot, and the velocity stays continuous when the target moves.
        const x = shown - target;
        const c = vel + ease * x;
        const d = Math.exp(-ease * dt);
        next = target + (x + c * dt) * d;
        vel = (vel - ease * c * dt) * d;
        if (Math.abs(next - target) < 1e-5 && Math.abs(vel) < 1e-4) {
          next = target;
          vel = 0;
        }
        next = Math.min(1, Math.max(0, next));
      }
      let out: 0 | 1 | 2 = 0;
      if (next !== shown) {
        if (Math.max(next, shown) > MOVING[0] && Math.min(next, shown) < MOVING[1]) shadowOwed = true;
        shown = next;
        apply(shown);
        out = 1;
      }
      if (changed) {
        changed = false;
        out = 1;
      }
      // Pieces in flight refresh the shadow map at most every other frame; one more once they stop.
      if (shadowOwed && frame - lastShadow >= 2) {
        shadowOwed = false;
        lastShadow = frame;
        return 2;
      }
      return out;
    },
    setClay(k) {
      k = Math.min(1, Math.max(0, k));
      if (k === u.clay.value) return;
      u.clay.value = k;
      // The panes ease to the clay world's glass (materials.ts glass), which takes over on the hand-off frame.
      glassMat.opacity = THREE.MathUtils.lerp(0.5, 0.22, k);
      glassMat.envMapIntensity = THREE.MathUtils.lerp(1.8, 2.4, k);
      glassMat.metalness = THREE.MathUtils.lerp(0.1, 0.3, k);
      changed = true;
    },
    pose,
    dispose: free,
  };
}
