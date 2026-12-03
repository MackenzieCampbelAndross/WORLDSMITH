// Brick-build hero engine. One villa footprint, defined in metres, is drawn as a hand-drafted plan on the sheet
// and laid as running-bond masonry that rains down course by course. All brick motion runs in the vertex shader
// off a single progress uniform, so a frame is a pure function of p and scrubbing back reverses cleanly.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { createStage, type Quality } from "./stage";

export interface BricksPose {
  position: [number, number, number];
  target: [number, number, number];
  fov: number;
}

export interface BricksEngine {
  /** p in [0, 1]. The engine eases toward it each frame; instant jumps there (reduced motion). */
  setProgress: (p: number, instant?: boolean) => void;
  /** Camera at p = 1 for the current aspect, to line up the photoreal frames the hero dissolves to. */
  finalPose: () => BricksPose;
  /** p range over which the hero should dissolve to the photoreal frames (the build is complete and still). */
  dissolve: readonly [number, number];
  /** Bricks released at or before p `cut` are drawn at progress max(p, `at`): lands the ones mid-fall when the intro stops. */
  land: (cut: number, at: number) => void;
  /** Number of bricks, and how many have landed by p (landing included). */
  total: number;
  laid: (p: number) => number;
  /** Holds the stage's quality ladder (no rung change, so no drawing-buffer resize) while on: hold through the intro. */
  hold: (on: boolean) => void;
  dispose: () => void;
}

export interface BricksOptions {
  container: HTMLElement;
  /** Mobile/coarse pointer: bigger, fewer bricks, smaller sheet texture, no shadows. */
  lite?: boolean;
  signal?: AbortSignal;
  /** First frame is on screen. */
  onReady?: () => void;
}

// ---------------------------------------------------------------------------------------------------------------
// The house, in metres. x runs along the front, z toward the viewer (front = +z), y up. Openings are measured along
// the wall from its start node (a..b) and in height from the storey floor (y0..y1).

type V2 = readonly [number, number];
type Kind = "glass" | "window" | "door" | "slats";
interface Opening {
  a: number;
  b: number;
  y0: number;
  y1: number;
  kind: Kind;
}
interface Wall {
  a: V2;
  b: V2;
  t: number;
  open: Opening[];
  /** Bonded corner at the start / end: the two walls take turns running through, course by course. */
  bond: [boolean, boolean];
  /** Retraction at an end that abuts another wall's face. */
  cut: [number, number];
}
interface Storey {
  base: number;
  height: number;
  walls: Wall[];
  /** Plan centre the build ripples around. */
  centre: V2;
}

const EXT = 0.3;
const INT = 0.18;
const op = (a: number, b: number, y0: number, y1: number, kind: Kind): Opening => ({ a, b, y0, y1, kind });
const wall = (a: V2, b: V2, t: number, open: Opening[] = [], cut: [number, number] = [0, 0]): Wall => ({ a, b, t, open, bond: [false, false], cut });
/** Walls along a polyline; consecutive walls share bonded corners. */
function chain(nodes: V2[], t: number, open: Opening[][], closed: boolean, cut: [number, number] = [0, 0]): Wall[] {
  const n = closed ? nodes.length : nodes.length - 1;
  return Array.from({ length: n }, (_, i) => ({
    a: nodes[i],
    b: nodes[(i + 1) % nodes.length],
    t,
    open: open[i] ?? [],
    bond: [closed || i > 0, closed || i < n - 1],
    cut: [!closed && i === 0 ? cut[0] : 0, !closed && i === n - 1 ? cut[1] : 0],
  }));
}

const GF_H = 3.04;
const PLATE: [number, number] = [GF_H, GF_H + 0.36];
const UF_H = 2.72;
const ROOF: [number, number] = [PLATE[1] + UF_H, PLATE[1] + UF_H + 0.38];
const POOL_H = 0.64;

const GROUND: Storey = {
  base: 0,
  height: GF_H,
  centre: [-0.5, -0.2],
  walls: [
    // Travertine service block on the left, glazed living room wrapping the front-right corner under the cantilever.
    ...chain(
      [
        [-6.5, -4],
        [5.5, -4],
        [5.5, 1.5],
        [-2, 1.5],
        [-2, 3.5],
        [-6.5, 3.5],
      ],
      EXT,
      [
        [op(1.9, 2.9, 0, 2.24, "glass"), op(6.3, 8.9, 0.96, 2.24, "window"), op(10.5, 11.2, 1.44, 2.24, "window")],
        [op(2.4, 5.9, 0, 2.72, "glass")],
        [op(-0.4, 7.2, 0, 2.72, "glass")],
        [],
        [op(1.2, 2.3, 0, 2.24, "door"), op(3.1, 3.6, 0.48, 2.4, "window")],
        [op(2.6, 4.6, 0.96, 2.24, "window")],
      ],
      true,
    ),
    wall([-2, -4], [-2, 1.5], INT, [op(3.2, 4.1, 0, 2.24, "door")], [EXT / 2, EXT / 2]),
    wall([-6.5, -0.6], [-2, -0.6], INT, [op(3.0, 3.8, 0, 2.24, "door")], [EXT / 2, INT / 2]),
    ...chain(
      [
        [3, -4],
        [3, -2.2],
        [5.5, -2.2],
      ],
      INT,
      [[], [op(0.4, 1.2, 0, 2.24, "door")]],
      false,
      [EXT / 2, EXT / 2],
    ),
  ],
};

const UPPER: Storey = {
  base: PLATE[1],
  height: UF_H,
  centre: [-0.6, -0.2],
  walls: [
    // The cantilevered box: cedar slats front-left, full-height glazing front-right.
    ...chain(
      [
        [-7.2, -4],
        [6, -4],
        [6, 3.5],
        [-7.2, 3.5],
      ],
      EXT,
      [
        [op(1.6, 3.4, 0.8, 2.24, "window"), op(4.8, 6.6, 0.8, 2.24, "window"), op(9.2, 10.0, 1.44, 2.24, "window")],
        [op(1.0, 2.6, 0.8, 2.24, "window")],
        [op(0.6, 5.0, 0.16, 2.56, "glass"), op(5.6, 12.6, 0.16, 2.56, "slats")],
        [],
      ],
      true,
    ),
    wall([0.7, -4], [0.7, 3.5], INT, [op(2.2, 3.1, 0, 2.24, "door")], [EXT / 2, EXT / 2]),
    wall([-7.2, -0.6], [0.7, -0.6], INT, [op(2.0, 2.8, 0, 2.24, "door"), op(5.4, 6.2, 0, 2.24, "door")], [EXT / 2, INT / 2]),
    wall([-3.6, -4], [-3.6, -0.6], INT, [], [EXT / 2, INT / 2]),
  ],
};

const POOL_NODES: V2[] = [
  [-1, 4.4],
  [8.4, 4.4],
  [8.4, 7],
  [4, 7],
  [4, 9.2],
  [-1, 9.2],
];
const POOL: Storey = { base: 0, height: POOL_H, centre: GROUND.centre, walls: chain(POOL_NODES, EXT, [], true) };
/** Water: the pool polygon inset to the inner face of its walls. */
const WATER: V2[] = [
  [-0.85, 4.55],
  [8.25, 4.55],
  [8.25, 6.85],
  [3.85, 6.85],
  [3.85, 9.05],
  [-0.85, 9.05],
];

type Box = { x: V2; y: V2; z: V2 };
const SLABS: { terrace: Box; plate: Box; roof: Box } = {
  terrace: { x: [-1.85, 8.55], y: [0, 0.16], z: [1.65, 4.25] },
  plate: { x: [-7.35, 6.15], y: PLATE, z: [-4.15, 3.65] },
  roof: { x: [-7.45, 6.25], y: ROOF, z: [-4.25, 3.75] },
};

/** The drawing sheet (A-series proportions) in plan metres; x0/z0 is its top-left (back-left) corner. */
const SHEET = { x0: -15.4, z0: -8.6, w: 32, d: 32 / Math.SQRT2 };

// ---------------------------------------------------------------------------------------------------------------
// Timeline (p). Each beat's bricks fall within its window.

const BEAT = {
  ink: [0, 0.12],
  ground: [0.12, 0.6],
  terrace: [0.6, 0.625],
  plate: [0.6, 0.628],
  upper: [0.622, 0.72],
  slats: [0.72, 0.765],
  roof: [0.755, 0.79],
  glass: [0.78, 0.84],
  water: [0.79, 0.85],
} as const;
const DISSOLVE = [0.92, 1] as const;
/** Aspect of the photoreal master (the desktop set; the mobile set is its full-height centre crop). */
const PHOTO_ASPECT = 16 / 9;
const DEV = process.env.NODE_ENV !== "production";

// Camera keys: p, pitch (deg above horizon), yaw (deg, + = camera to the right of the front), radius, target xyz.
const KEYS: number[][] = [
  [0, 82, -6, 30, 0.8, 0, 2.6],
  [0.12, 76, -2, 29.5, 0.8, 0, 2.4],
  [0.26, 58, 8, 29, 0.6, 0.6, 2.0],
  [0.45, 45, 14, 30, 0.5, 1.1, 1.9],
  [0.6, 38, 18, 31, 0.4, 1.5, 1.8],
  [0.85, 23, 5, 25, 0.3, 2.5, 2.9],
  // Least-squares fit to the photoreal frame 88 (roof, plate, slat and glazing corners) at 16:9, FOV 30: eye just under
  // the roof, so its top reads edge-on as in the photo. Held from DISSOLVE[0], so the dissolve sees a still camera.
  [DISSOLVE[0], 8.5, -14.84, 22.8, 0.01, 2.41, 2.65],
];
const FOV = 30;

// Golden hour from the front-left: the facades take the light, shadows fall back and right.
const SUN_DIR = new THREE.Vector3(-0.52, 0.68, 0.56).normalize();
const SUN_AT = new THREE.Vector3(0.6, 0, 2.4);
const BG = 0xe4d5bc;

// ---------------------------------------------------------------------------------------------------------------
// Masonry layout: the same wall extents feed the plan's poché and the bricks, so every brick sits on a drawn wall.

interface Brick {
  x: number;
  y: number;
  z: number;
  yaw: number;
  len: number;
  h: number;
  d: number;
  course: number;
  lintel: boolean;
}

const frame = (w: Wall) => {
  const dx = w.b[0] - w.a[0];
  const dz = w.b[1] - w.a[1];
  const L = Math.hypot(dx, dz);
  return { L, ux: dx / L, uz: dz / L };
};

/** Run of a wall in course c along its length: bonded corners alternate through/stopped, abutting ends retract. */
function extent(w: Wall, L: number, c: number): [number, number] {
  const even = c % 2 === 0;
  return [w.bond[0] ? (even ? w.t / 2 : -w.t / 2) : w.cut[0], w.bond[1] ? (even ? L + w.t / 2 : L - w.t / 2) : L - w.cut[1]];
}
/** Plan extent: the union of both course parities. */
const planExtent = (w: Wall, L: number): [number, number] => [w.bond[0] ? -w.t / 2 : w.cut[0], w.bond[1] ? L + w.t / 2 : L - w.cut[1]];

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
  /** Unit length incl. joint, course height incl. joint, joint width. */
  unit: number;
  course: number;
  joint: number;
}

const BEARING = 0.24; // lintel bearing past each jamb

function lay(storey: Storey, bond: Bond, out: Brick[]): number {
  const C = Math.max(1, Math.round(storey.height / bond.course));
  const ch = storey.height / C;
  const min = bond.unit * 0.3; // closers shorter than this merge into their neighbour
  for (const w of storey.walls) {
    const { L, ux, uz } = frame(w);
    const yaw = Math.atan2(-uz, ux);
    const open = w.open.map((o) => ({ ...o, c0: Math.round(o.y0 / ch), c1: Math.round(o.y1 / ch) }));
    const emit = (p0: number, p1: number, c: number, lintel: boolean) => {
      const len = p1 - p0 - bond.joint;
      if (len < 0.05) return;
      const s = (p0 + p1) / 2;
      out.push({
        x: w.a[0] + ux * s,
        y: storey.base + c * ch + ch / 2,
        z: w.a[1] + uz * s,
        yaw,
        len,
        h: ch - bond.joint,
        d: w.t - bond.joint,
        course: c,
        lintel,
      });
    };
    for (let c = 0; c < C; c++) {
      const [s0, s1] = extent(w, L, c);
      let runs: [number, number][] = [[s0, s1]];
      const lintels: [number, number][] = [];
      for (const o of open) {
        if (c >= o.c0 && c < o.c1) runs = subtract(runs, o.a, o.b);
        else if (c === o.c1) lintels.push([Math.max(s0, o.a - BEARING), Math.min(s1, o.b + BEARING)]);
      }
      // Neighbouring lintels closer than half a unit become one beam.
      lintels.sort((p, q) => p[0] - q[0]);
      const beams: [number, number][] = [];
      for (const l of lintels) {
        const last = beams[beams.length - 1];
        if (last && l[0] - last[1] < bond.unit / 2) last[1] = Math.max(last[1], l[1]);
        else beams.push([l[0], l[1]]);
      }
      for (const [a, b] of beams) runs = subtract(runs, a, b);
      // Running bond: perpends on a grid from the start node, offset half a unit every other course.
      const phase = c % 2 ? bond.unit / 2 : 0;
      for (const [r0, r1] of runs) {
        const cuts = [r0];
        for (let j = Math.ceil((r0 - phase) / bond.unit) * bond.unit + phase; j < r1 - 1e-6; j += bond.unit) if (j > r0 + 1e-6) cuts.push(j);
        cuts.push(r1);
        if (cuts.length > 2 && cuts[1] - cuts[0] < min) cuts.splice(1, 1);
        if (cuts.length > 2 && cuts[cuts.length - 1] - cuts[cuts.length - 2] < min) cuts.splice(cuts.length - 2, 1);
        for (let i = 0; i < cuts.length - 1; i++) emit(cuts[i], cuts[i + 1], c, false);
      }
      for (const [a, b] of beams) emit(a, b, c, true);
    }
  }
  return C;
}

/** mulberry32: deterministic, so the build (and the server-free engine) never touches Math.random. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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

/** Travertine: soft horizontal veins and a scatter of pores, in local metres. */
const VEIN = /* glsl */ `
  float bv = bNoise(vLocal * vec3(1.6, 15.0, 1.6)) * 0.65 + bNoise(vLocal * vec3(5.0, 42.0, 5.0)) * 0.35;
  float bp = smoothstep(0.74, 0.9, bNoise(vLocal * vec3(34.0, 52.0, 34.0)));
  diffuseColor.rgb *= 0.9 + 0.17 * bv - 0.16 * bp;`;

const LAND = "0.72"; // share of a brick's window spent falling; the rest is the settle

const MOTION_VERT = /* glsl */ `
uniform float uP;
uniform vec2 uLand; // x: release cut, y: progress the bricks released by then are drawn at (at least)
uniform vec3 uBase;
attribute vec3 aSize;
attribute vec4 aAnim; // start p, duration p, drop height (m), seed
#ifdef SLIDE
attribute vec3 aDir;
#endif
#ifndef DEPTH
varying vec3 vLocal;
varying float vSeed;
varying float vYn;
varying float vLand;
varying float vFade;
#endif
#ifndef TUMBLE
#define TUMBLE 1.0
#endif
float bT() { return clamp(((aAnim.x <= uLand.x ? max(uP, uLand.y) : uP) - aAnim.x) / aAnim.y, 0.0, 1.0); }
mat3 bRot(float f) {
  // Long pieces (lintels, slats, doors) tumble less, so their ends never swing through the wall.
  float a = (1.0 - f) * (1.0 - f) * TUMBLE * min(1.0, 0.5 / max(aSize.x, aSize.y));
  vec3 r = (fract(aAnim.w * vec3(12.9898, 78.233, 37.719)) - 0.5) * vec3(0.55, 0.8, 0.55) * a;
  float cx = cos(r.x), sx = sin(r.x), cy = cos(r.y), sy = sin(r.y), cz = cos(r.z), sz = sin(r.z);
  return mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx) * mat3(cz, sz, 0.0, -sz, cz, 0.0, 0.0, 0.0, 1.0);
}`;

const MOTION_NORMAL = /* glsl */ `
#include <beginnormal_vertex>
#ifndef SLIDE
objectNormal = bRot(min(bT() / ${LAND}, 1.0)) * objectNormal;
#endif`;

const MOTION_BEGIN = /* glsl */ `
#include <begin_vertex>
// Stretch the nominal unit to this instance's size by moving each half, which keeps the chamfer radius true.
transformed += sign(transformed) * (aSize - uBase) * 0.5;
float bt = bT();
#ifndef DEPTH
vLocal = transformed + aAnim.w * 23.0;
vSeed = aAnim.w;
vYn = transformed.y / aSize.y + 0.5;
vLand = 1.0;
vFade = 1.0;
#endif
#ifdef SLIDE
  transformed += aDir * pow(1.0 - bt, 3.0);
  #ifndef DEPTH
  vFade = smoothstep(0.0, 0.6, bt);
  #endif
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

type Uniform<T> = { value: T };

/** Patches a lit material (or a depth material with depth = true) for GPU brick motion. */
function motion(
  mat: THREE.Material,
  u: { p: Uniform<number>; land: Uniform<THREE.Vector2>; base: Uniform<THREE.Vector3> },
  opts: { slide?: boolean; vein?: boolean; depth?: boolean; ao?: boolean; tumble?: number },
) {
  const defines = [opts.slide && "#define SLIDE", opts.depth && "#define DEPTH", opts.tumble !== undefined && `#define TUMBLE ${opts.tumble.toFixed(3)}`]
    .filter(Boolean)
    .join("\n");
  mat.onBeforeCompile = (s) => {
    s.uniforms.uP = u.p;
    s.uniforms.uLand = u.land;
    s.uniforms.uBase = u.base;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `${defines}\n#include <common>\n${MOTION_VERT}`)
      .replace("#include <beginnormal_vertex>", MOTION_NORMAL)
      .replace("#include <begin_vertex>", MOTION_BEGIN);
    if (opts.depth) return;
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>\nvarying vec3 vLocal;\nvarying float vSeed;\nvarying float vYn;\nvarying float vLand;\nvarying float vFade;\n${NOISE}`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        ${opts.vein ? VEIN : ""}
        ${opts.ao ? "diffuseColor.rgb *= mix(1.0, 0.7 + 0.3 * smoothstep(0.0, 0.45, vYn), vLand);" : ""}
        ${opts.slide ? "diffuseColor.a *= vFade;" : ""}`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor * (0.82 + 0.36 * vSeed), 0.04, 1.0);");
  };
  mat.customProgramCacheKey = () =>
    `bricks-${opts.slide ? "slide" : "fall"}-${opts.depth ? "depth" : opts.vein ? "vein" : "plain"}${opts.ao ? "-ao" : ""}${opts.tumble ?? ""}`;
}

/** Travertine veining for the static slabs (object-space metres). */
function veined(mat: THREE.MeshStandardMaterial) {
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vLocal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLocal = transformed * vec3(1.0, 0.6, 1.0);");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec3 vLocal;\n${NOISE}`)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${VEIN}`);
  };
  mat.customProgramCacheKey = () => "bricks-slab";
}

// ---------------------------------------------------------------------------------------------------------------
// The plan, drawn from the same walls.

const INK = "38,36,33";

function* drawPlan(cw: number, ground: Wall[], upper: Wall[], pool: Wall[]): Generator<string, HTMLCanvasElement> {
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
  const M = () => g.setTransform(k, 0, 0, k, -SHEET.x0 * k, -SHEET.z0 * k);
  const P = () => g.setTransform(1, 0, 0, 1, 0, 0);
  const X = (x: number) => (x - SHEET.x0) * k;
  const Z = (z: number) => (z - SHEET.z0) * k;
  const fs = (m: number) => Math.round(m * k); // font size in px for a height in metres
  // Recorded canvas commands rasterize on first read; a 1 px read per section keeps each task short.
  const flush = () => void g.getImageData(0, 0, 1, 1);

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
    g.setLineDash(dash ? dash.map((d) => d) : []);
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
  for (let x = Math.ceil(SHEET.x0); x <= SHEET.x0 + SHEET.w; x++) {
    g.moveTo(x, SHEET.z0 + 0.6);
    g.lineTo(x, SHEET.z0 + SHEET.d - 0.6);
  }
  for (let z = Math.ceil(SHEET.z0); z <= SHEET.z0 + SHEET.d; z++) {
    g.moveTo(SHEET.x0 + 0.6, z);
    g.lineTo(SHEET.x0 + SHEET.w - 0.6, z);
  }
  g.lineWidth = px(1);
  g.strokeStyle = `rgba(${INK},0.07)`;
  g.stroke();
  flush();
  yield "ruled grid";
  const AX = [-6.5, -2, 3, 5.5];
  const AZ = [-4, -0.6, 1.5, 3.5];
  for (const [i, x] of AX.entries()) {
    line(x, -6.9, x, 10.9, 0.8, 0.22, 0, [px(26), px(6), px(3), px(6)]);
    circle(x, -7.35, 0.36, 1.2, 0.6);
    text(String(i + 1), x, -7.35, 0.34, SERIF, 0.72);
  }
  for (const [i, z] of AZ.entries()) {
    line(-10.2, z, 10.6, z, 0.8, 0.22, 0, [px(26), px(6), px(3), px(6)]);
    circle(-10.65, z, 0.36, 1.2, 0.6);
    text("ABCD"[i], -10.65, z, 0.34, SERIF, 0.72);
  }
  line(-13.6, -5.2, 14.2, -5.2, 0.7, 0.14, 0.4);
  line(-13.6, 9.9, 14.8, 9.9, 0.7, 0.12, 0.4);
  line(-8.6, -7.8, -8.6, 12.6, 0.7, 0.12, 0.4);
  line(10.0, -7.8, 10.0, 12.6, 0.7, 0.12, 0.4);
  flush();
  yield "grid";

  // Site: terrace paving, pool wash and tiles, planting.
  const T = SLABS.terrace;
  g.save();
  g.beginPath();
  g.rect(T.x[0], T.z[0], T.x[1] - T.x[0], T.z[1] - T.z[0]);
  g.clip();
  for (let x = T.x[0]; x < T.x[1]; x += 0.8) line(x, T.z[0], x, T.z[1], 0.6, 0.16, 0);
  for (let z = T.z[0]; z < T.z[1]; z += 0.8) line(T.x[0], z, T.x[1], z, 0.6, 0.16, 0);
  g.restore();
  rect(T.x[0], T.z[0], T.x[1], T.z[1], 1.2, 0.5, 0.15);
  g.save();
  g.beginPath();
  WATER.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
  g.closePath();
  g.fillStyle = "rgba(128,168,170,0.26)";
  g.fill();
  g.clip();
  for (let x = -1; x < 8.5; x += 0.5) line(x, 4.4, x, 9.2, 0.6, 0.16, 0);
  for (let z = 4.4; z < 9.3; z += 0.5) line(-1, z, 8.4, z, 0.6, 0.16, 0);
  g.restore();
  for (let i = 0; i < 3; i++) line(8.25 - 0.4 * (i + 1), 6.85, 8.25, 6.85 - 0.4 * (i + 1), 1, 0.45, 0.02); // pool steps
  for (const [x, z, r] of [
    [-11.2, 6.4, 2.1],
    [12.6, -2.6, 1.8],
    [12.2, 11.0, 1.6],
    [-12.4, -3.6, 1.4],
  ]) {
    circle(x, z, r, 1.1, 0.42, [px(10), px(7)]);
    line(x - 0.25, z, x + 0.25, z, 1, 0.5, 0);
    line(x, z - 0.25, x, z + 0.25, 1, 0.5, 0);
  }
  for (let z = -6; z <= 3; z += 1.5) circle(-9.4, z, 0.42, 1, 0.42);
  flush();
  yield "site";

  // Walls: union outline (stroke wide, then fill over the inner half), hatched poché, overshooting face lines.
  const pieces = (walls: Wall[], cutY: number) =>
    walls.flatMap((w) => {
      const { L, ux, uz } = frame(w);
      let runs: [number, number][] = [planExtent(w, L)];
      for (const o of w.open) if (o.y0 <= cutY && o.y1 > cutY) runs = subtract(runs, o.a, o.b);
      return runs.map(([s0, s1]) => {
        const h = w.t / 2;
        const q = (s: number, n: number): V2 => [w.a[0] + ux * s - uz * n, w.a[1] + uz * s + ux * n];
        return { pts: [q(s0, -h), q(s1, -h), q(s1, h), q(s0, h)], w, s0, s1 };
      });
    });
  const poche = (walls: Wall[], fill: string, stroke: number, hatch: number) => {
    const ps = pieces(walls, 1.1);
    const path = () => {
      g.beginPath();
      for (const { pts } of ps) {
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
    const xs = ps.flatMap((q) => q.pts.map((v) => v[0]));
    const zs = ps.flatMap((q) => q.pts.map((v) => v[1]));
    const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
    g.beginPath();
    for (let d = x0 - (z1 - z0); d < x1; d += 0.075) {
      g.moveTo(d, z0);
      g.lineTo(d + (z1 - z0), z1);
    }
    g.lineWidth = px(1.5);
    g.strokeStyle = `rgba(${INK},${hatch})`;
    g.stroke();
    g.restore();
    g.lineJoin = "round";
    for (const { pts } of ps) {
      line(pts[0][0], pts[0][1], pts[1][0], pts[1][1], 0.8, 0.35, 0.16);
      line(pts[3][0], pts[3][1], pts[2][0], pts[2][1], 0.8, 0.35, 0.16);
    }
  };
  poche(pool, "#bdb3a3", 1.8, 0.34);
  flush();
  yield "pool walls";
  poche(ground, "#958c7f", 2.4, 0.55);
  flush();
  yield "walls";

  // Openings: glazing (frame lines, glass line), windows, door leaves and swings.
  for (const w of [...ground, ...pool]) {
    const { L, ux, uz } = frame(w);
    const [e0, e1] = planExtent(w, L);
    const mid: V2 = [w.a[0] + ux * (L / 2), w.a[1] + uz * (L / 2)];
    const inward = Math.sign((GROUND.centre[0] - mid[0]) * -uz + (GROUND.centre[1] - mid[1]) * ux) || 1;
    for (const o of w.open) {
      if (!(o.y0 <= 1.1 && o.y1 > 1.1)) {
        // High window: dashed above the cut plane.
        const a = Math.max(o.a, e0);
        const b = Math.min(o.b, e1);
        line(w.a[0] + ux * a, w.a[1] + uz * a, w.a[0] + ux * b, w.a[1] + uz * b, 0.9, 0.5, 0, [px(8), px(6)]);
        continue;
      }
      const a = Math.max(o.a, e0);
      const b = Math.min(o.b, e1);
      const q = (s: number, n: number): V2 => [w.a[0] + ux * s - uz * n, w.a[1] + uz * s + ux * n];
      const seg = (s0: number, n0: number, s1: number, n1: number, wt: number, al: number) => {
        const p = q(s0, n0);
        const r = q(s1, n1);
        line(p[0], p[1], r[0], r[1], wt, al, 0.02);
      };
      if (o.kind === "door") {
        const r = b - a;
        const hinge = q(a, inward * (w.t / 2));
        const leaf = q(a, inward * (w.t / 2 + r));
        line(hinge[0], hinge[1], leaf[0], leaf[1], 1.6, 0.75, 0);
        // Quarter swing from the open leaf back to the closed position along the wall.
        const aw = Math.atan2(uz, ux);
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
      const panes = Math.max(1, Math.round((b - a) / 1.9));
      for (let i = 1; i < panes; i++) seg(a + ((b - a) * i) / panes, -0.09, a + ((b - a) * i) / panes, 0.09, 1.4, 0.7);
    }
  }
  flush();
  yield "openings";

  // Furniture and fittings, lightly.
  const F = 0.9;
  const FA = 0.42;
  rect(-1.9, -3.85, 2.8, -3.25, F, FA, 0.03); // kitchen run
  circle(0.2, -3.55, 0.17, F, FA);
  for (const [x, z] of [
    [1.5, -3.68],
    [1.9, -3.68],
    [1.5, -3.42],
    [1.9, -3.42],
  ])
    circle(x, z, 0.08, F, FA);
  rect(-0.6, -2.4, 1.8, -1.6, F, FA, 0.03); // island
  for (let x = -0.3; x < 1.8; x += 0.6) circle(x + 0.1, -1.32, 0.17, F, FA * 0.8);
  rect(-1.4, -0.6, 0.6, 0.4, F, FA, 0.03); // dining
  for (const x of [-1.0, -0.4, 0.2]) {
    rect(x - 0.2, -0.95, x + 0.2, -0.65, F, FA * 0.8, 0.02);
    rect(x - 0.2, 0.45, x + 0.2, 0.75, F, FA * 0.8, 0.02);
  }
  rect(1.6, -1.2, 4.6, -0.4, F, FA, 0.03); // sofa
  rect(3.9, -0.4, 4.7, 0.7, F, FA, 0.03);
  rect(1.6, -1.2, 4.6, -1.0, F, FA * 0.7, 0.02);
  rect(2.3, 0.0, 3.5, 0.6, F, FA, 0.03); // low table
  rect(1.3, -1.5, 5.0, 1.0, 0.8, 0.22, 0.02, [px(9), px(6)]); // rug
  rect(3.4, -3.85, 4.0, -3.4, F, FA, 0.02); // WC + basin
  circle(3.7, -3.2, 0.22, F, FA);
  rect(4.6, -3.85, 5.35, -3.45, F, FA, 0.02);
  for (let z = -3.85; z < -1.1; z += 0.28) line(-3.25, z, -2.1, z, 0.9, 0.5, 0); // stair treads
  line(-2.67, -1.3, -2.67, -3.6, 0.9, 0.55, 0);
  line(-2.67, -3.6, -2.82, -3.35, 0.9, 0.55, 0);
  line(-2.67, -3.6, -2.52, -3.35, 0.9, 0.55, 0);
  for (let z = -3.7; z < -0.9; z += 0.55) line(-6.35, z, -5.75, z, 0.8, 0.32, 0); // store shelving
  line(-5.75, -3.85, -5.75, -0.7, 0.8, 0.32, 0);
  rect(-6.2, 0.5, -4.7, 1.25, F, FA, 0.03); // study desk
  circle(-5.45, 1.6, 0.24, F, FA);
  rect(6.0, 2.0, 6.7, 3.9, F, FA, 0.03); // loungers
  rect(7.2, 2.0, 7.9, 3.9, F, FA, 0.03);
  rect(0.2, 2.3, 2.0, 3.2, F, FA, 0.03); // outdoor table
  flush();
  yield "furniture";

  // The upper floor above, dashed: plate edge and the box's walls.
  const PL = SLABS.plate;
  rect(PL.x[0], PL.z[0], PL.x[1], PL.z[1], 1.4, 0.55, 0.25, [px(14), px(8)]);
  for (const { pts } of pieces(upper, -1)) {
    line(pts[0][0], pts[0][1], pts[1][0], pts[1][1], 0.8, 0.22, 0, [px(6), px(6)]);
    line(pts[3][0], pts[3][1], pts[2][0], pts[2][1], 0.8, 0.22, 0, [px(6), px(6)]);
  }
  text("LINE OF UPPER FLOOR OVER", -4.6, 3.95, 0.17, CAPS, 0.55, "center", fs(0.03));
  flush();
  yield "upper";

  // Dimensions: extension lines, 45° ticks, figures above the line.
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
    if (hor) text(label, mx, mz - 0.22, 0.24, MONO, 0.66);
    else {
      P();
      g.save();
      g.translate(X(mx - 0.22), Z(mz));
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
  dim(-6.5, -6.1, 5.5, -6.1, "12.00");
  dim(-6.5, -5.6, -2, -5.6, "4.50");
  dim(-2, -5.6, 3, -5.6, "5.00");
  dim(3, -5.6, 5.5, -5.6, "2.50");
  dim(-9.4 + 0.0, -4, -9.4, 3.5, "7.50");
  dim(-8.9, -4, -8.9, -0.6, "3.40");
  dim(-8.9, -0.6, -8.9, 3.5, "4.10");
  dim(9.4, -4, 9.4, 1.5, "5.50");
  dim(9.4, 1.5, 9.4, 4.4, "2.90");
  dim(9.4, 4.4, 9.4, 9.2, "4.80");
  dim(-1, 10.4, 8.4, 10.4, "9.40");
  dim(-7.35, -6.6, 6.15, -6.6, "13.50");
  flush();
  yield "dims";

  // Labels, north point, notes, border and title block.
  text("LIVING", 3.1, 0.35, 0.36, SERIF, 0.68);
  text("KITCHEN", 0.6, -2.85, 0.3, SERIF, 0.62);
  text("ENTRY · STUDY", -4.2, 2.3, 0.3, SERIF, 0.62);
  text("STORE", -4.5, -2.2, 0.28, SERIF, 0.6);
  text("WC", 4.2, -2.7, 0.24, SERIF, 0.6);
  text("TERRACE", 3.9, 2.35, 0.3, SERIF, 0.6);
  text("POOL", 1.4, 5.7, 0.36, SERIF, 0.6);
  text("UP", -2.67, -0.95, 0.2, CAPS, 0.6);
  text("+0.00", -4.6, 0.1, 0.18, MONO, 0.5);
  text("+0.16", 2.4, 3.95, 0.18, MONO, 0.5);
  const NX = 13.8;
  const NZ = -6.4;
  circle(NX, NZ, 0.7, 1.2, 0.6);
  line(NX, NZ + 0.55, NX, NZ - 0.9, 1.4, 0.75, 0);
  g.beginPath();
  g.moveTo(NX, NZ - 0.9);
  g.lineTo(NX - 0.22, NZ - 0.3);
  g.lineTo(NX, NZ - 0.42);
  g.closePath();
  g.fillStyle = `rgba(${INK},0.7)`;
  g.fill();
  text("N", NX, NZ - 1.25, 0.3, SERIF, 0.7);
  text("GENERAL NOTES", -14.2, -7.4, 0.2, CAPS, 0.6, "left", fs(0.04));
  [
    "1. ALL DIMENSIONS IN METRES. DO NOT SCALE.",
    "2. LOADBEARING MASONRY 300, PARTITIONS 180.",
    "3. TRAVERTINE UNITS 480 × 160, STRETCHER BOND.",
    "4. UPPER BOX CANTILEVERS 2.00 OVER TERRACE.",
  ].forEach((s, i) => text(s, -14.2, -6.95 + i * 0.34, 0.15, MONO, 0.48, "left"));
  g.setLineDash([]);
  g.lineWidth = px(2.2);
  g.strokeStyle = `rgba(${INK},0.5)`;
  g.strokeRect(SHEET.x0 + 0.5, SHEET.z0 + 0.5, SHEET.w - 1, SHEET.d - 1);
  g.lineWidth = px(1);
  g.strokeRect(SHEET.x0 + 0.62, SHEET.z0 + 0.62, SHEET.w - 1.24, SHEET.d - 1.24);
  const TB = { x0: 9.6, z0: 11.4, x1: SHEET.x0 + SHEET.w - 0.85, z1: SHEET.z0 + SHEET.d - 0.85 };
  rect(TB.x0, TB.z0, TB.x1, TB.z1, 1.4, 0.6, 0);
  line(TB.x0, TB.z0 + 0.8, TB.x1, TB.z0 + 0.8, 1, 0.5, 0);
  line(TB.x0 + 4.2, TB.z0 + 0.8, TB.x0 + 4.2, TB.z1, 1, 0.5, 0);
  text("CRESTION LABS  ·  VILLA 01", TB.x0 + 0.3, TB.z0 + 0.42, 0.3, "600 @ Georgia, serif", 0.78, "left", fs(0.02));
  text("GROUND FLOOR PLAN", TB.x0 + 0.3, TB.z0 + 1.15, 0.2, CAPS, 0.66, "left", fs(0.03));
  text("SHEET A-101   1:100", TB.x0 + 0.3, TB.z0 + 1.5, 0.17, MONO, 0.55, "left");
  text("REV 04", TB.x0 + 4.5, TB.z0 + 1.15, 0.17, MONO, 0.55, "left");
  text("12 · 2026", TB.x0 + 4.5, TB.z0 + 1.5, 0.17, MONO, 0.55, "left");
  // Graphite smudges where a hand has rested.
  P();
  for (const [x, z, r] of [
    [-3, 6.5, 2.4],
    [6.5, -6.8, 1.8],
    [12.4, 4.6, 2],
  ]) {
    const s = g.createRadialGradient(X(x), Z(z), 2, X(x), Z(z), r * k);
    s.addColorStop(0, "rgba(60,56,50,0.06)");
    s.addColorStop(1, "rgba(60,56,50,0)");
    g.fillStyle = s;
    g.fillRect(X(x - r), Z(z - r), 2 * r * k, 2 * r * k);
  }
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// Engine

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

/** Creates the brick engine in container, or null when WebGL is unavailable or the signal aborts first. */
export async function createBricks(opts: BricksOptions): Promise<BricksEngine | null> {
  const { container, lite = false, signal } = opts;
  sliceAt = performance.now();
  slices.length = 0;
  const disposables: { dispose: () => void }[] = [];
  const lit: THREE.Material[] = [];
  let dirty = true;
  let stale = false; // the lens changed: re-pose at the current p
  let disposed = false;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.5, 400);
  let fit = 1;
  const port = { w: 1, h: 1 };
  let at = 0; // p of the current pose
  /**
   * Lens for p. Portrait builds wider and pulled back so the footprint keeps its width. From p 0.85 the lens eases to
   * the photo's own framing (FOV over the frame's full height, fit 1), so the pose held over the dissolve crops like
   * the cover-fitted frames. Until then the view also shifts the house clear of the copy (left column on desktop,
   * the lower stack on portrait), easing out by p 0.85.
   */
  const view = (p: number) => {
    const { w, h } = port;
    const aspect = w / h;
    const m = smooth01(0.85, DISSOLVE[0], p);
    const wide = aspect < 1 ? FOV + 10 * Math.min(1, (1 - aspect) / 0.5) : FOV;
    // Cover-fitted frames lose their top and bottom on a screen wider than 16:9: narrow the vertical FOV to match.
    const end = aspect > PHOTO_ASPECT ? 2 * THREE.MathUtils.radToDeg(Math.atan(Math.tan(THREE.MathUtils.degToRad(FOV / 2)) * (PHOTO_ASPECT / aspect))) : FOV;
    camera.aspect = aspect;
    camera.fov = wide + (end - wide) * m;
    fit = 1 + (Math.max(1, Math.pow(1.1 / aspect, 0.62)) - 1) * (1 - m); // portrait crops the sheet's margins, never the house
    const k = 1 - smooth01(0.6, 0.85, p);
    const ox = aspect >= 1.3 ? -0.16 * w * k : 0; // landscape copy sits in a left column at every width, phones included
    const oy = aspect < 1 ? 0.1 * h * k : 0;
    if (ox || oy) camera.setViewOffset(w, h, ox, oy, w, h);
    else camera.clearViewOffset(); // both update the projection
  };
  const lens = (w: number, h: number) => {
    port.w = w;
    port.h = h;
    view(at);
    stale = true;
    dirty = true;
  };
  const sun = new THREE.DirectionalLight(0xffcd96, 4.2);

  const stage = createStage({
    container,
    lite,
    shadowSize: lite ? 1024 : 2048,
    onResize: lens,
    onContextRestored: () => {
      if (!stage) return;
      void stage.environmentAsync().then((env) => {
        scene.environment = env;
        stage.renderer.shadowMap.needsUpdate = true;
        dirty = true;
      }, () => {});
    },
    onShadowsOff: () => {
      for (const m of lit) m.needsUpdate = true;
    },
    onQuality: (q: Quality) => {
      if (q.shadow && q.shadow !== sun.shadow.mapSize.x) {
        sun.shadow.mapSize.set(q.shadow, q.shadow);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
        if (stage) stage.renderer.shadowMap.needsUpdate = true;
      }
      dirty = true;
    },
  });
  if (!stage) return null;
  stage.hold(true); // released by the hero once its intro is done (hold())
  const { renderer } = stage;
  renderer.shadowMap.autoUpdate = false; // the sun only re-renders shadows when p moves
  stage.canvas.style.opacity = "0";
  await yieldTask("stage");
  if (signal?.aborted) {
    stage.dispose();
    return null;
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stage.dispose();
    for (const d of disposables) d.dispose();
    sun.shadow.map?.dispose();
  };
  const keep = <T extends { dispose: () => void }>(d: T) => (disposables.push(d), d);
  const aborted = () => {
    if (signal?.aborted) dispose();
    return disposed;
  };

  // Lights: golden-hour sun (one soft shadow map), cool sky fill, RoomEnvironment for speculars.
  scene.background = new THREE.Color(BG);
  const fog = new THREE.Fog(BG, 70, 190);
  scene.fog = fog;
  try {
    scene.environment = await stage.environmentAsync();
  } catch (err) {
    if (aborted()) return null;
    throw err;
  }
  scene.environmentIntensity = 0.2;
  if (aborted()) return null;
  sun.position.copy(SUN_AT).addScaledVector(SUN_DIR, 40);
  sun.target.position.copy(SUN_AT);
  sun.castShadow = !lite;
  const sc = sun.shadow.camera;
  sc.left = -15;
  sc.right = 15;
  sc.top = 14;
  sc.bottom = -14;
  sc.near = 10;
  sc.far = 75;
  sun.shadow.mapSize.set(stage.quality.shadow || 1024, stage.quality.shadow || 1024);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 2.5;
  scene.add(sun, sun.target, new THREE.HemisphereLight(0xcfdcec, 0xa88a66, 0.26));

  // Masonry layout.
  const bond: Bond = lite ? { unit: 0.66, course: 0.25, joint: 0.016 } : { unit: 0.48, course: 0.16, joint: 0.012 };
  const ground: Brick[] = [];
  const upper: Brick[] = [];
  const cG = lay(GROUND, bond, ground);
  lay(POOL, bond, ground);
  const cU = lay(UPPER, bond, upper);
  await yieldTask("layout");
  if (aborted()) return null;

  // The sheet: draw in slices, yielding between them so no task runs long.
  let t0 = performance.now();
  const plan = drawPlan(lite ? 1600 : 2560, GROUND.walls, UPPER.walls, POOL.walls);
  let step = plan.next();
  while (!step.done) {
    if (performance.now() - t0 > 12) {
      await yieldTask(`plan ${step.value}`);
      if (aborted()) return null;
      t0 = performance.now();
    }
    step = plan.next();
  }
  const bmp = await createImageBitmap(step.value, { imageOrientation: "flipY", premultiplyAlpha: "none" });
  keep({ dispose: () => bmp.close() });
  sliceAt = performance.now();
  if (aborted()) return null;
  const sheetTex = keep(new THREE.Texture(bmp));
  sheetTex.flipY = false;
  sheetTex.needsUpdate = true;
  sheetTex.colorSpace = THREE.SRGBColorSpace;
  sheetTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const u = { p: { value: 0 }, land: { value: new THREE.Vector2(-1, 0) }, base: { value: new THREE.Vector3() } };
  const ink = { value: 0 };
  const paper = new THREE.MeshStandardMaterial({ map: sheetTex, roughness: 0.92 });
  paper.onBeforeCompile = (s) => {
    s.uniforms.uInk = ink;
    s.uniforms.uPaper = { value: new THREE.Color("#efe8da") };
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uInk;\nuniform vec3 uPaper;").replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      // Ink-in: a diagonal sweep takes every line from light pencil to full ink.
      float sw = vMapUv.x * 0.58 + (1.0 - vMapUv.y) * 0.42;
      float rev = smoothstep(0.0, 1.0, clamp((uInk * 1.45 - sw) / 0.45, 0.0, 1.0));
      diffuseColor.rgb = mix(uPaper, diffuseColor.rgb, mix(0.5, 1.0, rev));
      // A pool of light on the drawing, falling off toward the sheet's edges.
      vec2 dc = (vMapUv - vec2(${((SUN_AT.x - SHEET.x0) / SHEET.w).toFixed(4)}, ${(1 - (SUN_AT.z - SHEET.z0) / SHEET.d).toFixed(4)})) * vec2(${SHEET.w.toFixed(2)}, ${SHEET.d.toFixed(2)});
      diffuseColor.rgb *= mix(0.8, 1.0, smoothstep(24.0, 7.0, length(dc)));`,
    );
  };
  const sheet = new THREE.Mesh(keep(new THREE.PlaneGeometry(SHEET.w, SHEET.d)), keep(paper));
  sheet.rotation.x = -Math.PI / 2;
  sheet.position.set(SHEET.x0 + SHEET.w / 2, 0.004, SHEET.z0 + SHEET.d / 2);
  sheet.receiveShadow = true;

  // Table: warm oak, grain and plank seams in the shader; soft contact shadow round the sheet.
  const wood = new THREE.MeshStandardMaterial({ color: 0xd6c8b0, roughness: 0.7 });
  wood.onBeforeCompile = (s) => {
    s.uniforms.uSheet = { value: new THREE.Vector4(SHEET.x0 + SHEET.w / 2, SHEET.z0 + SHEET.d / 2, SHEET.w / 2, SHEET.d / 2) };
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vW;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\nvarying vec3 vW;\nuniform vec4 uSheet;\n${NOISE}`).replace(
      "#include <color_fragment>",
      `#include <color_fragment>
      float gr = bNoise(vec3(vW.x * 0.22, 0.0, vW.z * 4.0)) * 0.6 + bNoise(vec3(vW.x * 0.9, 7.0, vW.z * 19.0)) * 0.4;
      float seam = smoothstep(0.0, 0.012, abs(fract(vW.z / 1.15) - 0.5) - 0.488);
      vec2 q = abs(vW.xz - uSheet.xy) - uSheet.zw;
      float out_ = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
      diffuseColor.rgb *= (0.9 + 0.14 * gr) * mix(0.82, 1.0, seam) * mix(0.72, 1.0, smoothstep(0.0, 0.6, out_))
        * mix(0.66, 1.0, smoothstep(42.0, 12.0, length(vW.xz - vec2(${SUN_AT.x}, ${SUN_AT.z}))));`,
    );
  };
  const table = new THREE.Mesh(keep(new THREE.PlaneGeometry(420, 420)), keep(wood));
  table.rotation.x = -Math.PI / 2;
  table.receiveShadow = true;
  scene.add(sheet, table);

  // Bricks: one instanced mesh, everything about the fall in per-instance attributes.
  const rand = rng(2026);
  const brickMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.78, metalness: 0 }));
  motion(brickMat, u, { vein: true, ao: true });
  const brickDepth = keep(new THREE.MeshDepthMaterial());
  motion(brickDepth, u, { depth: true });
  lit.push(brickMat);
  const base = new THREE.Vector3(bond.unit, bond.course, EXT);
  u.base.value.copy(base);
  const all = [...ground, ...upper];
  const brickGeo = keep(chamferBox(base.x, base.y, base.z, lite ? 0.02 : 0.016));
  const n = all.length;
  const size = new Float32Array(n * 3);
  const anim = new Float32Array(n * 4);
  const bricks = new THREE.InstancedMesh(brickGeo, brickMat, n);
  const m4 = new THREE.Matrix4();
  const col = new THREE.Color();
  const PALETTE = ["#e9e2d4", "#e2d8c6", "#ddd1bc", "#efe9dd", "#d9cbb3", "#e6ddcb"].map((c) => new THREE.Color(c));
  /** Release p of course `course` at (x, z): courses climb through the beat, each rippling round the plan from the back left. */
  const when = (course: number, x: number, z: number, beat: readonly [number, number], C: number, centre: V2, dur: number, ripple: number) =>
    beat[0] +
    (Math.min(course, C - 1) / Math.max(1, C - 1)) * (beat[1] - beat[0] - dur - ripple) +
    ((Math.atan2(z - centre[1], x - centre[0]) / (2 * Math.PI) + 1.37) % 1) * ripple;
  const place = (list: Brick[], at: number, beat: readonly [number, number], C: number, centre: V2, dur: number, ripple: number, drop: [number, number]) => {
    for (const [j, b] of list.entries()) {
      const i = at + j;
      const start = when(b.course, b.x, b.z, beat, C, centre, dur, ripple) + (rand() - 0.5) * dur * 0.3;
      size.set([b.len, b.h, b.d], i * 3);
      anim.set([Math.max(beat[0], Math.min(beat[1] - dur, start)), dur, drop[0] + rand() * (drop[1] - drop[0]), rand()], i * 4);
      bricks.setMatrixAt(i, m4.makeRotationY(b.yaw).setPosition(b.x, b.y, b.z));
      const tone = PALETTE[Math.floor(rand() * PALETTE.length)];
      col.copy(tone).multiplyScalar(b.lintel ? 1.03 : 0.97 + rand() * 0.06);
      bricks.setColorAt(i, col);
    }
  };
  place(ground, 0, BEAT.ground, cG, GROUND.centre, 0.026, 0.03, [1.8, 3]);
  place(upper, ground.length, BEAT.upper, cU, UPPER.centre, 0.011, 0.008, [1.2, 2]);
  brickGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(size, 3));
  brickGeo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(anim, 4));
  bricks.frustumCulled = false; // falling bricks leave any static bounds
  bricks.castShadow = bricks.receiveShadow = true;
  bricks.customDepthMaterial = brickDepth;
  scene.add(bricks);
  await yieldTask("bricks");
  if (aborted()) return null;

  // Cedar slats (and the timber entry door) drop in as a second instanced set.
  const slatList: { x: number; y: number; z: number; yaw: number; s: [number, number, number]; t: number; door?: number }[] = [];
  const front = UPPER.walls[2];
  {
    const o = front.open.find((x) => x.kind === "slats")!;
    const { ux, uz } = frame(front);
    const y0 = UPPER.base + o.y0;
    const h = o.y1 - o.y0;
    // Lite has no MSAA: half as many, twice as wide, or the panel shimmers into moiré on a phone.
    const [pitch, sw] = lite ? [0.22, 0.1] : [0.11, 0.05];
    const count = Math.floor((o.b - o.a) / pitch);
    for (let i = 0; i < count; i++) {
      const s = o.a + pitch / 2 + i * pitch;
      slatList.push({ x: front.a[0] + ux * s, y: y0 + h / 2, z: front.a[1] + uz * s + EXT / 2 - 0.02, yaw: 0, s: [sw, h, 0.07], t: 1 - i / count });
    }
  }
  for (const w of GROUND.walls)
    for (const o of w.open.filter((x) => x.kind === "door")) {
      if (w.t !== EXT) continue;
      const { ux, uz } = frame(w);
      const s = (o.a + o.b) / 2;
      const [x, z] = [w.a[0] + ux * s, w.a[1] + uz * s];
      // The door is set with the course below its head, before the lintel and the floor plate close the drop above it.
      const head = Math.round(o.y1 / (GF_H / cG));
      slatList.push({ x, y: o.y1 / 2, z, yaw: Math.atan2(-uz, ux), s: [o.b - o.a - 0.02, o.y1 - 0.02, 0.06], t: 0.5, door: when(head - 1, x, z, BEAT.ground, cG, GROUND.centre, 0.026, 0.03) });
    }
  const slatBase = new THREE.Vector3(0.05, 2.4, 0.07);
  const slatU = { ...u, base: { value: slatBase } };
  const slatMat = keep(new THREE.MeshStandardMaterial({ roughness: 0.66, metalness: 0 }));
  motion(slatMat, slatU, { vein: false });
  const slatDepth = keep(new THREE.MeshDepthMaterial());
  motion(slatDepth, slatU, { depth: true });
  lit.push(slatMat);
  const slatGeo = keep(chamferBox(slatBase.x, slatBase.y, slatBase.z, 0.008));
  const slats = new THREE.InstancedMesh(slatGeo, slatMat, slatList.length);
  {
    const sz = new Float32Array(slatList.length * 3);
    const an = new Float32Array(slatList.length * 4);
    const CEDAR = ["#7a4e33", "#8a5b3c", "#6e452d", "#93633f"].map((c) => new THREE.Color(c));
    const DOOR = new THREE.Color("#3e2c21");
    const [b0, b1] = BEAT.slats;
    slatList.forEach((s, i) => {
      sz.set(s.s, i * 3);
      an.set([s.door ?? b0 + (1 - s.t) * (b1 - b0 - 0.025), 0.025, 2.4 + rand() * 1.2, rand()], i * 4);
      slats.setMatrixAt(i, m4.makeRotationY(s.yaw).setPosition(s.x, s.y, s.z));
      slats.setColorAt(i, s.door !== undefined ? DOOR : CEDAR[Math.floor(rand() * CEDAR.length)]);
    });
    slatGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(sz, 3));
    slatGeo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(an, 4));
  }
  slats.frustumCulled = false;
  slats.castShadow = slats.receiveShadow = true;
  slats.customDepthMaterial = slatDepth;
  scene.add(slats);

  // Glazing: panes and their bronze frames slide along the wall into each opening.
  const panes: { x: number; y: number; z: number; yaw: number; w: number; h: number; t: number; slide: number; bare: boolean }[] = [];
  const glazed = (st: Storey, b0: number) =>
    st.walls.forEach((w) => {
      if (w.t !== EXT) return;
      const { L, ux, uz } = frame(w);
      const C = Math.max(1, Math.round(st.height / bond.course));
      const ch = st.height / C;
      for (const o of w.open) {
        if (o.kind === "door") continue;
        const a = Math.max(o.a, -EXT / 2);
        const b = Math.min(o.b, L + EXT / 2);
        const y0 = Math.round(o.y0 / ch) * ch;
        const y1 = Math.round(o.y1 / ch) * ch;
        const k = Math.max(1, Math.round((b - a) / 1.9));
        for (let i = 0; i < k; i++) {
          const s = a + ((b - a) * (i + 0.5)) / k;
          panes.push({
            x: w.a[0] + ux * s,
            y: st.base + (y0 + y1) / 2,
            z: w.a[1] + uz * s,
            yaw: Math.atan2(-uz, ux),
            w: (b - a) / k,
            h: y1 - y0,
            t: b0 + rand() * 0.02,
            slide: i % 2 ? -1 : 1,
            bare: o.kind === "slats", // dark glass behind the slats, no visible frame
          });
        }
      }
    });
  glazed(GROUND, BEAT.glass[0]);
  glazed(UPPER, BEAT.glass[0] + 0.02);
  const unit = new THREE.Vector3(1, 1, 1);
  const glassU = { ...u, base: { value: unit } };
  const glassMat = keep(
    new THREE.MeshPhysicalMaterial({ color: 0x6d8486, roughness: 0.04, metalness: 0.1, transparent: true, opacity: 0.5, envMapIntensity: 1.8, depthWrite: false }),
  );
  motion(glassMat, glassU, { slide: true });
  const frameMat = keep(new THREE.MeshStandardMaterial({ color: 0x2c2723, roughness: 0.42, metalness: 0.55 }));
  motion(frameMat, glassU, { slide: true });
  const frameDepth = keep(new THREE.MeshDepthMaterial());
  motion(frameDepth, glassU, { slide: true, depth: true });
  lit.push(glassMat, frameMat);
  const boxGeo = () => new THREE.BoxGeometry(1, 1, 1);
  const glassGeo = keep(boxGeo());
  const frameGeo = keep(boxGeo());
  const glass = new THREE.InstancedMesh(glassGeo, glassMat, panes.length);
  const B = 0.05; // frame section
  const bars = panes.flatMap((q) =>
    q.bare
      ? []
      : ([
          [0, q.h / 2 - B / 2, q.w, B],
          [0, -q.h / 2 + B / 2, q.w, B],
          [q.w / 2 - B / 2, 0, B, q.h],
          [-q.w / 2 + B / 2, 0, B, q.h],
        ] as const).map((b) => ({ q, b })),
  );
  const frames = new THREE.InstancedMesh(frameGeo, frameMat, bars.length);
  {
    const gs = new Float32Array(panes.length * 3);
    const ga = new Float32Array(panes.length * 4);
    const gd = new Float32Array(panes.length * 3);
    const fs = new Float32Array(bars.length * 3);
    const fa = new Float32Array(bars.length * 4);
    const fd = new Float32Array(bars.length * 3);
    const dur = 0.035;
    panes.forEach((q, i) => {
      gs.set([q.w - B, q.h - B, 0.024], i * 3);
      ga.set([q.t + 0.006, dur, 0, rand()], i * 4);
      gd.set([q.slide * q.w * 0.9, 0, 0], i * 3);
      glass.setMatrixAt(i, m4.makeRotationY(q.yaw).setPosition(q.x, q.y, q.z));
    });
    const off = new THREE.Vector3();
    bars.forEach(({ q, b: [ox, oy, bw, bh] }, f) => {
      fs.set([bw, bh, 0.07], f * 3);
      fa.set([q.t, dur, 0, rand()], f * 4);
      fd.set([q.slide * q.w * 0.9, 0, 0], f * 3);
      off.set(ox, oy, 0).applyAxisAngle(THREE.Object3D.DEFAULT_UP, q.yaw);
      frames.setMatrixAt(f, m4.makeRotationY(q.yaw).setPosition(q.x + off.x, q.y + off.y, q.z + off.z));
    });
    glassGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(gs, 3));
    glassGeo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(ga, 4));
    glassGeo.setAttribute("aDir", new THREE.InstancedBufferAttribute(gd, 3));
    frameGeo.setAttribute("aSize", new THREE.InstancedBufferAttribute(fs, 3));
    frameGeo.setAttribute("aAnim", new THREE.InstancedBufferAttribute(fa, 4));
    frameGeo.setAttribute("aDir", new THREE.InstancedBufferAttribute(fd, 3));
  }
  glass.frustumCulled = frames.frustumCulled = false;
  glass.renderOrder = 2;
  frames.castShadow = frames.receiveShadow = true;
  frames.customDepthMaterial = frameDepth;
  scene.add(glass, frames);

  // Slabs lower into place on a crane-like ease; water rises in the pool.
  const slabMat = keep(new THREE.MeshStandardMaterial({ color: 0xe8dfcf, roughness: 0.6 }));
  veined(slabMat);
  lit.push(slabMat);
  const slab = (b: Box) => {
    const w = b.x[1] - b.x[0];
    const h = b.y[1] - b.y[0];
    const d = b.z[1] - b.z[0];
    const mesh = new THREE.Mesh(keep(new RoundedBoxGeometry(w, h, d, 2, 0.035)), slabMat);
    mesh.position.set((b.x[0] + b.x[1]) / 2, (b.y[0] + b.y[1]) / 2, (b.z[0] + b.z[1]) / 2);
    mesh.castShadow = mesh.receiveShadow = true;
    // The shadow fades in (ordered dither in the depth pass) as the slab nears: from high up it would pop in or be
    // cut by the shadow camera's edge, and a far shadow is softer anyway.
    const fade = { value: 1 };
    const depth = keep(new THREE.MeshDepthMaterial());
    depth.onBeforeCompile = (s) => {
      s.uniforms.uFade = fade;
      s.fragmentShader = s.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform float uFade;\nfloat bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }",
        )
        .replace(
          "#include <clipping_planes_fragment>",
          "#include <clipping_planes_fragment>\nif (bayer2(gl_FragCoord.xy * 0.5) * 0.25 + bayer2(gl_FragCoord.xy) >= uFade) discard;",
        );
    };
    depth.customProgramCacheKey = () => "bricks-slab-depth";
    mesh.customDepthMaterial = depth;
    scene.add(mesh);
    return { mesh, y: mesh.position.y, fade };
  };
  const terrace = slab(SLABS.terrace);
  const plate = slab(SLABS.plate);
  const roof = slab(SLABS.roof);
  const shape = new THREE.Shape(WATER.map(([x, z]) => new THREE.Vector2(x, -z)));
  const waterGeo = keep(new THREE.ShapeGeometry(shape).rotateX(-Math.PI / 2));
  const water = new THREE.Mesh(
    waterGeo,
    keep(new THREE.MeshPhysicalMaterial({ color: 0x3f9aa0, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.8, envMapIntensity: 1.4, depthWrite: false })),
  );
  (water.material as THREE.MeshPhysicalMaterial).onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vW;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = position.xz;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nvarying vec2 vW;\n${NOISE}`)
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
        // Static wind ripples: a cheap noise slope tilts the normal so the surface catches the sky.
        vec3 wq = vec3(vW * vec2(1.7, 2.3), 0.0);
        normal = normalize(normal + 0.09 * vec3(bNoise(wq) - bNoise(wq + vec3(0.37, 0.0, 0.0)), bNoise(wq + vec3(0.0, 0.41, 0.0)) - bNoise(wq), 0.0) / 0.4);`,
      );
  };
  water.renderOrder = 1;
  scene.add(water);
  lit.push(water.material);

  const lower = (s: { mesh: THREE.Mesh; y: number; fade: Uniform<number> }, beat: readonly [number, number], p: number, drop: number) => {
    const t = Math.min(1, Math.max(0, (p - beat[0]) / (beat[1] - beat[0])));
    s.mesh.visible = t > 0;
    // Ease-in-out descent with a few millimetres of settle at the end.
    const e = t < 0.85 ? smooth01(0, 0.85, t) : 1;
    const settle = t >= 0.85 ? Math.sin(((t - 0.85) / 0.15) * Math.PI) * 0.012 : 0;
    s.mesh.position.y = s.y + drop * (1 - e) - settle;
    // Shadows are whole inside the shadow camera once a slab is within 7.9 m (plate), 4.6 m (roof), 13 m (terrace).
    s.fade.value = smooth01(5, 1.5, drop * (1 - e));
  };

  const pos = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  const pose = (p: number) => {
    const pitch = THREE.MathUtils.degToRad(track(KEYS, 1, p));
    const yaw = THREE.MathUtils.degToRad(track(KEYS, 2, p));
    const r = track(KEYS, 3, p) * fit;
    tgt.set(track(KEYS, 4, p), track(KEYS, 5, p), track(KEYS, 6, p));
    pos.set(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)).multiplyScalar(r).add(tgt);
  };

  const apply = (p: number) => {
    at = p;
    u.p.value = p;
    ink.value = smooth01(BEAT.ink[0], BEAT.ink[1], p);
    // From 24 m the slabs start above the frame and their shadows outside the shadow camera, so both slide in.
    lower(terrace, BEAT.terrace, p, 24);
    lower(plate, BEAT.plate, p, 24);
    lower(roof, BEAT.roof, p, 24);
    const wt = smooth01(BEAT.water[0], BEAT.water[1], p);
    water.visible = wt > 0;
    water.position.y = 0.05 + wt * (POOL_H - 0.16);
    water.material.opacity = 0.8 * Math.min(1, wt * 4); // fills in, instead of the pool floor turning teal in one frame
    view(p);
    pose(p);
    camera.position.copy(pos);
    camera.lookAt(tgt);
  };

  // Compile every program before showing anything, so no scroll frame ever stalls on a compile or a first use.
  apply(1);
  slice("meshes");
  await renderer.compileAsync(scene, camera);
  sliceAt = performance.now();
  if (aborted()) return null;
  // The shadow pass draws casters with their depth material, back faces, into a render target. Compiling the same
  // variants here (async, render target bound) means the first shadow render links nothing on the main thread.
  const casters: THREE.Mesh[] = [bricks, slats, frames, terrace.mesh, plate.mesh, roof.mesh];
  const plainDepth = keep(new THREE.MeshDepthMaterial()); // same program as the shadow map's internal depth material
  const own = casters.map((o) => o.material);
  const rt = keep(new THREE.WebGLRenderTarget(1, 1));
  for (const o of casters) {
    o.material = o.customDepthMaterial ?? plainDepth;
    (o.material as THREE.Material).side = THREE.BackSide;
  }
  renderer.setRenderTarget(rt);
  scene.fog = null; // the shadow pass renders without the scene, so without fog
  await renderer.compileAsync(scene, camera);
  scene.fog = fog;
  renderer.setRenderTarget(null);
  casters.forEach((o, i) => (o.material = own[i]));
  sliceAt = performance.now();
  if (aborted()) return null;
  renderer.initTexture(sheetTex);
  await yieldTask("upload");
  if (aborted()) return null;
  // First use of each program still blocks (link wait, uniform queries), so warm up a few objects per task.
  const groups: THREE.Object3D[][] = [[], [sheet], [table], [bricks], [slats, frames, glass], [terrace.mesh, plate.mesh, roof.mesh, water]];
  const live = scene.children.filter((o) => o.visible);
  for (const [gi, g] of groups.entries()) {
    for (const o of live) o.visible = g.includes(o) || o instanceof THREE.Light;
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    await yieldTask(`warm-up ${gi}`);
    if (aborted()) return null;
  }
  for (const o of live) o.visible = true;

  let target = 0;
  let shown = -1;
  let snap = true;
  let ready = false;
  // At most three frames in flight on the GPU. Unpaced (uncapped refresh, or a GPU slower than the display) the
  // command buffer fills with queued frames and some GL call then blocks the main thread for 100+ ms.
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const fences: WebGLSync[] = [];
  let owed = 0; // time of the frames skipped while the GPU caught up, so the ease keeps wall-clock pace
  stage.start((dt) => {
    // A fence from before a context loss reads null (not UNSIGNALED), so it drains instead of stalling the loop.
    while (fences.length && gl.getSyncParameter(fences[0], gl.SYNC_STATUS) !== gl.UNSIGNALED) gl.deleteSync(fences.shift()!);
    owed = Math.min(0.1, owed + dt);
    if (fences.length >= 3) return;
    dt = owed;
    owed = 0;
    let cur = shown;
    if (snap || shown < 0) cur = target;
    else if (cur !== target) cur = Math.abs(target - cur) < 1e-4 ? target : cur + (target - cur) * (1 - Math.exp(-dt * 10));
    snap = false;
    if (cur !== shown || stale) {
      stale = false;
      shown = cur;
      apply(cur);
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    }
    if (!dirty) return;
    dirty = false;
    renderer.render(scene, camera);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) fences.push(fence); // null while the context is lost
    if (DEV) {
      stage.canvas.dataset.calls = String(renderer.info.render.calls);
      stage.canvas.dataset.tris = String(renderer.info.render.triangles);
      stage.canvas.dataset.cam = [shown, ...camera.position.toArray(), camera.fov].map((v) => v.toFixed(3)).join(" "); // p, position, FOV: for probes
    }
    if (!ready) {
      ready = true;
      stage.canvas.style.transition = "opacity 500ms";
      stage.canvas.style.opacity = "1";
      opts.onReady?.();
    }
  });
  signal?.addEventListener("abort", dispose, { once: true });

  if (DEV)
    console.info(
      `[bricks] parallel compile ${renderer.extensions.has("KHR_parallel_shader_compile")}; ${n} bricks (${cG}+${cU} courses), ${slatList.length} slats, ${panes.length} panes, ${(n * 44 + (slatList.length + panes.length * 5) * 12 + 3 * 400) / 1000}k tris; longest build slices ${JSON.stringify([...slices].sort((a, b) => b[1] - a[1]).slice(0, 5))}`,
    );

  return {
    setProgress(p, instant = false) {
      target = Math.min(1, Math.max(0, p));
      if (instant) snap = true;
    },
    finalPose() {
      view(1);
      pose(1);
      const fov = camera.fov;
      view(at);
      return { position: pos.toArray(), target: tgt.toArray(), fov };
    },
    dissolve: DISSOLVE,
    land(cut, p) {
      u.land.value.set(cut, p);
      renderer.shadowMap.needsUpdate = true;
      dirty = true;
    },
    total: n,
    laid(p) {
      // Same rule as bT() in the shader.
      const { x: cut, y: at } = u.land.value;
      let k = 0;
      for (let i = 0; i < n; i++) if (anim[i * 4] + anim[i * 4 + 1] <= (anim[i * 4] <= cut ? Math.max(p, at) : p)) k++;
      return k;
    },
    hold: stage.hold,
    dispose,
  };
}
