// Geometry helpers for the procedural world: rounded boxes, turned (lathe) profiles, tapered tubes,
// noise-displaced blobs and box-projected UVs. Every helper returns a fresh geometry the caller owns.
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export type V3 = [number, number, number];

/** Deterministic RNG (mulberry32), so the world looks the same on every load. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rounded box. The radius is clamped below half the thinnest side so thin panels stay valid. */
export function rbox(w: number, h: number, d: number, r: number, seg = 3): THREE.BufferGeometry {
  const rr = Math.max(0.0008, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
  return new RoundedBoxGeometry(w, h, d, seg, rr);
}

/**
 * Superellipsoid (soft box) with per-axis roundness: 0.1 ≈ crisp edge, 1 = ellipsoidal. Built from an
 * indexed sphere with analytic normals, so it is cheap and has no shading seams. Cushions, pillows.
 */
export function soft(w: number, h: number, d: number, ex: number, ey: number, ez: number, wSeg = 24, hSeg = 16): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, wSeg, hSeg);
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const a = w / 2, b = h / 2, c = d / 2;
  // snap float dust (sin 2π ≈ -2e-16) to 0: pow(1e-16, 0.12) ≈ 0.01 would split the seam duplicates and open a crack
  const sp = (v: number, e: number) => (Math.abs(v) < 1e-9 ? 0 : Math.sign(v) * Math.pow(Math.abs(v), e));
  const nv = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const x = sp(p.getX(i), ex) * a, y = sp(p.getY(i), ey) * b, z = sp(p.getZ(i), ez) * c;
    p.setXYZ(i, x, y, z);
    // gradient of |x/a|^(2/ex) + |y/b|^(2/ey) + |z/c|^(2/ez)
    nv.set(sp(x / a, 2 / ex - 1) / (a * ex), sp(y / b, 2 / ey - 1) / (b * ey), sp(z / c, 2 / ez - 1) / (c * ez));
    if (nv.lengthSq() < 1e-12) nv.set(0, Math.sign(y) || 1, 0);
    nv.normalize();
    n.setXYZ(i, nv.x, nv.y, nv.z);
  }
  return g;
}

/** Turned profile around +y. Points are [radius, y], bottom to top. */
export function lathe(points: Array<[number, number]>, seg: number): THREE.BufferGeometry {
  return new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(Math.max(r, 0.0001), y)), seg);
}

/** Smooth a coarse [r, y] profile through a spline (keeps the end points). */
export function spline(points: Array<[number, number]>, n: number): Array<[number, number]> {
  const c = new THREE.SplineCurve(points.map(([r, y]) => new THREE.Vector2(r, y)));
  return c.getPoints(n).map((p) => [p.x, p.y]);
}

/** Tube along a curve whose radius follows radius(t), t = 0 at the start. */
export function taperTube(
  curve: THREE.Curve<THREE.Vector3>,
  radius: (t: number) => number,
  tubular: number,
  radial: number,
): THREE.BufferGeometry {
  const g = new THREE.TubeGeometry(curve, tubular, 1, radial, false);
  const pos = g.attributes.position;
  const p = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= tubular; i++) {
    const t = i / tubular;
    curve.getPointAt(t, p);
    const r = radius(t);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      v.fromBufferAttribute(pos, k).sub(p).multiplyScalar(r).add(p);
      pos.setXYZ(k, v.x, v.y, v.z);
    }
  }
  return g;
}

// Hash-based 3D value noise in [-1, 1]; cheap and smooth enough for displacement.
const hash = (x: number, y: number, z: number) => {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) & 0xffff) / 32767.5 - 1;
};
const fade = (t: number) => t * t * (3 - 2 * t);
export function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
  const l = THREE.MathUtils.lerp;
  const c = (dx: number, dy: number, dz: number) => hash(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf,
  );
}

/**
 * Smooth-shaded, noise-displaced icosphere (unit radius before displacement). Shared vertices, so
 * normals stay smooth. `amp` is the displacement as a fraction of the radius.
 */
export function blob(detail: number, seed: number, amp = 0.22, freq = 1.6): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g);
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  const o = seed * 7.31;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = noise3(v.x * freq + o, v.y * freq, v.z * freq - o) + 0.5 * noise3(v.x * freq * 2.3, v.y * freq * 2.3 + o, v.z * freq * 2.3);
    v.multiplyScalar(1 + amp * n * 0.67);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Box-projected UVs from current positions. On every face u runs along the piece's longer in-plane
 * extent, so grain, planks and slabs follow the length of a board, jamb or floor. Applied after
 * placement it keeps a texture's real-world scale constant across separate pieces.
 */
export function boxUV(g: THREE.BufferGeometry, scale: number) {
  const p = g.attributes.position;
  const n = g.attributes.normal;
  let uv = g.attributes.uv as THREE.BufferAttribute | undefined;
  if (!uv || uv.itemSize !== 2) {
    uv = new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
    g.setAttribute("uv", uv);
  }
  g.computeBoundingBox();
  const size = g.boundingBox!.getSize(new THREE.Vector3());
  // per dominant-normal axis: [u axis, v axis] (0 = x, 1 = y, 2 = z)
  const pick = (a: number, b: number): [number, number] => (size.getComponent(a) >= size.getComponent(b) ? [a, b] : [b, a]);
  const axes = [pick(1, 2), pick(0, 2), pick(0, 1)];
  const c = [0, 0, 0];
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const [ua, va] = axes[ay >= ax && ay >= az ? 1 : ax >= az ? 0 : 2];
    c[0] = p.getX(i);
    c[1] = p.getY(i);
    c[2] = p.getZ(i);
    uv.setXY(i, c[ua] * scale, c[va] * scale);
  }
  uv.needsUpdate = true;
}

/** Per-vertex colour from a function of position and normal (writes a `color` attribute). */
export function paint(g: THREE.BufferGeometry, f: (p: THREE.Vector3, n: THREE.Vector3, out: THREE.Color) => void) {
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const col = new Float32Array(pos.count * 3);
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nor, i);
    c.setRGB(1, 1, 1);
    f(p, n, c);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
}
