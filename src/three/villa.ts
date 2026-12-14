import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries, mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  PLANTING,
  createCedarMaps,
  createConcreteMaps,
  createLawnTexture,
  createTravertineMaps,
  createWaterNormalMap,
  makeRand,
} from "./textures";

type Mode = "riseY" | "extendX" | "dropY" | "fade" | "scaleAll";

export interface VillaWorldRig {
  group: THREE.Group;
  update: (scrollProgress: number, elapsed: number) => void;
  /** Ground reveal radius in metres around the villa; the engine hands it to the plan sheet (inverted). */
  reveal: { value: number };
  dispose: () => void;
}

export interface VillaOptions {
  /** Mobile: coarser foliage. */
  lite?: boolean;
}

function band(p: number, start: number, end: number): number {
  const t = THREE.MathUtils.clamp((p - start) / Math.max(0.0001, end - start), 0, 1);
  return 1 - Math.pow(1 - t, 3);
}

const REVEAL_CENTRE = "vec2(0.2, 0.8)"; // the plinth's centre on the plan

/**
 * Ground reveal: alpha follows a soft, wavy circle of radius reveal.value (m) around the villa, so the lawn
 * grows out over the plan and the plan (invert) dissolves under it.
 */
export function revealMaterial(mat: THREE.Material, reveal: { value: number }, invert = false) {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uReveal = reveal;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vReveal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvReveal = (modelMatrix * vec4(transformed, 1.0)).xz;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uReveal;\nvarying vec2 vReveal;")
      .replace(
        "#include <alphamap_fragment>",
        `#include <alphamap_fragment>
        vec2 rq = vReveal - ${REVEAL_CENTRE};
        float rd = length(rq) + 1.1 * sin(rq.x * 0.7 + rq.y * 0.3) * sin(rq.y * 0.9 - rq.x * 0.2);
        float rk = 1.0 - smoothstep(uReveal - 6.0, uReveal, rd);
        diffuseColor.a *= ${invert ? "1.0 - rk" : "rk"};`,
      );
  };
  mat.customProgramCacheKey = () => (invert ? "reveal-out" : "reveal-in");
}

/** Box-projected UVs in tiles (metres / tile), so every face shares one texel density and nothing stretches. */
function worldUV(g: THREE.BufferGeometry, tile: number) {
  const p = g.attributes.position;
  const n = g.attributes.normal;
  const uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i));
    const ay = Math.abs(n.getY(i));
    const az = Math.abs(n.getZ(i));
    const [u, v] = ay >= ax && ay >= az ? [p.getX(i), p.getZ(i)] : ax >= az ? [p.getZ(i), p.getY(i)] : [p.getX(i), p.getY(i)];
    uv[i * 2] = u / tile;
    uv[i * 2 + 1] = v / tile;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

/** Rounded box standing on y (its base), centred on x/z. Small radii get one chamfer segment (≈1 px on screen). */
const rbox = (w: number, h: number, d: number, x: number, y: number, z: number, r = 0.035, seg = r >= 0.06 ? 2 : 1) =>
  new RoundedBoxGeometry(w, h, d, seg, r).translate(x, y + h / 2, z);

/** Rectangle in plan metres as a Shape/Path (shape y = −z, see extrudeUp). */
const rect = <T extends THREE.Path>(path: T, cx: number, cz: number, w: number, d: number): T => {
  path.moveTo(cx - w / 2, -(cz + d / 2));
  path.lineTo(cx + w / 2, -(cz + d / 2));
  path.lineTo(cx + w / 2, -(cz - d / 2));
  path.lineTo(cx - w / 2, -(cz - d / 2));
  path.closePath();
  return path;
};

/** Extrudes a plan shape upward from y0 to y0 + h with a chamfered edge all round (holes included). */
function extrudeUp(shape: THREE.Shape, h: number, bevel: number, y0 = 0) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: h - 2 * bevel,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 2,
    curveSegments: 1,
  });
  g.rotateX(-Math.PI / 2); // (x, y, z) → (x, z, −y): extrusion runs up, shape y maps to −z
  return g.translate(0, y0 + bevel, 0);
}

/** Paints a flat vertex colour over a geometry (for merged, vertex-coloured props). */
function paint(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex);
  const a = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < a.length; i += 3) c.toArray(a, i);
  g.setAttribute("color", new THREE.BufferAttribute(a, 3));
  return g;
}

/** Merges vertex-coloured parts; drops uv so cylinders, boxes and foliage share one layout. */
function mergeColoured(parts: THREE.BufferGeometry[]) {
  const ready = parts.map((g) => {
    g.deleteAttribute("uv");
    return g.index ? g : mergeVertices(g);
  });
  const out = mergeGeometries(ready)!;
  ready.forEach((g) => g.dispose());
  return out;
}

/** Smooth, deterministic 3D noise (sums of sines): enough to make foliage clumps organic, no texture fetch. */
const noise3 = (x: number, y: number, z: number, s: number) =>
  Math.sin(x * 1.7 + s) * Math.sin(y * 1.9 + s * 1.3) * Math.sin(z * 1.6 + s * 0.7) +
  0.5 * Math.sin(x * 3.9 - z * 2.3 + s * 2.1) * Math.sin(y * 4.2 + x * 1.1) +
  0.25 * Math.sin(x * 8.3 + y * 7.1 + s) * Math.sin(z * 9.2 - y * 5.3);

/**
 * Foliage mass: noise-displaced icosphere clumps [x, y, z, rx, ry, rz] merged into one smooth, vertex-coloured
 * geometry. Colour carries sky light on top, self-shadow inside the crown and a leafy speckle.
 */
function foliage(clumps: number[][], detail: number, seed: number, hex: number, amp: number, centre: THREE.Vector3) {
  const base = new THREE.Color(hex);
  const c = new THREE.Color();
  const v = new THREE.Vector3();
  const out: THREE.BufferGeometry[] = [];
  let reach = 0;
  for (const [x, y, z, rx, ry, rz] of clumps) reach = Math.max(reach, Math.hypot(x - centre.x, y - centre.y, z - centre.z) + Math.max(rx, ry, rz));
  const unit = new THREE.IcosahedronGeometry(1, detail).deleteAttribute("normal").deleteAttribute("uv");
  const sphere = mergeVertices(unit);
  unit.dispose();
  clumps.forEach(([x, y, z, rx, ry, rz], k) => {
    const g = sphere.clone();
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const s = seed + k * 3.1;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const d = 1 + amp * noise3(v.x * 1.6 + s, v.y * 1.6, v.z * 1.6 - s, s) + amp * 0.4 * noise3(v.x * 4.3, v.y * 4.3 + s, v.z * 4.3, s);
      v.set(x + v.x * rx * d, y + v.y * ry * d, z + v.z * rz * d);
      pos.setXYZ(i, v.x, v.y, v.z);
      const sky = THREE.MathUtils.smoothstep(v.y - centre.y, -reach * 0.9, reach * 0.8);
      const inner = THREE.MathUtils.clamp(v.distanceTo(centre) / reach, 0.35, 1);
      const speck = 1 + 0.22 * noise3(v.x * 5.5, v.y * 5.5, v.z * 5.5, s * 2);
      c.copy(base).multiplyScalar((0.42 + 0.7 * sky) * (0.55 + 0.45 * inner) * speck);
      c.toArray(col, i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    // Lean each normal toward the crown's outward direction: the clumps light as one soft canopy, not as balls.
    const nrm = g.attributes.normal;
    const o = new THREE.Vector3();
    for (let i = 0; i < nrm.count; i++) {
      o.fromBufferAttribute(pos, i).sub(centre).normalize().multiplyScalar(0.7);
      v.fromBufferAttribute(nrm, i).multiplyScalar(0.3).add(o).normalize();
      nrm.setXYZ(i, v.x, v.y, v.z);
    }
    out.push(g);
  });
  sphere.dispose();
  return out;
}

/**
 * Leaf sprays over the clumps' outer shell: small bent diamond cards facing out of the crown, each with its own
 * tone, so a crown reads as layered foliage around a darker core instead of a smooth mass. Normals lean out of
 * the crown centre (soft canopy light) but keep part of each card's tilt, which gives leaves their sparkle.
 * One indexed geometry (position, normal, colour) that merges with the core and trunk.
 */
function leaves(
  clumps: number[][],
  count: number,
  [len, wid]: [number, number],
  rand: () => number,
  hex: number,
  alt: number,
  centre: THREE.Vector3,
  droop = 0.35,
) {
  const pos = new Float32Array(count * 12);
  const nrm = new Float32Array(count * 12);
  const col = new Float32Array(count * 12);
  const idx = new Uint32Array(count * 6);
  const base = new THREE.Color(hex);
  const other = new THREE.Color(alt);
  const c = new THREE.Color();
  const u = new THREE.Vector3();
  const p = new THREE.Vector3();
  const out = new THREE.Vector3();
  const n = new THREE.Vector3();
  const t = new THREE.Vector3();
  const b = new THREE.Vector3();
  const v = new THREE.Vector3();
  const lean = new THREE.Vector3();
  // Crown extent for the sky and depth terms; clumps picked by surface area.
  let reach = 0;
  const area: number[] = [];
  for (const [x, y, z, rx, ry, rz] of clumps) {
    reach = Math.max(reach, Math.hypot(x - centre.x, y - centre.y, z - centre.z) + Math.max(rx, ry, rz));
    area.push((area.at(-1) ?? 0) + rx * ry + ry * rz + rx * rz);
  }
  const total = area.at(-1)!;
  for (let i = 0; i < count; i++) {
    const pick = rand() * total;
    const [x, y, z, rx, ry, rz] = clumps[area.findIndex((a) => a >= pick)];
    // Uniform direction, a little denser on top where the light lands; leaves sit just inside and outside the shell.
    const cy = Math.min(1, 2 * rand() - 1 + 0.15 * rand());
    const phi = rand() * Math.PI * 2;
    const sy = Math.sqrt(1 - cy * cy);
    u.set(sy * Math.cos(phi), cy, sy * Math.sin(phi));
    const shell = 0.9 + 0.2 * rand();
    p.set(x + u.x * rx * shell, y + u.y * ry * shell, z + u.z * rz * shell);
    out.copy(p).sub(centre).normalize().multiplyScalar(0.4).addScaledVector(u, 0.6).normalize();
    // Card normal: outward, tilted at random up to ~55°; the long axis droops toward the ground.
    n.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(1.6).add(out).normalize();
    t.set(0, -droop, 0).add(v.set(rand() - 0.5, rand() - 0.5, rand() - 0.5));
    t.addScaledVector(n, -t.dot(n)).normalize();
    b.crossVectors(n, t);
    const l = len * (0.75 + 0.5 * rand());
    const w = wid * (0.75 + 0.5 * rand());
    const o = i * 12;
    // base, side +, tip, side -: the sides lift along the normal, a shallow fold down the midrib.
    v.copy(p).addScaledVector(t, -l * 0.5).toArray(pos, o);
    v.copy(p).addScaledVector(b, w * 0.5).addScaledVector(n, w * 0.18).toArray(pos, o + 3);
    v.copy(p).addScaledVector(t, l * 0.5).toArray(pos, o + 6);
    v.copy(p).addScaledVector(b, -w * 0.5).addScaledVector(n, w * 0.18).toArray(pos, o + 9);
    lean.copy(n).multiplyScalar(0.3).addScaledVector(out, 0.7).normalize();
    for (let k = 0; k < 4; k++) lean.toArray(nrm, o + k * 3);
    // Tone: sky light on top, darker deep in the crown, per-leaf jitter and a share of the alternate tone.
    const sky = THREE.MathUtils.smoothstep(p.y - centre.y, -reach * 0.9, reach * 0.8);
    const inner = THREE.MathUtils.clamp(p.distanceTo(centre) / reach, 0.35, 1);
    c.copy(base).lerp(other, rand() < 0.2 ? 0.4 + 0.4 * rand() : 0.15 * rand());
    c.multiplyScalar((0.5 + 0.65 * sky) * (0.6 + 0.4 * inner) * (0.86 + 0.28 * rand()));
    for (let k = 0; k < 4; k++) c.toArray(col, o + k * 3);
    const q = i * 4;
    idx.set([q, q + 2, q + 1, q, q + 3, q + 2], i * 6); // front face along +n
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}

/** Shrinks clumps toward their own centres (the dark core under a shell of leaves). */
const core = (clumps: number[][], k: number) => clumps.map(([x, y, z, rx, ry, rz]) => [x, y, z, rx * k, ry * k, rz * k]);

interface Item {
  at: [number, number, number];
  ry?: number;
  s?: number;
  start: number;
  end: number;
}

/**
 * Builds the PBR villa, estate walls, motor court, trees and a lawn that grows out over the vellum plan,
 * aligned 1:1 with the plan (textures.ts). Static parts are merged per (material, band) and repeated parts are
 * instanced, so the whole world is ~50 draw calls. Yields between steps of a few ms (CPU only, no GL), so a
 * caller can spread the build over idle slices (build.ts runs the steps).
 */
export function* villaSteps({ lite = false }: VillaOptions = {}): Generator<void, VillaWorldRig, void> {
  const group = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const own = <T extends { dispose: () => void }>(d: T): T => {
    disposables.push(d);
    return d;
  };
  const reveal = { value: -8 };
  const rand = makeRand(4242);

  // ------------------------------------------------------------------ materials
  // Each map set is drawn once per page (memoised), so these steps are free on later builds.
  const trav = createTravertineMaps();
  yield;
  const conc = createConcreteMaps();
  yield;
  const cedar = createCedarMaps();
  yield;
  const waterA = own(createWaterNormalMap());
  const waterB = own(waterA.clone()); // same pixels, second layer at another scale and drift
  yield;
  const lawnTex = own(createLawnTexture());
  yield;
  for (const m of [trav, conc, cedar]) Object.values(m).forEach(own);
  waterA.repeat.set(1 / 2.2, 1 / 2.2);
  waterB.repeat.set(1 / 1.1, 1 / 1.3);

  const travertineMat = own(
    new THREE.MeshStandardMaterial({ ...trav, normalScale: new THREE.Vector2(0.7, 0.7), roughness: 1, metalness: 0 }),
  );
  const limestoneMat = own(
    new THREE.MeshStandardMaterial({ ...trav, color: 0xebe5d9, normalScale: new THREE.Vector2(0.9, 0.9), roughness: 1.1, metalness: 0 }),
  );
  const concreteMat = own(
    new THREE.MeshStandardMaterial({ ...conc, normalScale: new THREE.Vector2(0.8, 0.8), roughness: 1, metalness: 0 }),
  );
  const estateMat = own(
    new THREE.MeshStandardMaterial({ ...trav, color: 0xa39a88, normalScale: new THREE.Vector2(1, 1), roughness: 1.1 }),
  );
  const cedarMat = own(
    new THREE.MeshStandardMaterial({ ...cedar, normalScale: new THREE.Vector2(0.6, 0.6), roughness: 1, metalness: 0 }),
  );
  const bronzeMat = own(new THREE.MeshStandardMaterial({ color: 0x2b241d, roughness: 0.34, metalness: 0.85, envMapIntensity: 1.3 }));
  // No transmission: it costs a second scene pass per frame. Reflections come from the environment.
  const glassMat = own(
    new THREE.MeshStandardMaterial({
      color: 0x93b3ae,
      roughness: 0.04,
      metalness: 0.35,
      transparent: true,
      opacity: 0,
      envMapIntensity: 2.2,
      depthWrite: false,
    }),
  );
  const waterMat = own(
    new THREE.MeshPhysicalMaterial({
      color: 0x2c8a8c,
      roughness: 0.05,
      metalness: 0,
      ior: 1.33,
      normalMap: waterA,
      normalScale: new THREE.Vector2(0.22, 0.22),
      clearcoat: 1,
      clearcoatRoughness: 0.03,
      clearcoatNormalMap: waterB,
      clearcoatNormalScale: new THREE.Vector2(0.18, 0.18),
      transparent: true,
      opacity: 0,
      envMapIntensity: 1.4,
      depthWrite: false,
    }),
  );
  const skyMat = own(new THREE.MeshStandardMaterial({ color: 0xa7bcbd, roughness: 0.12, metalness: 0.55, envMapIntensity: 2 }));
  const tileMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0 }));
  const glowMat = own(new THREE.MeshStandardMaterial({ color: 0xffdca8, emissive: 0xffb35c, emissiveIntensity: 0, roughness: 0.4 }));
  const propMat = own(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0 }));
  // Ground under the reveal writes no depth: where it is still invisible (alpha 0) it must not hide the plan sheet,
  // which sits just below the court and the lawn's swell and draws after them.
  const lawnMat = own(
    new THREE.MeshStandardMaterial({ map: lawnTex, vertexColors: true, roughness: 0.96, metalness: 0, transparent: true, depthWrite: false }),
  );
  const pavingMat = own(
    new THREE.MeshStandardMaterial({
      ...trav,
      color: 0xa29a8c,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughness: 1.1,
      transparent: true,
      depthWrite: false,
    }),
  );
  revealMaterial(lawnMat, reveal);
  revealMaterial(pavingMat, reveal);
  // UV tile per material (metres per texture repeat)
  const tile = new Map<THREE.Material, number>([
    [travertineMat, 4.8],
    [limestoneMat, 4.8],
    [estateMat, 3.6],
    [concreteMat, 2.4],
    [pavingMat, 2.4],
    [cedarMat, 1],
  ]);

  // ------------------------------------------------------------------ merged static parts
  interface Bucket {
    geos: THREE.BufferGeometry[];
    mat: THREE.Material;
    start: number;
    end: number;
    mode: Mode;
    pivot: THREE.Vector3;
    shadow: boolean;
  }
  const buckets = new Map<string, Bucket>();
  /** Adds world-space geometry to the merged mesh for (material, band, mode, pivot). */
  const put = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    start: number,
    end: number,
    mode: Mode = "riseY",
    pivot: [number, number, number] = [0, 0, 0],
    shadow = true,
  ) => {
    const key = `${mat.uuid}|${start}|${end}|${mode}|${pivot}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { geos: [], mat, start, end, mode, pivot: new THREE.Vector3(...pivot), shadow }));
    b.geos.push(geo);
  };

  interface Animated {
    obj: THREE.Object3D;
    start: number;
    end: number;
    mode: Mode;
    y0: number;
  }
  const animated: Animated[] = [];

  // ------------------------------------------------------------------ instanced parts
  interface Inst {
    mesh: THREE.InstancedMesh;
    items: Item[];
    mode: Mode;
    last: Float32Array;
  }
  const insts: Inst[] = [];
  /** Repeated part: geometry modelled around its own base point; each item has a band of its own. */
  const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, items: Item[], mode: Mode = "scaleAll", tint?: (i: number) => number) => {
    const mesh = new THREE.InstancedMesh(own(geo), mat, items.length);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false; // instances start at scale 0, which would freeze a tiny bounding sphere
    if (tint) {
      const c = new THREE.Color();
      items.forEach((_, i) => mesh.setColorAt(i, c.setScalar(tint(i))));
    }
    group.add(mesh);
    insts.push({ mesh, items, mode, last: new Float32Array(items.length).fill(-1) });
  };

  const gBase = 0.42;
  const gH = 3.2;
  const uBase = gBase + gH;
  const uWallBase = uBase + 0.5;
  const uH = 2.85;
  const roofBase = uWallBase + uH;
  const G: [number, number, number] = [0, gBase, 0];
  const U: [number, number, number] = [0, uWallBase, 0];

  yield;
  // ============================================================================
  // BEAT 1 (0.02 - 0.14): plinth with the pool cut in, steps, coping, pool shell
  // ============================================================================
  const POOL = { x: 2.6, z: 3.6, w: 7.4, d: 2.7 };
  const plinth = rect(new THREE.Shape(), 0.2, 0.8, 14.4, 9.6);
  plinth.holes.push(rect(new THREE.Path(), POOL.x, POOL.z, POOL.w, POOL.d));
  put(extrudeUp(plinth, gBase, 0.04), travertineMat, 0.02, 0.12);
  // even 14 cm risers up to the plinth top (gBase)
  put(rbox(1.8, 0.28, 2.6, -7.6, 0, 1.4, 0.03), travertineMat, 0.02, 0.12);
  put(rbox(1.1, 0.14, 2.6, -8.3, 0, 1.4, 0.03), travertineMat, 0.02, 0.12);
  const coping = rect(new THREE.Shape(), POOL.x, POOL.z, POOL.w + 0.5, POOL.d + 0.4);
  coping.holes.push(rect(new THREE.Path(), POOL.x, POOL.z, POOL.w, POOL.d));
  put(extrudeUp(coping, 0.06, 0.018, gBase - 0.005), limestoneMat, 0.04, 0.14);

  // Pool shell: pale tile, deepening toward the middle. Inset 1 cm from the plinth's cut faces.
  {
    const floorY = 0.04;
    const w = POOL.w - 0.02;
    const d = POOL.d - 0.02;
    const shell = [
      new THREE.PlaneGeometry(w, d, 16, 6).rotateX(-Math.PI / 2).translate(POOL.x, floorY, POOL.z),
      new THREE.PlaneGeometry(w, gBase - floorY).translate(POOL.x, (gBase + floorY) / 2, POOL.z - d / 2),
      new THREE.PlaneGeometry(w, gBase - floorY).rotateY(Math.PI).translate(POOL.x, (gBase + floorY) / 2, POOL.z + d / 2),
      new THREE.PlaneGeometry(d, gBase - floorY).rotateY(Math.PI / 2).translate(POOL.x - w / 2, (gBase + floorY) / 2, POOL.z),
      new THREE.PlaneGeometry(d, gBase - floorY).rotateY(-Math.PI / 2).translate(POOL.x + w / 2, (gBase + floorY) / 2, POOL.z),
    ];
    const shallow = new THREE.Color(0xa9dcd6);
    const deep = new THREE.Color(0x3f8f93);
    const c = new THREE.Color();
    for (const g of shell) {
      const pos = g.attributes.position;
      const col = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const edge = Math.min(POOL.w / 2 - Math.abs(pos.getX(i) - POOL.x), POOL.d / 2 - Math.abs(pos.getZ(i) - POOL.z));
        const depth = THREE.MathUtils.smoothstep(edge, 0, 1.1) * (1 - (pos.getY(i) - floorY) / (gBase - floorY));
        c.lerpColors(shallow, deep, depth).toArray(col, i * 3);
      }
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      put(g, tileMat, 0.02, 0.12, "riseY", [0, 0, 0], false);
    }
  }

  yield;
  // ============================================================================
  // BEAT 2 (0.10 - 0.30): ground floor walls, columns, cedar screen
  // ============================================================================
  put(rbox(11.4, gH, 0.38, -1.1, gBase, -3.6), limestoneMat, 0.1, 0.22, "riseY", G);
  put(rbox(0.38, gH, 6.8, -6.8, gBase, -0.2), concreteMat, 0.12, 0.24, "riseY", G);
  put(rbox(3.6, gH, 0.38, -5.0, gBase, 3.2), concreteMat, 0.14, 0.25, "riseY", G);
  put(rbox(0.42, gH, 2.8, 4.6, gBase, -2.2), limestoneMat, 0.15, 0.26, "riseY", G);

  inst(
    rbox(0.2, gH, 0.2, 0, 0, 0, 0.03),
    bronzeMat,
    [
      [4.6, 1.8],
      [1.4, 1.8],
      [-2.2, 1.8],
      [4.6, -0.6],
    ].map(([x, z], i) => ({ at: [x, gBase, z], start: 0.16 + i * 0.02, end: 0.27 + i * 0.01 })),
    "riseY",
  );

  // Vertical cedar screen over the entry wing's front wall, sweeping in left to right
  {
    const n = 30;
    inst(
      rbox(0.05, gH - 0.1, 0.07, 0, 0, 0, 0.012, 1),
      cedarMat,
      Array.from({ length: n }, (_, i) => ({ at: [-6.7 + (i * 3.4) / (n - 1), gBase + 0.05, 3.43], start: 0.15 + i * 0.003, end: 0.24 + i * 0.003 })),
      "riseY",
    );
  }

  yield;
  // ============================================================================
  // BEAT 3 (0.24 - 0.40): interior partitions, floating stair, built-ins
  // ============================================================================
  put(rbox(0.22, gH, 5.4, -2.2, gBase, -0.9), concreteMat, 0.24, 0.34, "riseY", G);
  put(rbox(0.22, gH, 3.2, 1.4, gBase, -2.0), concreteMat, 0.26, 0.36, "riseY", G);
  inst(
    rbox(0.34, 0.07, 1.25, 0, 0, 0, 0.02),
    cedarMat,
    Array.from({ length: 9 }, (_, s) => ({ at: [-1.85 + s * 0.32, gBase + 0.28 + s * 0.34, -2.75], start: 0.28 + s * 0.012, end: 0.38 + s * 0.01 })),
  );
  put(rbox(2.6, 0.92, 1.0, -0.4, gBase, -1.2, 0.04), limestoneMat, 0.3, 0.39, "riseY", G);
  put(rbox(2.4, 0.76, 1.0, 2.7, gBase, -1.6, 0.04), cedarMat, 0.32, 0.4, "riseY", G);

  yield;
  // ============================================================================
  // BEAT 4 (0.38 - 0.55): cantilever beams, upper slabs
  // ============================================================================
  inst(
    rbox(7.8, 0.24, 0.22, 0, 0, 0, 0.03),
    bronzeMat,
    [-1.6, 0.2, 2.0, 2.9].map((z, i) => ({ at: [1.6, uBase, z], start: 0.38 + i * 0.02, end: 0.48 + i * 0.015 })),
    "extendX",
  );
  put(rbox(8.2, 0.34, 5.1, 1.7, uBase + 0.18, 0.6, 0.07), limestoneMat, 0.44, 0.55, "riseY", [0, uBase + 0.18, 0]);
  put(rbox(4.8, 0.3, 5.6, -4.4, uBase + 0.18, -0.8, 0.07), limestoneMat, 0.43, 0.54, "riseY", [0, uBase + 0.18, 0]);

  yield;
  // ============================================================================
  // BEAT 5 (0.52 - 0.69): upper walls, framed glazing with mullions and transoms
  // ============================================================================
  put(rbox(7.8, uH, 0.32, 1.6, uWallBase, -1.8), concreteMat, 0.52, 0.62, "riseY", U);
  put(rbox(0.32, uH, 4.8, -2.2, uWallBase, 0.6), limestoneMat, 0.53, 0.63, "riseY", U);
  put(rbox(0.2, uH, 3.6, 1.8, uWallBase, 0.0), concreteMat, 0.55, 0.64, "riseY", U);

  /** A glazed run from a to b (along x if axis = "x", else z) at the fixed other coordinate: frame + pane. */
  const glazing = (
    axis: "x" | "z",
    a: number,
    b: number,
    at: number,
    y: number,
    h: number,
    mullions: number[],
    frame: [number, number],
    pane: [number, number],
    pivot: [number, number, number],
  ) => {
    const len = b - a;
    const mid = (a + b) / 2;
    const bar = (l: number, hh: number, t: number, c: number, yy: number, r = 0.012) =>
      axis === "x" ? rbox(l, hh, t, c, yy, at, r, 1) : rbox(t, hh, l, at, yy, c, r, 1);
    const bars = [bar(len, 0.07, 0.14, mid, y), bar(len, 0.1, 0.14, mid, y + h - 0.1), bar(len, 0.05, 0.1, mid, y + h * 0.78)];
    for (const m of mullions) bars.push(bar(0.06, h, 0.12, m, y));
    for (const g of bars) put(g, bronzeMat, frame[0], frame[1], "riseY", pivot);
    put(bar(len, h - 0.16, 0.025, mid, y + 0.07, 0.008), glassMat, pane[0], pane[1], "fade", pivot, false);
  };
  glazing("x", -2.1, 4.5, 1.8, gBase, gH, [-0.4, 3.0], [0.54, 0.65], [0.57, 0.69], G);
  glazing("z", -0.5, 1.7, 4.6, gBase, gH, [0.6], [0.54, 0.65], [0.57, 0.69], G);
  glazing("x", -2.05, 5.45, 2.95, uWallBase, uH, [-0.25, 1.6, 3.5, 5.42], [0.58, 0.67], [0.6, 0.69], U);
  glazing("z", -1.65, 2.95, 5.45, uWallBase, uH, [-0.1, 1.4], [0.58, 0.67], [0.6, 0.69], U);

  {
    // Vertical cedar screen over the upper storey's east bay, front and side
    const slat = rbox(0.05, uH - 0.12, 0.07, 0, 0, 0, 0.012, 1);
    const items: Item[] = [];
    for (let i = 0; i < 17; i++) items.push({ at: [3.62 + i * 0.112, uWallBase + 0.06, 3.06], start: 0.62 + i * 0.003, end: 0.7 + i * 0.003 });
    for (let i = 0; i < 20; i++) items.push({ at: [5.56, uWallBase + 0.06, 2.9 - i * 0.112], ry: Math.PI / 2, start: 0.67 + i * 0.003, end: 0.75 + i * 0.003 });
    inst(slat, cedarMat, items, "riseY");
  }

  yield;
  // ============================================================================
  // BEAT 6 (0.64 - 0.80): roof with parapet and sedum, soffit, timber deck, pergola, balustrade
  // ============================================================================
  const R: [number, number, number] = [0, roofBase, 0];
  put(rbox(9.4, 0.32, 6.2, 1.8, roofBase, 0.6, 0.09), limestoneMat, 0.64, 0.75, "dropY", R);
  const parapet = rect(new THREE.Shape(), 1.8, 0.6, 9.3, 6.1);
  parapet.holes.push(rect(new THREE.Path(), 1.8, 0.6, 8.9, 5.7));
  put(extrudeUp(parapet, 0.14, 0.03, roofBase + 0.3), limestoneMat, 0.64, 0.75, "dropY", R);
  // Two rooflights over the living pavilion: bronze kerbs, glass lids
  for (const x of [0.2, 3.4]) {
    put(rbox(1.3, 0.16, 2.1, x, roofBase + 0.3, 0.4, 0.03), bronzeMat, 0.72, 0.8, "riseY", [0, roofBase + 0.3, 0]);
    put(rbox(1.16, 0.03, 1.96, x, roofBase + 0.45, 0.4, 0.01, 1), skyMat, 0.72, 0.8, "riseY", [0, roofBase + 0.3, 0]);
  }

  inst(
    rbox(0.12, 0.06, 4.8, 0, 0, 0, 0.015, 1),
    cedarMat,
    Array.from({ length: 34 }, (_, i) => ({ at: [-2.0 + i * 0.22, uBase - 0.04, 0.6], start: 0.66 + i * 0.002, end: 0.74 + i * 0.002 })),
    "riseY",
  );

  // West terrace: cedar deck, bronze pergola whose louvers rake the deck with stripes of sun
  const deckY = uBase + 0.48;
  put(rbox(4.6, 0.04, 5.4, -4.4, deckY, -0.8, 0.01, 1), cedarMat, 0.6, 0.7, "riseY", [0, deckY, 0]);
  // Louver tops flush with the roof slab's top (roofBase + 0.32): beam 0.18 and louver 0.14 sit on the posts.
  const pH = roofBase - deckY;
  for (const [x, z] of [
    [-6.62, 1.85],
    [-6.62, -3.45],
    [-2.5, -3.45],
  ])
    put(rbox(0.1, pH, 0.1, x, deckY, z, 0.02, 1), bronzeMat, 0.67, 0.76, "riseY", [0, deckY, 0]);
  for (const x of [-6.62, -2.5]) put(rbox(0.1, 0.18, 5.5, x, deckY + pH, -0.8, 0.02, 1), bronzeMat, 0.67, 0.76, "riseY", [0, deckY, 0]);
  inst(
    rbox(4.3, 0.14, 0.045, 0, 0, 0, 0.012, 1),
    cedarMat,
    Array.from({ length: 14 }, (_, i) => ({ at: [-4.56, deckY + pH + 0.18, -3.3 + i * 0.4], start: 0.68 + i * 0.005, end: 0.76 + i * 0.005 })),
  );
  put(rbox(4.6, 0.99, 0.025, -4.4, deckY, 2.0, 0.008, 1), glassMat, 0.69, 0.78, "fade", [0, deckY, 0], false);
  put(rbox(4.6, 0.05, 0.07, -4.4, deckY + 0.99, 2.0, 0.015, 1), bronzeMat, 0.7, 0.78, "riseY", [0, deckY, 0]);

  yield;
  // ============================================================================
  // BEAT 7 (0.74 - 0.90): water, warm interior, loungers, planting
  // ============================================================================
  const water = new THREE.Mesh(
    own(new THREE.PlaneGeometry(POOL.w, POOL.d).rotateX(-Math.PI / 2).translate(POOL.x, gBase - 0.05, POOL.z)),
    waterMat,
  );
  water.receiveShadow = true;
  group.add(water);
  animated.push({ obj: water, start: 0.74, end: 0.84, mode: "fade", y0: 0 });

  const glow = new THREE.Mesh(
    own(mergeGeometries([rbox(6.2, 0.06, 2.6, 1.2, gBase + gH - 0.12, -0.5, 0.02, 1), rbox(5.8, 0.06, 2.8, 1.7, uWallBase + uH - 0.12, 0.6, 0.02, 1)])!),
    glowMat,
  );
  group.add(glow);
  const interior1 = new THREE.PointLight(0xffb56b, 0, 16, 1.5);
  interior1.position.set(1.2, 2.2, -0.4);
  const interior2 = new THREE.PointLight(0xffb56b, 0, 16, 1.5);
  interior2.position.set(2.2, 5.6, 0.8);
  group.add(interior1, interior2);

  {
    // Teak lounger with an oatmeal cushion and a raised back, modelled along +z
    const parts = [
      paint(rbox(0.66, 0.2, 1.95, 0, 0.06, 0, 0.04), 0x6b4a32),
      paint(rbox(0.6, 0.08, 1.35, 0, 0.26, 0.28, 0.035), 0xe8e1d2),
      paint(rbox(0.6, 0.08, 0.62, 0, 0, 0, 0.035).rotateX(0.95).translate(0, 0.42, -0.62), 0xe8e1d2), // rises toward the head end
    ];
    for (const [x, z] of [
      [-0.06, 0.92],
      [0.06, -0.92],
    ])
      parts.push(paint(rbox(0.6, 0.06, 0.05, x, 0, z, 0.015, 1), 0x3d2b1e));
    inst(
      mergeColoured(parts),
      propMat,
      [-2.3, -3.3, -4.3].map((x, i) => ({ at: [x, gBase, 4.55], start: 0.78 + i * 0.015, end: 0.86 + i * 0.01 })),
    );
  }

  const detail = lite ? 2 : 3;
  yield;
  {
    // Olive: a gnarled two-limb trunk under a broad, silvery, clumped crown
    const centre = new THREE.Vector3(0, 2.75, 0);
    // A broad dome of small clumps on a jittered shell, flatter underneath
    const clumps: number[][] = [[0, 2.75, 0, 1.05, 0.8, 1.0]];
    for (let i = 0; i < 13; i++) {
      const a = i * 2.39996 + rand() * 0.4; // golden angle
      const up = 0.15 + 0.85 * ((i + 0.5) / 13);
      const rr = 1.25 * Math.sqrt(1 - up * up * 0.6);
      const r = 0.45 + rand() * 0.25;
      clumps.push([Math.cos(a) * rr, 2.35 + up * 1.15, Math.sin(a) * rr, r, r * 0.78, r]);
    }
    const bark = 0x5a4636;
    const trunk = [
      paint(new THREE.CylinderGeometry(0.1, 0.19, 1.7, 8, 3).translate(0, 0.85, 0), bark),
      paint(new THREE.CylinderGeometry(0.06, 0.11, 1.4, 7, 2).translate(0, 0.7, 0).rotateZ(0.5).translate(0.05, 1.45, 0.05), bark),
      paint(new THREE.CylinderGeometry(0.05, 0.1, 1.3, 7, 2).translate(0, 0.65, 0).rotateX(-0.45).rotateZ(-0.3).translate(-0.05, 1.5, 0), bark),
    ];
    inst(
      mergeColoured([...trunk, ...foliage(core(clumps, 0.86), detail - 1, 1.7, 0x5c6743, 0.2, centre), leaves(clumps, lite ? 1300 : 3200, [0.22, 0.075], rand, 0x7f8b62, 0xa5ad8f, centre)]),
      propMat,
      PLANTING.olives.map(([x, z, s], i) => ({ at: [x, 0, z], s, ry: rand() * Math.PI * 2, start: 0.76 + i * 0.015, end: 0.88 })),
      "scaleAll",
      () => 0.9 + rand() * 0.18,
    );
  }
  yield;
  {
    // Italian cypress: a tall, tight flame of stacked clumps on a short trunk
    const centre = new THREE.Vector3(0, 3.0, 0);
    const clumps = [
      [0, 1.4, 0, 0.62, 1.1, 0.62],
      [0.05, 2.6, -0.03, 0.58, 1.1, 0.58],
      [-0.03, 3.8, 0.04, 0.48, 1.0, 0.48],
      [0.02, 4.85, 0, 0.34, 0.85, 0.34],
      [0, 5.6, 0.01, 0.16, 0.45, 0.16],
    ];
    inst(
      mergeColoured([
        paint(new THREE.CylinderGeometry(0.07, 0.11, 0.8, 7, 1).translate(0, 0.4, 0), 0x4a3a2c),
        ...foliage(core(clumps, 0.9), detail - 1, 3.3, 0x2c4228, 0.14, centre),
        leaves(clumps, lite ? 900 : 2000, [0.18, 0.07], rand, 0x3c5636, 0x52693c, centre, 1.4), // upright sprays
      ]),
      propMat,
      PLANTING.cypresses.map(([x, z, s], i) => ({ at: [x, 0, z], s, ry: rand() * Math.PI * 2, start: 0.78 + i * 0.008, end: 0.9 })),
      "scaleAll",
      () => 0.88 + rand() * 0.2,
    );
  }
  yield;
  {
    // Clipped shrubs (pittosporum balls)
    const centre = new THREE.Vector3(0, 0.45, 0);
    const clumps = [
      [0, 0.45, 0, 0.5, 0.42, 0.5],
      [0.28, 0.38, 0.12, 0.34, 0.3, 0.34],
      [-0.22, 0.36, -0.16, 0.32, 0.28, 0.32],
    ];
    inst(
      mergeColoured([...foliage(core(clumps, 0.88), 1, 5.9, 0x5f6c4a, 0.16, centre), leaves(clumps, lite ? 320 : 700, [0.12, 0.055], rand, 0x84936a, 0x9aa878, centre)]),
      propMat,
      PLANTING.shrubs.map(([x, z, s], i) => ({ at: [x, 0, z], s, ry: rand() * Math.PI * 2, start: 0.8 + i * 0.004, end: 0.9 })),
      "scaleAll",
      () => 0.85 + rand() * 0.25,
    );
  }

  yield;
  // ============================================================================
  // BEAT 8 (0.56 - 0.86): the world — lawn grows out over the plan, motor court, estate walls
  // ============================================================================
  {
    const seg = lite ? 48 : 72;
    const g = own(new THREE.PlaneGeometry(90, 90, seg, seg).rotateX(-Math.PI / 2));
    const pos = g.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const lawn = new THREE.Color(0x6a8a45);
    const meadow = new THREE.Color(0x707a4c);
    const ink = new THREE.Color(0x0b100d);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const r = Math.hypot(x, z);
      const swell = THREE.MathUtils.smoothstep(r, 16, 30) * (Math.sin(x * 0.14) * Math.cos(z * 0.11) + 1) * 0.9;
      pos.setY(i, -0.005 + swell); // grounded objects stand at y 0
      c.lerpColors(lawn, meadow, THREE.MathUtils.smoothstep(r, 11, 22));
      // Broad mottling out of step with the texture's 18 m tile, so the tiling never reads as a grid
      c.multiplyScalar(1 + 0.05 * (Math.sin(x * 0.31 + 1.2) * Math.sin(z * 0.27 - 0.4) + 0.5 * Math.sin(x * 0.67 - z * 0.53 + 2.1)));
      c.lerp(ink, THREE.MathUtils.smoothstep(r, 15, 28));
      c.toArray(col, i * 3);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    const lawnMesh = new THREE.Mesh(g, lawnMat);
    lawnMesh.receiveShadow = true;
    group.add(lawnMesh);

    const court = new THREE.PlaneGeometry(9.2, 6.2).rotateX(-Math.PI / 2).translate(-7.6, 0.015, 6.2);
    worldUV(court, tile.get(pavingMat)!);
    const courtMesh = new THREE.Mesh(own(court), pavingMat);
    courtMesh.receiveShadow = true;
    // Ground first among the transparents: water, glass and the plan all blend over it.
    lawnMesh.renderOrder = courtMesh.renderOrder = -1;
    group.add(courtMesh);
    animated.push({ obj: lawnMesh, start: 0.56, end: 0.56, mode: "fade", y0: 0 }, { obj: courtMesh, start: 0.56, end: 0.56, mode: "fade", y0: 0 });
  }
  // Estate walls with a projecting coping, and gate piers at the motor court
  const wall = (w: number, d: number, x: number, z: number, h = 1.0) => {
    put(rbox(w, h, d, x, 0, z, 0.03), estateMat, 0.6, 0.8);
    put(rbox(w + 0.08, 0.07, d + 0.08, x, h, z, 0.02, 1), estateMat, 0.6, 0.8);
  };
  wall(26, 0.35, 0, -9.2);
  wall(0.35, 18.4, 13.0, 0);
  wall(0.35, 16.0, -13.0, -1.2);
  wall(17.0, 0.35, 4.5, 9.2, 0.8);
  put(rbox(0.6, 1.35, 0.6, -4.0, 0, 9.2, 0.04), estateMat, 0.62, 0.8);
  put(rbox(0.6, 1.35, 0.6, -13.0, 0, 6.8, 0.04), estateMat, 0.62, 0.8);

  // ------------------------------------------------------------------ finalize merged buckets
  for (const b of buckets.values()) {
    yield;
    const geos = b.geos.map((g) => {
      const flat = g.index ? g.toNonIndexed() : g;
      if (flat !== g) g.dispose();
      if (!flat.attributes.color) worldUV(flat, tile.get(b.mat) ?? 1);
      else flat.deleteAttribute("uv");
      return flat;
    });
    const merged = own(mergeGeometries(geos)!);
    geos.forEach((g) => g.dispose());
    merged.translate(-b.pivot.x, -b.pivot.y, -b.pivot.z);
    const mesh = new THREE.Mesh(merged, b.mat);
    mesh.position.copy(b.pivot);
    mesh.castShadow = b.shadow;
    mesh.receiveShadow = true;
    group.add(mesh);
    animated.push({ obj: mesh, start: b.start, end: b.end, mode: b.mode, y0: b.pivot.y });
  }

  // ============================================================================
  // UPDATE LOOP
  // ============================================================================
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const yAxis = new THREE.Vector3(0, 1, 0);
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();

  const update = (scrollProgress: number, elapsed: number) => {
    // The group itself stays visible: hiding it drops the interior lights from the light count, which
    // recompiles every shader on the first built frame. At p = 0 every part is hidden by its band anyway.
    const p = THREE.MathUtils.clamp(scrollProgress, 0, 1);

    for (const a of animated) {
      const k = a.start === a.end ? (p >= a.start ? 1 : 0) : band(p, a.start, a.end);
      a.obj.visible = k > 0.001;
      if (!a.obj.visible) continue;
      const o = a.obj;
      if (a.mode === "riseY") o.scale.set(1, k, 1);
      else if (a.mode === "extendX") o.scale.set(k, 1, 1);
      else if (a.mode === "scaleAll") o.scale.setScalar(k);
      else if (a.mode === "fade") o.scale.set(1, 0.92 + 0.08 * k, 1);
      else {
        o.position.y = a.y0 + (1 - k) * 1.4;
        o.scale.set(1, k, 1);
      }
    }

    for (const g of insts) {
      let dirty = false;
      let any = false;
      g.items.forEach((it, i) => {
        const k = band(p, it.start, it.end);
        any ||= k > 0.001;
        if (k === g.last[i]) return;
        g.last[i] = k;
        dirty = true;
        const s = (it.s ?? 1) * (k > 0.001 ? 1 : 0);
        if (g.mode === "riseY") scl.set(s, s * k, s);
        else if (g.mode === "extendX") scl.set(s * k, s, s);
        else scl.setScalar(s * k);
        q.setFromAxisAngle(yAxis, it.ry ?? 0);
        g.mesh.setMatrixAt(i, m4.compose(pos.set(...it.at), q, scl));
      });
      g.mesh.visible = any;
      if (dirty) g.mesh.instanceMatrix.needsUpdate = true;
    }

    glassMat.opacity = 0.34 * band(p, 0.57, 0.69);
    waterMat.opacity = 0.86 * band(p, 0.74, 0.84);
    waterA.offset.set(elapsed * 0.018, elapsed * 0.011);
    waterB.offset.set(elapsed * -0.013, elapsed * 0.017);

    const glowK = band(p, 0.76, 0.88);
    glowMat.emissiveIntensity = glowK * 1.7;
    glow.visible = glowK > 0.001; // ceiling panels float before the walls rise
    interior1.intensity = glowK * 40;
    interior2.intensity = glowK * 44;

    // The lawn grows out from the plinth to the horizon
    reveal.value = -8 + band(p, 0.56, 0.86) * 44;
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return { group, update, reveal, dispose };
}

