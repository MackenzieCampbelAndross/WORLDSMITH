// Vegetation: branched trees with leaf-card crowns, palms, shrubs, hedges, ornamental grass tufts,
// potted interior plants and the instanced lawn. Static geometry goes through the kit's merge; wind
// is a vertex-shader sway keyed to world position, so merged foliage still moves.
import * as THREE from "three";
import type { Kit } from "./kit";
import type { Materials } from "./materials";
import { blob, lathe, paint, rng, spline, taperTube, type V3 } from "./shapes";

export interface Wind {
  uTime: { value: number };
  uWindDir: { value: THREE.Vector2 };
}

/** Adds a gentle height-weighted sway (and a faster leaf flutter) to a foliage material. */
export function windify(mat: THREE.Material, wind: Wind, amp: number) {
  // The amount is a uniform, so every foliage material shares one program (each link stalls the GPU process).
  const uWindAmp = { value: amp };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = wind.uTime;
    shader.uniforms.uWindDir = wind.uWindDir;
    shader.uniforms.uWindAmp = uWindAmp;
    shader.vertexShader = "uniform float uTime;\nuniform vec2 uWindDir;\nuniform float uWindAmp;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      {
        float hgt = clamp((transformed.y - 0.6) / 6.0, 0.0, 1.0);
        float ph = dot(transformed.xz, vec2(0.13, 0.17));
        float sway = sin(uTime * 0.9 + ph) * 0.7 + sin(uTime * 1.7 + ph * 1.9) * 0.3;
        float flutter = sin(uTime * 4.3 + dot(transformed, vec3(3.1, 4.7, 2.3))) * 0.25;
        vec2 off = uWindDir * (sway + flutter) * uWindAmp * hgt;
        transformed.xz += off;
      }`,
    );
    // Leaf cards carry crown-shaped normals; flipping them on back faces would blotch the crown.
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <normal_fragment_begin>",
      THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", ""),
    );
  };
  mat.customProgramCacheKey = () => "wind";
}

const tmpC = new THREE.Color();
const v = new THREE.Vector3();
const q = new THREE.Quaternion();
const e = new THREE.Euler();

/**
 * One geometry of `n` square leaf cards scattered through an ellipsoid. Normals point away from
 * `centre` (soft, volumetric crown shading); colours vary per card around `base`.
 */
function leafCards(
  rand: () => number,
  n: number,
  at: V3,
  radii: V3,
  size: number,
  centre: V3,
  base: THREE.Color,
  shellMin = 0.55,
): THREE.BufferGeometry {
  const pos = new Float32Array(n * 12);
  const nor = new Float32Array(n * 12);
  const col = new Float32Array(n * 12);
  const uv = new Float32Array(n * 8);
  const idx = new Uint16Array(n * 6);
  const corners: Array<[number, number]> = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
  const c = new THREE.Vector3(...centre);
  const p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    // point in the ellipsoid shell, biased up and outward
    const u = rand() * 2 - 1;
    const th = rand() * Math.PI * 2;
    const rr = shellMin + (1 - shellMin) * Math.cbrt(rand());
    const sq = Math.sqrt(1 - u * u);
    p.set(at[0] + Math.cos(th) * sq * radii[0] * rr, at[1] + (u * 0.85 + 0.1) * radii[1] * rr, at[2] + Math.sin(th) * sq * radii[2] * rr);
    q.setFromEuler(e.set(rand() * Math.PI, rand() * Math.PI * 2, rand() * Math.PI));
    const s = size * (0.75 + rand() * 0.5);
    // colour: lighter toward the top of the crown, jittered per card
    const lift = THREE.MathUtils.clamp((p.y - c.y) / (radii[1] * 2) + 0.5, 0, 1);
    tmpC.copy(base).offsetHSL((rand() - 0.5) * 0.035, (rand() - 0.5) * 0.08, (rand() - 0.5) * 0.06 + (lift - 0.5) * 0.12);
    for (let k = 0; k < 4; k++) {
      v.set(corners[k][0] * s, corners[k][1] * s, 0).applyQuaternion(q).add(p);
      const o = (i * 4 + k) * 3;
      pos[o] = v.x;
      pos[o + 1] = v.y;
      pos[o + 2] = v.z;
      v.sub(c).normalize();
      nor[o] = v.x;
      nor[o + 1] = v.y * 0.85 + 0.15;
      nor[o + 2] = v.z;
      col[o] = tmpC.r;
      col[o + 1] = tmpC.g;
      col[o + 2] = tmpC.b;
      uv[(i * 4 + k) * 2] = corners[k][0] + 0.5;
      uv[(i * 4 + k) * 2 + 1] = corners[k][1] + 0.5;
    }
    idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/** Dark, smooth foliage core under the cards so the crown never reads as see-through. */
function core(detail: number, seed: number, base: THREE.Color): THREE.BufferGeometry {
  const g = blob(detail, seed, 0.3, 1.8);
  paint(g, (p, n, out) => {
    out.copy(base).multiplyScalar(0.42 + 0.22 * Math.max(0, n.y) + 0.06 * p.x);
  });
  return g;
}

export const SPECIES = {
  oak: 0x56733a, // deep summer green
  olive: 0x7f8c66, // silvery sage
  lime: 0x6f8a3a, // bright yellow-green
  hedge: 0x4a6634,
  box: 0x3f5a30,
  blossom: 0xd9c7b8,
} as const;

export function createPlants(k: Kit, M: Materials) {
  const { put } = k;
  const lite = k.lite;

  /** Broadleaf tree: curved tapered trunk, 4–6 branches, a leaf-card clump at each branch tip. */
  const tree = (x: number, z: number, s: number, seed: number, species: number = SPECIES.oak) => {
    const r = rng(Math.floor(seed * 1000) + 17);
    const base = new THREE.Color(species);
    const h = (2.5 + r() * 0.6) * s;
    const lx = (r() - 0.5) * 0.5 * s;
    const lz = (r() - 0.5) * 0.5 * s;
    const trunk = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.15, 0),
      new THREE.Vector3(lx * 0.2 + (r() - 0.5) * 0.12, h * 0.35, lz * 0.2),
      new THREE.Vector3(lx * 0.6, h * 0.7, lz * 0.6 + (r() - 0.5) * 0.12),
      new THREE.Vector3(lx, h, lz),
    ]);
    k.at(x, z, 0, () => {
      put(taperTube(trunk, (t) => (0.16 - 0.08 * t + 0.11 * Math.exp(-t * 14)) * s, lite ? 6 : 10, lite ? 6 : 10), M.bark, [0, 0, 0]);
      const crown: V3 = [lx, h + 1.0 * s, lz];
      const tips: V3[] = [];
      const nb = lite ? 4 : 5 + Math.floor(r() * 2);
      for (let i = 0; i < nb; i++) {
        const t0 = 0.6 + (0.38 * i) / nb;
        const b = trunk.getPointAt(t0);
        const a = seed * 2.1 + (i / nb) * Math.PI * 2 + r() * 0.5;
        const len = (1.2 + r() * 0.7) * s;
        const dir = new THREE.Vector3(Math.cos(a), 0.75 + r() * 0.6, Math.sin(a)).normalize();
        const mid = b.clone().addScaledVector(dir, len * 0.5).add(new THREE.Vector3(0, 0.15 * s, 0));
        const tip = b.clone().addScaledVector(dir, len).add(new THREE.Vector3(0, 0.3 * s, 0));
        put(taperTube(new THREE.CatmullRomCurve3([b, mid, tip]), (t) => (0.07 - 0.05 * t) * s, lite ? 3 : 5, lite ? 4 : 6), M.bark, [0, 0, 0]);
        tips.push([tip.x, tip.y, tip.z]);
      }
      tips.push([crown[0], crown[1] + 0.5 * s, crown[2]]);
      if (!lite) tips.push([crown[0] + (r() - 0.5) * s, crown[1] + 0.1 * s, crown[2] + (r() - 0.5) * s]);
      for (const [i, tp] of tips.entries()) {
        const rc = (0.85 + r() * 0.35) * s;
        const radii: V3 = [rc, rc * 0.78, rc];
        put(core(lite ? 1 : 2, seed * 10 + i, base), M.leafCore, tp, { s: [rc * 0.62, rc * 0.5, rc * 0.62] });
        put(leafCards(r, lite ? 10 : 38, tp, radii, rc * (lite ? 1.05 : 0.7), crown, base, 0.45), M.leaves, [0, 0, 0]);
      }
    });
    k.collide(0.5 * s, 3.0, 0.5 * s, x, 1.5, z);
  };

  /** Palm: ringed, gently curved trunk and a crown of drooping frond strips. */
  const palm = (x: number, z: number, s: number, seed: number) => {
    const r = rng(Math.floor(seed * 1000) + 5);
    const h = 6.0 * s;
    const bend = (r() - 0.5) * 0.9;
    const trunk = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.1, 0),
      new THREE.Vector3(bend * 0.25, h * 0.4, 0.05),
      new THREE.Vector3(bend * 0.7, h * 0.75, 0.1),
      new THREE.Vector3(bend, h, 0.12),
    ]);
    const segs = lite ? 18 : 48;
    k.at(x, z, r() * Math.PI * 2, () => {
      put(taperTube(trunk, (t) => (0.16 - 0.06 * t + 0.06 * Math.exp(-t * 10)) * s * (1 + 0.07 * Math.abs(Math.sin(t * 70))), segs, lite ? 6 : 10), M.bark, [0, 0, 0]);
      const top = trunk.getPointAt(1);
      const n = lite ? 8 : 13;
      const len = 2.7 * s;
      const wid = 0.8 * s;
      const along = lite ? 5 : 10;
      for (let i = 0; i < n; i++) {
        const g = new THREE.PlaneGeometry(wid, len, 2, along);
        g.translate(0, len / 2, 0);
        const p = g.attributes.position;
        const up = 0.55 + r() * 0.5;
        for (let j = 0; j < p.count; j++) {
          const yy = p.getY(j) / len;
          const xx = p.getX(j) / (wid / 2);
          // arch: rises then droops; leaflets fold down along the rib (V-section)
          p.setZ(j, Math.sin(yy * Math.PI * 0.5) * len * 0.95);
          p.setY(j, len * (up * yy - (yy * yy) * (up + 0.55)) - Math.abs(xx) * 0.12 * s);
        }
        g.computeVertexNormals();
        const nrm = g.attributes.normal;
        for (let j = 0; j < nrm.count; j++) nrm.setXYZ(j, nrm.getX(j) * 0.4, Math.abs(nrm.getY(j)) * 0.6 + 0.4, nrm.getZ(j) * 0.4);
        const c = new THREE.Color(0x6a7f3c).offsetHSL((r() - 0.5) * 0.04, 0, (r() - 0.5) * 0.08);
        paint(g, (pp, _n, out) => out.copy(c).multiplyScalar(0.8 + 0.25 * (pp.z / len)));
        put(g, M.fronds, [top.x, top.y, top.z], { r: [0, (i / n) * Math.PI * 2 + r() * 0.3, 0] });
      }
      put(core(1, seed, new THREE.Color(0x5a4a33)), M.leafCore, [top.x, top.y - 0.05, top.z], { s: [0.32 * s, 0.4 * s, 0.32 * s] });
    });
    k.collide(0.35, 3.0, 0.35, x, 1.5, z);
  };

  /** Rounded flowering or leafy shrub, a few clumps on the ground. */
  const bush = (x: number, z: number, s: number, seed: number, species: number = SPECIES.hedge, bloom = false) => {
    const r = rng(Math.floor(seed * 977) + 3);
    const base = new THREE.Color(species);
    const n = lite ? 2 : 3 + Math.floor(r() * 2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r();
      const d = i === 0 ? 0 : 0.3 * s;
      const rc = (i === 0 ? 0.55 : 0.4 + r() * 0.12) * s;
      const at: V3 = [x + Math.cos(a) * d, rc * 0.75, z + Math.sin(a) * d];
      put(core(lite ? 1 : 2, seed * 7 + i, base), M.leafCore, at, { s: [rc * 0.72, rc * 0.6, rc * 0.72] });
      put(leafCards(r, lite ? 6 : 22, at, [rc, rc * 0.8, rc], rc * 0.62, [x, rc * 0.4, z], base), M.leaves, [0, 0, 0]);
      if (bloom && !lite) put(leafCards(r, 6, at, [rc, rc * 0.8, rc], rc * 0.35, [x, rc * 0.4, z], new THREE.Color(SPECIES.blossom), 0.85), M.leaves, [0, 0, 0]);
    }
  };

  /** Clipped hedge from (x0, z0) to (x1, z1): overlapping blobs dressed with leaf cards. */
  const hedge = (x0: number, z0: number, x1: number, z1: number, h: number, depth: number, seed: number) => {
    const r = rng(seed);
    const base = new THREE.Color(SPECIES.box);
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(2, Math.round(len / (lite ? 0.9 : 0.55)));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const at: V3 = [x0 + (x1 - x0) * t, h * 0.52, z0 + (z1 - z0) * t];
      const rad: V3 = [Math.max(depth, len / n) * 0.62, h * 0.55, depth * 0.55];
      const ry = Math.atan2(z1 - z0, x1 - x0);
      put(core(lite ? 1 : 2, seed + i, base), M.leafCore, at, { s: [rad[0] * 1.05, rad[1], rad[2]], r: [0, -ry, 0] });
      put(leafCards(r, lite ? 5 : 14, at, [Math.abs(Math.cos(ry)) * rad[0] + Math.abs(Math.sin(ry)) * rad[2], rad[1], Math.abs(Math.sin(ry)) * rad[0] + Math.abs(Math.cos(ry)) * rad[2]], h * 0.32, [at[0], h * 0.3, at[2]], base, 0.75), M.leaves, [0, 0, 0]);
    }
  };

  /** Ornamental grass tuft: arching straw blades. */
  const tuft = (x: number, z: number, s: number, seed: number) => {
    const r = rng(seed);
    const n = lite ? 10 : 26;
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2;
      const lean = 0.25 + r() * 0.5;
      const hgt = (0.55 + r() * 0.45) * s;
      const w = 0.03 * s;
      c.setHSL(0.11 + r() * 0.05, 0.3 + r() * 0.15, 0.5 + r() * 0.14, THREE.SRGBColorSpace);
      const b = pos.length / 3;
      for (let j = 0; j <= 4; j++) {
        const t = j / 4;
        const out = Math.sin(t * Math.PI * 0.5) * lean * hgt;
        const y = hgt * (t - t * t * lean * 0.6);
        const ww = w * (1 - t);
        const px = Math.cos(a) * out;
        const pz = Math.sin(a) * out;
        pos.push(px - Math.sin(a) * ww, y, pz + Math.cos(a) * ww, px + Math.sin(a) * ww, y, pz - Math.cos(a) * ww);
        const shade = 0.6 + 0.4 * t;
        col.push(c.r * shade, c.g * shade, c.b * shade, c.r * shade, c.g * shade, c.b * shade);
        if (j < 4) idx.push(b + j * 2, b + j * 2 + 1, b + j * 2 + 2, b + j * 2 + 1, b + j * 2 + 3, b + j * 2 + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const nrm = g.attributes.normal;
    for (let j = 0; j < nrm.count; j++) nrm.setXYZ(j, nrm.getX(j) * 0.3, 0.9, nrm.getZ(j) * 0.3);
    put(g, M.plantLeaf, [x, 0, z]);
  };

  // ---------------------------------------------------------------- interior plants
  /** Planter: a turned pot with a rim and a soil disc, `h` tall; returns the soil height. */
  const pot = (r0: number, h: number, mat: THREE.Material) => {
    put(lathe(spline([[0, 0], [r0 * 0.78, 0.004], [r0 * 0.86, h * 0.3], [r0, h * 0.92], [r0 * 1.04, h], [r0 * 0.95, h * 1.005]], 10).concat([[r0 * 0.92, h * 0.93], [0, h * 0.9]]), k.seg(28)), mat, [0, 0, 0]);
    put(new THREE.CircleGeometry(r0 * 0.93, k.seg(20)).rotateX(-Math.PI / 2), M.soil, [0, h * 0.92, 0], { cast: false });
    return h * 0.92;
  };

  /** A smooth oval leaf, base at the origin pointing +y, with a folded midrib and a curl. */
  const leafGeo = (len: number, wid: number) => {
    const rows = lite ? 3 : 5;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let j = 0; j <= rows; j++) {
      const t = j / rows;
      const w = Math.sin(Math.min(1, t * 1.08) * Math.PI) * wid * 0.5 * (j === rows ? 0 : 1);
      const curl = t * t * len * 0.25;
      for (const sx of [-1, 0, 1]) pos.push(sx * w, t * len, -curl + (sx === 0 ? 0.012 * len : -Math.abs(sx) * w * 0.25));
      if (j < rows) {
        const b = j * 3;
        idx.push(b, b + 3, b + 1, b + 1, b + 3, b + 4, b + 1, b + 4, b + 2, b + 2, b + 4, b + 5);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };

  /** Fiddle-leaf fig style plant: stems with large glossy leaves. `s` scales a ~1.6 m plant. */
  const fig = (x: number, z: number, s: number, seed: number, potMat: THREE.Material = M.stonePot, y = 0.27) => {
    const r = rng(seed);
    k.at(x, z, r() * 6.28, () => {
      const soil = pot(0.2 * s, 0.38 * s, potMat);
      const stems = 3;
      for (let i = 0; i < stems; i++) {
        const a = (i / stems) * Math.PI * 2 + r();
        const hgt = (0.9 + r() * 0.45) * s;
        const top = new THREE.Vector3(Math.cos(a) * 0.18 * s, soil + hgt, Math.sin(a) * 0.18 * s);
        const c = new THREE.CatmullRomCurve3([new THREE.Vector3(0, soil - 0.02, 0), new THREE.Vector3(top.x * 0.3, soil + hgt * 0.5, top.z * 0.3), top]);
        put(taperTube(c, (t) => (0.014 - 0.008 * t) * s, 6, 5), M.bark, [0, 0, 0]);
        const leaves = lite ? 5 : 9;
        for (let j = 0; j < leaves; j++) {
          const t = 0.35 + (0.65 * j) / leaves;
          const p = c.getPointAt(t);
          const g = leafGeo((0.2 + 0.08 * t) * s, (0.13 + 0.05 * t) * s);
          const col = new THREE.Color(0x36502b).offsetHSL((r() - 0.5) * 0.03, -0.06, (r() - 0.5) * 0.05 + 0.03 * t);
          paint(g, (pp, _n, out) => out.copy(col).multiplyScalar(0.75 + 0.3 * (pp.y / (0.3 * s))));
          put(g, M.plantLeaf, [p.x, p.y, p.z], { r: [-0.5 - r() * 0.7, j * 2.4 + a, (r() - 0.5) * 0.5] });
        }
      }
    }, y);
  };

  /** Kentia-style palm in a planter: arching frond cards. */
  const potPalm = (x: number, z: number, s: number, seed: number, potMat: THREE.Material = M.ceramic, y = 0.27) => {
    const r = rng(seed);
    k.at(x, z, r() * 6.28, () => {
      const soil = pot(0.19 * s, 0.42 * s, potMat);
      const n = lite ? 6 : 11;
      for (let i = 0; i < n; i++) {
        const len = (0.9 + r() * 0.5) * s;
        const g = new THREE.PlaneGeometry(0.42 * s, len, 2, lite ? 4 : 7);
        g.translate(0, len / 2, 0);
        const p = g.attributes.position;
        const up = 0.25 + r() * 0.35;
        for (let j = 0; j < p.count; j++) {
          const t = p.getY(j) / len;
          p.setZ(j, Math.sin(t * Math.PI * 0.5) * len * (0.45 + up * 0.5));
          p.setY(j, len * (t * (1.25 - up * 0.3) - t * t * 0.55) - Math.abs(p.getX(j)) * 0.3);
        }
        g.computeVertexNormals();
        // Wind materials skip the back-face normal flip, so the arching (downward-facing) side would light near
        // black: bias every normal up, as the garden palms do.
        const nrm = g.attributes.normal;
        for (let j = 0; j < nrm.count; j++) nrm.setXYZ(j, nrm.getX(j) * 0.4, Math.abs(nrm.getY(j)) * 0.6 + 0.4, nrm.getZ(j) * 0.4);
        const col = new THREE.Color(0x4c6a30).offsetHSL((r() - 0.5) * 0.03, 0, (r() - 0.5) * 0.06);
        paint(g, (pp, _n, out) => out.copy(col).multiplyScalar(0.75 + 0.35 * (pp.y / len)));
        put(g, M.fronds, [0, soil, 0], { r: [0, (i / n) * Math.PI * 2 + r() * 0.4, 0] });
      }
    }, y);
  };

  /** Small posy of leafy stems for a vase mouth at local (0, y, 0). */
  const stems = (y: number, s: number, seed: number) => {
    const r = rng(seed);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + r();
      const tip = new THREE.Vector3(Math.cos(a) * 0.1 * s, y + (0.3 + r() * 0.15) * s, Math.sin(a) * 0.1 * s);
      const c = new THREE.CatmullRomCurve3([new THREE.Vector3(0, y - 0.1, 0), new THREE.Vector3(tip.x * 0.4, (y + tip.y) / 2, tip.z * 0.4), tip]);
      put(taperTube(c, () => 0.003 * s, 5, 4), M.walnut, [0, 0, 0]);
      for (let j = 0; j < 4; j++) {
        const p = c.getPointAt(0.45 + j * 0.17);
        const g = leafGeo(0.07 * s, 0.035 * s);
        paint(g, (_p, _n, out) => out.setHex(0x6b7d58));
        put(g, M.plantLeaf, [p.x, p.y, p.z], { r: [-0.9, j * 2.1 + a, 0] });
      }
    }
  };

  return { tree, palm, bush, hedge, tuft, fig, potPalm, stems };
}

/**
 * Instanced lawn blades: thin, tapered, pre-curved, normals bent toward the sky so the field shades
 * like the ground it stands on (no streaks). Golden-hour colour range.
 */
export function bladeGeometry(): THREE.BufferGeometry {
  const rows = 3;
  const pos: number[] = [];
  const nor: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= rows; j++) {
    const t = j / rows;
    const w = 0.024 * (1 - t) * (1 - t * 0.2);
    const z = t * t * 0.16; // pre-bend
    const shade = 0.5 + 0.55 * t;
    if (j < rows) {
      pos.push(-w, t, z, w, t, z);
      nor.push(-0.15, 0.95, 0.25, 0.15, 0.95, 0.25);
      col.push(shade, shade, shade, shade, shade, shade);
    } else {
      pos.push(0, t, z);
      nor.push(0, 0.95, 0.3);
      col.push(shade, shade, shade);
    }
  }
  idx.push(0, 1, 2, 1, 3, 2, 2, 3, 4, 3, 5, 4, 4, 5, 6);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  return g;
}
