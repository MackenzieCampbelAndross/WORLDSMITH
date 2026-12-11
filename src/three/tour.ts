// The landing's one WebGL engine: the hero's brick build and the Explore tour in one stage,
// scene and camera. The bricks lay Casa Verdant on a drawn plan, flatten to the clay model and hand over, on the same
// frame and pose, to the live world, whose colour, light and garden then come in as the camera starts its rail. Owns
// the light rig, post chain, reveal uniforms, runtime snapshots and the per-frame projection of pins/eye hotspots.
// Load only through import(): three stays lazy. The world's CPU side (build, staging, static batching, shadow proxies)
// is assembled in idle slices by prewarm(); createTour() adds the GPU work.
import * as THREE from "three";
import { RectAreaLightUniformsLib } from "three/examples/jsm/lights/RectAreaLightUniformsLib.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { createStage } from "./stage";
import { buildWorldAsync, ROOMS, SUN_DIRECTION, type World } from "./world";
import { addTourStaging } from "./staging";
import { TOUR_VIEWS } from "./views";
import { createRail, ROOF_Y } from "./path";
import { BAND, CLAY_R_FN, createBrickLayer, type BrickLayer } from "./bricks";
import { CLAY, CLAY_GROUND, fit as planFit, fov as planFov } from "./plan";
import { STOP_PART, STOPS, TOUR, dwellAt, stopAt, stopStart } from "@/content/rooms";
import { BUILD, HERO_P } from "@/content/hero";
import { damp, RATE } from "@/lib/ease";

export interface TourFrame {
  /** Smoothed progress the camera is at; the UI keys off this, not raw scroll. */
  q: number;
  /** Camera heading (rad): 0 looks down −z, positive turns left. */
  yaw: number;
  pitch: number;
  /** Camera position on the minimap, 0..1 across and down. */
  mu: number;
  mv: number;
  /** [x, y, onScreen] in CSS px per pin, STOPS order. */
  pins: Float32Array;
  /** The current stop's eye hotspot: [x, y, onScreen]. */
  eye: Float32Array;
}

export interface Shots {
  /** Top-view clay map, 400×248 (object URL; the caller revokes it). */
  map: string;
  /** One 16:9 still per stop (STOPS order; object URLs). */
  rooms: string[];
}

/** Brick count and the landed count at build progress e (HUD counter). */
export interface BrickInfo {
  total: number;
  laid: (e: number) => number;
}

export interface TourOptions {
  container: HTMLElement;
  lite: boolean;
  reduced: boolean;
  onFrame: (f: TourFrame) => void;
  /** Start the world at once and hold the loader for it (up to BOOT_WAIT); Save-Data / 2g pass false. */
  eager: boolean;
  /** GPU work (context, links, uploads) waits for this: the loader's drawing plays on clean frames first. */
  start?: Promise<unknown>;
  /** The brick build is on screen (and, eager, the world is ready or BOOT_WAIT ran out): the loader waits for it. */
  onBricks: (info: BrickInfo) => void;
  /** The world is linked and uploaded: the build can hand over to it. */
  onLive: () => void;
  /** Reduced motion: a cut lands in 140 ms, flash the paper veil now. */
  onVeil: () => void;
  onLost: () => void;
  onRestored: () => void;
}

/** Page scroll positions (px): the build runs over h0..h1 (hero), the tour over t0..t1 (Explore). */
export interface Track {
  h0: number;
  h1: number;
  t0: number;
  t1: number;
}

export interface Tour {
  /** Page scroll (px). The camera follows it on one critically damped spring, build and tour alike. */
  setScroll: (y: number) => void;
  setTrack: (t: Track) => void;
  /** Autoplayed share of the build (0..BUILD.intro.to). */
  setIntro: (i: number) => void;
  /** Bricks released at or before e `cut` land at progress `at` or later (when the intro stops). */
  land: (cut: number, at: number) => void;
  /** Starts the world: CPU assembly, then links and uploads in scroll lulls. Idempotent. */
  warm: () => void;
  /** Renders the minimap and room stills, one per few frames, encoded off the main thread (after the world is up). */
  shots: () => Promise<Shots>;
  /** Parked: no frames (another engine has the screen), GPU state kept so resuming costs nothing. */
  park: (on: boolean) => void;
  /**
   * Draws the view at page scroll `at` (default: the last setScroll, settled) into a 2D canvas, held on screen while
   * a disposed engine rebuilds.
   */
  snapshot: (into: HTMLCanvasElement, at?: number) => boolean;
  dispose: () => void;
}

const PAPER = 0xecece2;
const HAZE = 0xd8c3a4;
const VEIL_S = 0.14; // reduced motion: the cut lands at the veil's peak
/** Phone portrait interiors: vertical lens (degrees) and downward view shift (fraction of the height). */
const PORTRAIT = { fov: 80, lift: 0.05 };
// Minimap view: world z runs across, world x up (200×124 tile).
const MAP = { z0: -12.8, z1: 10.2, x: 7.13 };
const MAP_W = 400;
const MAP_H = 248;
/** Shadow casters live on this layer only; the shadow pass sees them, the cameras never do. */
const SHADOW_LAYER = 1;
/** Shadow frustum: the plot, its garden and the trees that throw shade onto it. */
const SHADOW_BOX = new THREE.Box3(new THREE.Vector3(-14, -0.3, -18), new THREE.Vector3(14, 9.5, 14));
/** The house's own footprint (proxy roles: "house" inside it, "plot" for the rest of the garden). */
const HOUSE = new THREE.Box3(new THREE.Vector3(-6.8, -1, -8.8), new THREE.Vector3(6.8, 12, 8.8));

let ltcReady = false;
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);
const aborted = () => new DOMException("Aborted", "AbortError");
/** Dev timeline marks (tour:*), for correlating long tasks with engine phases. */
const mark = (name: string) => void (process.env.NODE_ENV !== "production" && performance.mark(`tour:${name}`));

/**
 * Waits for an idle slice (or 50 ms at most) so CPU assembly rarely takes a frame from the page. While the
 * visitor scrolls nonstop there is no idle time, and a longer cap left the world unbuilt for ~10 s.
 */
const slice = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const go = () => (signal.aborted ? reject(aborted()) : resolve());
    if (typeof requestIdleCallback === "function") requestIdleCallback(go, { timeout: 50 });
    else setTimeout(go, 0);
  });

/** Reduced motion: discrete stops; the first is the clay model on the opening pose. */
function snap(q: number) {
  if (q < TOUR.pins) return 0;
  if (q < TOUR.walk) return (TOUR.pins + TOUR.dive) / 2;
  const s = stopAt(q);
  return s ? dwellAt(s.i) : 0.98;
}

// ---- ACES (three's fit) and its exact inverse: fogged ground and the clay backdrop land on the page's paper.
const ACES_IN = new THREE.Matrix3().set(0.59719, 0.35458, 0.04823, 0.076, 0.90834, 0.01566, 0.0284, 0.13383, 0.83777);
const ACES_OUT = new THREE.Matrix3().set(1.60475, -0.53108, -0.07367, -0.10208, 1.10813, -0.00605, -0.00327, -0.07276, 1.07602);
const IN_INV = ACES_IN.clone().invert();
const OUT_INV = ACES_OUT.clone().invert();
const fitInv = (y: number) => {
  const a = 1 - 0.983729 * y;
  const b = 0.0245786 - 0.432951 * y;
  const c = -(0.000090537 + 0.238081 * y);
  return (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
};
const untoneV = new THREE.Vector3();
/** Linear colour that ACES at `exposure` maps to `target` (linear). */
function untone(target: THREE.Color, exposure: number, out: THREE.Color) {
  const v = untoneV.set(target.r, target.g, target.b).applyMatrix3(OUT_INV);
  v.set(fitInv(v.x), fitInv(v.y), fitInv(v.z))
    .applyMatrix3(IN_INV)
    .multiplyScalar(0.6 / exposure);
  return out.setRGB(v.x, v.y, v.z);
}

/**
 * Final pass (desktop): AO multiply, ACES, sRGB, then a CSS-filter-style grade
 * (contrast 1.07, saturate 1.06) and a ±0.5 LSB dither so fog and sky gradients never band.
 */
const FINISH = {
  name: "TourFinish",
  uniforms: {
    tDiffuse: { value: null },
    tAO: { value: null },
    aoMix: { value: 0 },
    exposure: { value: 1 },
  },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tAO;
    uniform float aoMix;
    uniform float exposure;
    varying vec2 vUv;
    vec3 fit(vec3 v) {
      vec3 a = v * (v + 0.0245786) - 0.000090537;
      vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
      return a / b;
    }
    void main() {
      const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
      const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float ao = texture2D(tAO, vUv).r;
      // Depth-rebuilt normals can go NaN on silhouettes (mullions, leaves): treat as unoccluded, never as black.
      ao = isnan(ao) || isinf(ao) ? 1.0 : clamp(ao, 0.0, 1.0);
      c = any(isnan(c)) ? vec3(0.0) : max(c, 0.0);
      c *= mix(1.0, ao, aoMix);
      c = clamp(OUT * fit(IN * (c * exposure / 0.6)), 0.0, 1.0);
      c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
      c = (c - 0.5) * 1.07 + 0.5;
      c = mix(vec3(dot(c, vec3(0.213, 0.715, 0.072))), c, 1.06);
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      gl_FragColor = vec4(c + (n - 0.5) / 255.0, 1.0);
    }`,
};

/** Worker source: flips GL's bottom-up rows and encodes a JPEG with OffscreenCanvas. Replies blob: null on failure. */
const ENCODER = `onmessage = async (e) => {
  const { id, w, h, px } = e.data;
  try {
    const src = new Uint8ClampedArray(px), row = w * 4, img = new ImageData(w, h);
    for (let y = 0; y < h; y++) img.data.set(src.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    const c = new OffscreenCanvas(w, h);
    c.getContext("2d").putImageData(img, 0, 0);
    postMessage({ id, blob: await c.convertToBlob({ type: "image/jpeg", quality: 0.82 }) });
  } catch {
    postMessage({ id, blob: null });
  }
};`;

// ---------------------------------------------------------------- CPU assembly (prewarm)

interface Kit {
  lite: boolean;
  world: World;
  unstage: () => void;
  /** Meshes hidden in clay (garden, street, sky). */
  exterior: THREE.Object3D[];
  merged: THREE.BufferGeometry[];
  /** Merged shadow-only proxies on SHADOW_LAYER; userData.role: "house" | "plot" | "roof" | "ext". */
  casters: THREE.Mesh[];
  casterMats: THREE.Material[];
}

function disposeKit(k: Kit) {
  k.unstage();
  k.world.dispose();
  k.merged.forEach((g) => g.dispose());
  k.casters.forEach((m) => m.geometry.dispose());
  k.casterMats.forEach((m) => m.dispose());
}

async function assemble(lite: boolean, signal: AbortSignal, onProgress: (p: number) => void): Promise<Kit> {
  let world: World | null = null;
  let unstage: (() => void) | null = null;
  const merged: THREE.BufferGeometry[] = [];
  const casterMats: THREE.Material[] = [];
  try {
    world = await buildWorldAsync({ lite, signal, onProgress: (p) => onProgress(p * 0.7) });
    onProgress(0.7);
    await slice(signal);
    unstage = addTourStaging(world.root);
    // The practical lamps (world + staging) would put eleven point lights into every shader; the tour lights
    // rooms with its own rig instead.
    const lamps: THREE.Light[] = [];
    world.root.traverse((o) => void ((o as THREE.PointLight).isPointLight && lamps.push(o as THREE.Light)));
    lamps.forEach((l) => l.removeFromParent());
    await slice(signal);

    // Clay mode shows the house alone on an endless paper floor: hide the garden, street and sky.
    const exterior: THREE.Object3D[] = [];
    const plot = new THREE.Box3(new THREE.Vector3(-7.3, -1, -12.2), new THREE.Vector3(7.3, 9, 9.4));
    const box = new THREE.Box3();
    const size = new THREE.Vector3();
    const centre = new THREE.Vector3();
    world.root.updateMatrixWorld(true);
    world.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !o.visible) return; // lite's hidden grass and clouds stay hidden
      if ((o as THREE.InstancedMesh).isInstancedMesh) return void exterior.push(o);
      // world.ts zones its merged pieces itself (house and porch "in", roof, or a garden side).
      const zone = o.userData.zone as string | undefined;
      if (zone) return void (zone !== "in" && zone !== "roof" && exterior.push(o));
      box.setFromObject(o).getSize(size);
      const m = mesh.material as THREE.Material;
      if (size.x > 300) {
        if (m.side === THREE.BackSide) exterior.push(o); // sky; the ground plane stays to catch shadows
      } else if (!plot.containsPoint(box.getCenter(centre))) exterior.push(o);
    });
    await slice(signal);

    // Lite never ticks the world (no sway on mobile), so everything static can merge: ≤ 200 calls.
    const w = world;
    const moving = movers(w.root, () => {
      if (lite) return;
      w.update(0.37);
      w.update(0.71);
    });
    // Proxies before batching: each caster is classified on its own (a merged mesh spans house and garden).
    const casters = await proxies(w.root, w.roofGroup, new Set(exterior), casterMats, signal);
    onProgress(0.9);
    merged.push(...(await batch(w.root, w.roofGroup, exterior, moving, signal)));
    onProgress(1);
    return { lite, world, unstage, exterior, merged, casters, casterMats };
  } catch (e) {
    unstage?.();
    world?.dispose();
    merged.forEach((g) => g.dispose());
    casterMats.forEach((m) => m.dispose());
    throw e;
  }
}

let pending: {
  lite: boolean;
  ac: AbortController;
  kit: Promise<Kit>;
  progress: (p: number) => void;
} | null = null;

function start(lite: boolean) {
  const ac = new AbortController();
  const entry = {
    lite,
    ac,
    progress: (() => {}) as (p: number) => void,
    kit: null as unknown as Promise<Kit>,
  };
  entry.kit = assemble(lite, ac.signal, (p) => entry.progress(p));
  entry.kit.catch(() => undefined);
  return entry;
}

/** Starts assembling the world in idle slices (call while the visitor is still in the hero). Idempotent. */
export function prewarm(lite: boolean) {
  if (pending?.lite === lite) return;
  release();
  pending = start(lite);
}

/** Drops a prewarmed world nobody took (unmount). */
export function release() {
  if (!pending) return;
  const p = pending;
  pending = null;
  p.ac.abort();
  p.kit.then(disposeKit, () => undefined);
}

function take(lite: boolean, signal: AbortSignal, onProgress: (p: number) => void): Promise<Kit> {
  const p = pending?.lite === lite ? pending : start(lite);
  if (p === pending) pending = null;
  else release();
  p.progress = onProgress;
  const stop = () => p.ac.abort();
  signal.addEventListener("abort", stop, { once: true });
  return p.kit.finally(() => signal.removeEventListener("abort", stop));
}

/** What moves, found by ticking the world once and diffing transforms (world.ts keeps its own structure). */
function movers(root: THREE.Group, tick: () => void) {
  const pose = (o: THREE.Object3D) => [...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()];
  const before = new Map<THREE.Object3D, number[]>();
  root.traverse((o) => before.set(o, pose(o)));
  tick();
  const moving = new Set<THREE.Object3D>();
  root.traverse((o) => {
    const b = before.get(o);
    const now = pose(o);
    if (!b || now.some((x, i) => Math.abs(x - b[i]) > 1e-6)) moving.add(o);
    // Shadow maps only refresh on scene changes, so whatever drives off (the cars) would leave its shadow behind.
    if (b && Math.hypot(now[0] - b[0], now[1] - b[1], now[2] - b[2]) > 0.01) o.traverse((c) => (c.castShadow = false));
  });
  return moving;
}

/**
 * Static batching: merges every mesh that never moves into one mesh per
 * material and role (roof, clay-hidden exterior, the rest). What moves is found by ticking the world
 * once and diffing transforms, so world.ts keeps its own structure. Returns the merged geometries.
 */
async function batch(root: THREE.Group, roof: THREE.Group, exterior: THREE.Object3D[], moving: Set<THREE.Object3D>, signal: AbortSignal): Promise<THREE.BufferGeometry[]> {
  root.updateMatrixWorld(true);

  const ext = new Set(exterior);
  const buckets = new Map<string, THREE.Mesh[]>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || (o as THREE.InstancedMesh).isInstancedMesh || Array.isArray(m.material) || m.morphTargetInfluences) return;
    let inRoof = false;
    for (let p: THREE.Object3D | null = o; p && p !== root; p = p.parent) {
      if (moving.has(p) || !p.visible) return;
      if (p === roof) inRoof = true;
    }
    const g = m.geometry;
    // Meshes without kit anchors merge with kit meshes (they get fixed anchors), so anchors cost no draw calls.
    const attrs = new Set(Object.keys(g.attributes)).add("aAnchor");
    const key = [m.material.uuid, +m.castShadow, +m.receiveShadow, inRoof ? "roof" : ext.has(o) ? "ext" : "in", [...attrs].sort().join(), !!g.index].join("|");
    const list = buckets.get(key);
    if (list) list.push(m);
    else buckets.set(key, [m]);
  });

  const made: THREE.BufferGeometry[] = [];
  let t = performance.now();
  try {
    for (const [key, list] of buckets) {
      if (list.length < 2) continue;
      const parts = list.map((m) => {
        const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        if (!g.attributes.aAnchor) g.setAttribute("aAnchor", new THREE.BufferAttribute(new Int16Array(g.attributes.position.count * 4), 4));
        return g;
      });
      const geometry = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geometry) continue;
      const mesh = new THREE.Mesh(geometry, list[0].material);
      mesh.castShadow = list[0].castShadow;
      mesh.receiveShadow = list[0].receiveShadow;
      (key.includes("|roof|") ? roof : root).add(mesh);
      for (const m of list) {
        m.removeFromParent();
        if (ext.delete(m)) ext.add(mesh);
      }
      made.push(geometry);
      if (performance.now() - t > 8) {
        await slice(signal);
        t = performance.now();
      }
    }
  } catch (e) {
    made.forEach((g) => g.dispose());
    throw e;
  }
  exterior.splice(0, exterior.length, ...ext);
  return made;
}

/**
 * Shadow proxies: every static caster's positions merged into one mesh per role and face mode. A shadow
 * refresh (clay swap, roof toggle) then costs a handful of draw calls instead of one per caster.
 * The source meshes stop casting; the proxies live on SHADOW_LAYER, which no camera renders.
 */
async function proxies(root: THREE.Group, roof: THREE.Group, ext: Set<THREE.Object3D>, mats: THREE.Material[], signal: AbortSignal): Promise<THREE.Mesh[]> {
  root.updateMatrixWorld(true);
  const sources: Array<{ mesh: THREE.Mesh; key: string }> = [];
  const box = new THREE.Box3();
  const centre = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.castShadow || (o as THREE.InstancedMesh).isInstancedMesh) return;
    let inRoof = false;
    for (let p: THREE.Object3D | null = o; p; p = p.parent) {
      if (!p.visible) return;
      if (p === roof) inRoof = true;
    }
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const double = list.some((m) => m.side === THREE.DoubleSide);
    sources.push({
      mesh,
      key: `${inRoof ? "roof" : ext.has(o) ? "ext" : HOUSE.containsPoint(box.setFromObject(o).getCenter(centre)) ? "house" : "plot"}|${double ? "double" : "front"}|${mesh.geometry.index ? "i" : "n"}`,
    });
  });

  const groups = new Map<string, THREE.BufferGeometry[]>();
  let t = performance.now();
  for (const { mesh, key } of sources) {
    const src = mesh.geometry;
    const pos = src.attributes.position;
    const arr = new Float32Array(pos.count * 3);
    if (pos instanceof THREE.BufferAttribute && pos.itemSize === 3 && pos.array instanceof Float32Array) arr.set(pos.array.subarray(0, pos.count * 3));
    else for (let i = 0; i < pos.count; i++) arr.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(arr, 3));
    // Pieces keep their anchors (world space, as the merged kit meshes are), so their shadows drop and grow with them.
    if (!key.startsWith("roof")) {
      const an = src.attributes.aAnchor;
      g.setAttribute("aAnchor", new THREE.BufferAttribute(an ? (an.array as Int16Array).slice(0, pos.count * 4) : new Int16Array(pos.count * 4), 4));
    }
    if (src.index) g.setIndex(src.index.clone());
    g.applyMatrix4(mesh.matrixWorld);
    const list = groups.get(key);
    if (list) list.push(g);
    else groups.set(key, [g]);
    mesh.castShadow = false;
    if (performance.now() - t > 8) {
      await slice(signal);
      t = performance.now();
    }
  }

  const front = new THREE.MeshBasicMaterial();
  const double = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  mats.push(front, double);
  const out: THREE.Mesh[] = [];
  for (const [key, list] of groups) {
    const geometry = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geometry) continue;
    const proxy = new THREE.Mesh(geometry, key.includes("|double|") ? double : front);
    proxy.castShadow = true;
    proxy.layers.set(SHADOW_LAYER);
    proxy.matrixAutoUpdate = false;
    proxy.userData.role = key.split("|")[0];
    out.push(proxy);
    await slice(signal);
  }
  return out;
}

// ---------------------------------------------------------------- Clay → colour reveal

/**
 * Shared reveal uniforms: clay weight (1 clay, 0 colour; scales the front's clay band), the reveal front's radius
 * from the house centre (m), the sky's clay weight and its clay colour.
 */
interface Reveal {
  clay: { value: number };
  front: { value: number };
  sky: { value: number };
  paper: { value: THREE.Color };
}

const glslColor = (hex: number) => {
  const c = new THREE.Color(hex);
  return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;
};
/** Clay by height: the ground keeps the build's table tone, the house standing on it the plaster. */
const CLAY_AT = `mix(${glslColor(CLAY_GROUND)}, ${glslColor(CLAY)}, smoothstep(0.0, 0.15, vClayP.y))`;
/** The garden and street grow in table tone (not as white shapes) until colour reaches them. */
const CLAY_EXT_AT = glslColor(CLAY_GROUND);

/** Front radius (m) at reveal weight c: colour starts at the house centre at once, the house is in by c ≈ 0.35, the street by 0.75. */
const frontAt = (c: number) => (c >= 1 ? 1e5 : -1.5 + 60 * c + 400 * c ** 6); // -1.5: clayR wobbles that far below 0


// Kit pieces carry aAnchor (kit.ts: xyz cm, w PIECE kind). As the wavy radial front passes a piece's anchor, furniture
// drops in from above with a short settle and garden pieces grow from their base. Unanchored garden geometry (grass
// instances, merged ground pieces) grows per instance or per vertex.
const PIECE_DECL = /* glsl */ `
  attribute vec4 aAnchor;
  uniform float uFront;
  uniform float uExt;
  ${CLAY_R_FN}
  #ifdef CLAY_R
  varying vec3 vClayP;
  #endif`;
const PIECE_VERTEX = /* glsl */ `
  vec4 mvPosition = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
  #endif
  #ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelMatrix * mvPosition;
  #ifdef CLAY_R
  vClayP = mvPosition.xyz;
  #endif
  if (aAnchor.w > 0.5) {
    vec3 a = aAnchor.xyz * 0.01;
    float ra = clayR(a.xz);
    if (aAnchor.w < 1.5) {
      // Drop: falls 1.6 m (gravity), lands, one small squash-and-hop; scaled up from nothing as it starts.
      float h = fract(sin(dot(a.xz, vec2(12.9898, 78.233))) * 43758.5453);
      float t = clamp((uFront - ra - 2.5 * h - 3.0 * clamp(a.y, 0.0, 1.5)) / 7.0, 0.0, 1.0);
      float u = min(t / 0.7, 1.0);
      float s = clamp((t - 0.7) / 0.3, 0.0, 1.0);
      float hop = sin(3.14159 * s) * (1.0 - s);
      float k = smoothstep(0.0, 0.3, t);
      mvPosition.xyz = a + (mvPosition.xyz - a) * vec3(k, k * (1.0 - 0.14 * hop), k);
      mvPosition.y += 1.6 * (1.0 - u * u) + 0.06 * hop;
    } else {
      float g = smoothstep(0.0, 1.0, clamp((uFront - ra) / 5.0, 0.0, 1.0));
      mvPosition.xyz = a + (mvPosition.xyz - a) * g;
    }
  }
  else if (uExt > 0.5) {
    #ifdef USE_INSTANCING
    vec3 o = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float g = smoothstep(0.0, 1.0, clamp((uFront - clayR(o.xz)) / 5.0, 0.0, 1.0));
    mvPosition.xyz = o + (mvPosition.xyz - o) * g;
    #else
    float g = smoothstep(0.0, 1.0, clamp((uFront - clayR(mvPosition.xz)) / 5.0, 0.0, 1.0));
    mvPosition.y = mvPosition.y * g - 0.25 * (1.0 - g);
    #endif
  }
  mvPosition = viewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;`;
/** Geometry without aAnchor (world.ts's own meshes, the ground) reads as fixed. */
const NO_ANCHOR = { aAnchor: [0, 0, 0, 0] };

/** House or garden (garden: unanchored geometry grows too) is a per-material uniform, so both share one program. */
const pieceVertex = (s: THREE.WebGLProgramParametersWithUniforms, R: Reveal, ext: boolean, defines: string) => {
  s.uniforms.uFront = R.front;
  s.uniforms.uExt = { value: ext ? 1 : 0 };
  s.vertexShader = s.vertexShader.replace("#include <common>", `#include <common>\n${defines}${PIECE_DECL}`).replace("#include <project_vertex>", PIECE_VERTEX);
};

/**
 * Patches a world material (once, before its first compile) for the reveal: behind the front it mixes from the clay
 * model (albedo, roughness, metalness, normal detail, emission and sheen; glass opaque) to its own colour, and its
 * pieces drop in / grow (ext: unanchored garden geometry grows too). Chains the material's own hook (wind, lawn,
 * glass) and extends its program key. House, garden and kept finishes differ by uniforms only: one program each.
 */
function clayify(mat: THREE.Material, R: Reveal, ext: boolean) {
  const base = mat.customProgramCacheKey();
  const prev = mat.onBeforeCompile;
  // Frames, glass, floors and timber keep their finish in clay (the brick layer shows them in colour up to the hand-off).
  const keep = !ext && !!mat.userData.clayKeep;
  (mat as THREE.Material & { defaultAttributeValues?: object }).defaultAttributeValues = NO_ANCHOR;
  mat.onBeforeCompile = (s, r) => {
    prev.call(mat, s, r);
    s.uniforms.uClay = R.clay;
    s.uniforms.uKeep = { value: keep ? 1 : 0 };
    pieceVertex(s, R, ext, "#define CLAY_R\n");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>\nuniform float uClay;\nuniform float uFront;\nuniform float uExt;\nuniform float uKeep;\nvarying vec3 vClayP;\n${CLAY_R_FN}`)
      .replace(
        "#include <emissivemap_fragment>",
        `float kc = (1.0 - uKeep) * uClay * smoothstep(uFront - ${BAND.toFixed(1)}, uFront, clayR(vClayP.xz));
        diffuseColor = mix(diffuseColor, vec4(mix(${CLAY_AT}, ${CLAY_EXT_AT}, uExt), 1.0), kc);
        roughnessFactor = mix(roughnessFactor, 0.9, kc);
        metalnessFactor *= 1.0 - kc;
        normal = normalize(mix(normal, nonPerturbedNormal, kc));
        #include <emissivemap_fragment>
        totalEmissiveRadiance *= 1.0 - kc;`,
      )
      .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n#ifdef USE_SHEEN\nmaterial.sheenColor *= 1.0 - kc;\n#endif");
  };
  mat.customProgramCacheKey = () => `${base}|clay`;
}

/** Shadow depth for the world's proxies: their pieces drop and grow with the same front, so shadows follow them. */
function pieceDepth(R: Reveal, ext: boolean) {
  const m = new THREE.MeshDepthMaterial();
  (m as THREE.Material & { defaultAttributeValues?: object }).defaultAttributeValues = NO_ANCHOR;
  m.onBeforeCompile = (s) => pieceVertex(s, R, ext, "");
  m.customProgramCacheKey = () => "piece-depth";
  return m;
}

// ---------------------------------------------------------------- GPU engine

/** Scroll smoothing (1/s): one critically damped spring on the page scroll drives the build and the tour alike. */
const SPRING = 7;
/** Spring lag (in viewport heights) beyond which the camera cuts to the page's place. */
const JUMP = 2.5;
/** Build progress over which the finished bricks are plastered (flatten to the clay colour); the camera settles. */
const FLATTEN: readonly [number, number] = [0.975, 1];
/** Build progress over which AO comes in: off while bricks fly (their shadow refreshes cost enough), on for the clay. */
const AO_IN: readonly [number, number] = [0.8, 0.9];
/** A gap between frames this long (ms) means the loop was stopped: the next frame snaps to the page. */
const STALE_MS = 400;
/** Look smoothing (1/s): the camera's heading follows the rail's on a damped slerp. */
const LOOK_RATE = 9;
/** How long the loader may wait for the world after the bricks are up (ms); the rest loads in lulls. */
const BOOT_WAIT = 3500;
/** The loader's counter settle and curtain lift after the bricks are announced (ms): no GPU setup under them. */
const CURTAIN_MS = 1600;
/** Front radius (m) beyond which nothing that casts into the shadow box is still moving. */
const FRONT_SHADOW = 30;
/** Height (m) the roof starts above its seat before it lowers on the dive. */
const ROOF_LIFT = 7;
const FIRST_DWELL = stopStart(0) + STOP_PART.dwell[0] * TOUR.stop;
const TABLE = new THREE.Color(CLAY_GROUND);
const TABLE_EXPOSURE = 0.8;
/** Fog over the table: the far table melts into the backdrop. */
const TABLE_FOG = [70, 190] as const;
const TABLE_BG = new THREE.Color(0xe4d5bc);
const TABLE_SKY = new THREE.Color(0xdfe6ee);
const TABLE_GROUND = new THREE.Color(0xa88a66);
const TABLE_SUN = new THREE.Color(0xfff1de);
/** View offset (fraction of the width / height) that keeps the house clear of the hero copy: right on landscape, up on portrait. */
const SIDE = { x: 0.16, y: 0.18 };
/** Front radius (m) past which the drawing under the house has fully given way (its far corner, the band and the wobble). */
const SHEET_GONE = 36;
/** Explore progress by which the house has glided back to the centre after the copy left. */
const SIDE_OUT = 0.04;
/** Explore progress beyond which a world that comes up late puts the camera where the page is instead of gliding there. */
const GLIDE_MAX = stopStart(2);
/**
 * One sun for bricks, clay and colour (the shadow camera is fitted once): the evening sun's bearing (world.ts
 * SUN_DIRECTION, which the sky glows at) raised to 34°, so the build and the clay model read with short, crisp
 * shadows and the rooms still get sun through their windows.
 */
const SUN = new THREE.Vector3().setFromSpherical(new THREE.Spherical(1, THREE.MathUtils.degToRad(90 - 34), Math.atan2(SUN_DIRECTION.x, SUN_DIRECTION.z)));

/**
 * One stage, scene and camera for the hero's brick build and the Explore tour. The brick layer comes up first (it
 * gates the loader); the world is assembled, linked and uploaded in scroll lulls once warm() is called, and takes over
 * from the finished clay bricks on the same frame and pose. Null when WebGL is unavailable or aborted.
 */
export async function createTour(opts: TourOptions, signal: AbortSignal): Promise<Tour | null> {
  const { container, lite, reduced } = opts;
  // Aborted by the caller (unmount mid-boot) or by dispose(): stops the world's assembly, links and uploads.
  const ac = new AbortController();
  const outer = () => ac.abort();
  if (signal.aborted) return null;
  if (opts.start) await opts.start;
  if (signal.aborted) return null;
  signal.addEventListener("abort", outer, { once: true });
  const sig = ac.signal;
  const aborted_ = () => sig.aborted;

  const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 3000);
  let aspect = 1;
  let tall = 0; // portrait weight, from the stage size
  let lift = -1; // interior framing applied (fraction of the height the view shifts down); -1: re-apply the lens
  let fitNow = planFit(1);
  let rail = createRail(fitNow);
  let composer: EffectComposer | null = null;
  let shadowsDirty = true;
  let dirty = true; // build phase: something changed, draw
  let gtao: GTAOPass | null = null;
  let finish: ShaderPass | null = null;
  let smaa: SMAAPass | null = null;
  let shadowless: Promise<void> | null = null;
  let layer: BrickLayer | null = null;
  let kit: Kit | null = null;
  let ready = false; // the world is linked and uploaded
  let parked = false; // another engine has the screen: no stills (their renders would land on its frames)
  let disposed = false;
  const own: { dispose: () => void }[] = [];

  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0xfff2df, 0x35402f, 0.5);
  const sun = new THREE.DirectionalLight(0xffd2a2, 2);
  const R: Reveal = { clay: { value: 1 }, front: { value: frontAt(0) }, sky: { value: 1 }, paper: { value: new THREE.Color(PAPER) } };
  // Minimap ink: a plan drawing from the top view, shaded by height (wall heads ink, furniture grey, floor paper).
  const plan = new THREE.ShaderMaterial({
    vertexShader: "varying float vY; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vY = w.y; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader:
      "varying float vY; void main() { vec3 c = mix(vec3(0.925, 0.925, 0.886), vec3(0.78, 0.765, 0.73), smoothstep(0.32, 0.5, vY)); gl_FragColor = vec4(mix(c, vec3(0.16, 0.19, 0.17), smoothstep(2.6, 3.4, vY)), 1.0); }",
  });
  own.push(plan);

  // Scroll lulls: heavy GPU setup (compiles, uploads) waits until the page has stopped scrolling.
  let lastScroll = performance.now();
  const onScroll = () => (lastScroll = performance.now());
  addEventListener("scroll", onScroll, { passive: true });
  // The visitor has reached the finished house before the world is up: it holds there, so the setup stops waiting.
  let waiting = false;
  // Behind the loader the world's setup runs flat out; then the curtain lifts (calmAt) and the intro plays.
  let booting = true;
  let calmAt = 0;
  let still = true; // the camera's spring and the intro have settled (nothing on screen is moving)
  const busy = () => {
    const now = performance.now();
    return !still || now - lastScroll < 250 || now < calmAt;
  };
  const lull = async () => {
    while (!waiting && !booting && busy() && !sig.aborted) await new Promise((r) => setTimeout(r, 50));
    if (sig.aborted) throw aborted();
  };

  mark("create");
  const stage = createStage({
    container,
    lite,
    shadows: true,
    shadowSize: lite ? 1024 : 2048,
    ao: !lite,
    antialias: false, // desktop: SMAA in the post chain; lite: no MSAA
    exposure: 0.9,
    onResize(w, h) {
      aspect = w / h;
      camera.aspect = aspect;
      camera.fov = planFov(aspect);
      camera.updateProjectionMatrix();
      // Portrait rooms: up to 1 on phones (the room card covers the lower ~45 %), easing out toward square.
      tall = THREE.MathUtils.clamp((1 - aspect) / 0.4, 0, 1);
      lift = -1;
      dirty = true;
      composer?.setSize(w, h);
      // The same pull-back the brick camera ends on (plan.fit), so both land on one opening pose.
      const next = planFit(aspect);
      if (next !== fitNow) rail = createRail((fitNow = next));
    },
    onContextLost: opts.onLost,
    onContextRestored() {
      scene.environment = stage!.environment(); // context restore: a one-off synchronous compile is fine
      shadowsDirty = dirty = true;
      opts.onRestored();
    },
    onQuality(q) {
      composer?.setPixelRatio(q.dpr);
      dirty = true;
      if (!q.shadow) return void dropShadows();
      shadowless = null;
      if (sun.shadow.mapSize.x !== q.shadow) {
        sun.shadow.mapSize.set(q.shadow, q.shadow);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      sun.castShadow = true;
      shadowsDirty = true;
    },
  });
  if (!stage) {
    removeEventListener("scroll", onScroll);
    plan.dispose();
    return null;
  }
  stage.hold(true); // released once the reveal is over: a rung change resizes the buffer (a long task) mid-scroll
  const { renderer } = stage;
  const quality = () => stage.quality;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const scratch = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  own.push(scratch);
  const teardown = () => {
    if (disposed) return;
    disposed = true;
    ac.abort();
    signal.removeEventListener("abort", outer);
    removeEventListener("scroll", onScroll);
    stage.stop();
    layer?.dispose();
    if (kit) disposeKit(kit);
    for (const d of own) d.dispose();
    sun.shadow.map?.dispose();
    composer?.passes.forEach((p) => p.dispose());
    composer?.dispose();
    stage.dispose();
  };
  const abort = () => {
    teardown();
    return null;
  };
  // Static lighting: the shadow map re-renders only when what casts changes (bricks in flight, roof, garden growth).
  renderer.shadowMap.autoUpdate = false;

  /** Root, camera, target (null: canvas), lights from (undefined: none), and whether the draw has no fog. */
  type Unit = [THREE.Object3D, THREE.Camera, THREE.WebGLRenderTarget | null, THREE.Scene | undefined, boolean?];
  /** Links a unit's programs with no main-thread stall (stage.link: fence-gated first use). Hidden roots compile too. */
  const compileUnit = ([o, cam, rt, into, noFog]: Unit) => {
    const fog = into?.fog ?? null;
    if (into && noFog) into.fog = null; // link compiles synchronously before its first await
    const hidden: THREE.Object3D[] = [];
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) hidden.push(p);
    hidden.forEach((p) => (p.visible = true));
    const job = stage.link(o, cam, rt, into);
    hidden.forEach((p) => (p.visible = false));
    if (into) into.fog = fog;
    return job;
  };
  /** A shadow-casting mesh's depth variant: swapped in for the (synchronous) compile, side as the shadow pass sets it. */
  const depthUnit = (m: THREE.Mesh, depth: THREE.Material, side: THREE.Side): Promise<void> => {
    const lit = m.material;
    depth.side = side;
    m.material = depth;
    const job = compileUnit([m, camera, scratch, scene, true]);
    m.material = lit;
    return job;
  };

  const paper = new THREE.Color(PAPER);
  const backdrop = new THREE.Color(PAPER);
  const haze = new THREE.Color(HAZE);
  const paperFog = new THREE.Color();
  const tone = new THREE.Color();
  scene.background = backdrop;
  scene.fog = new THREE.Fog(PAPER, 40, 90); // always on: toggling fog recompiles every material

  // ---- Light rig: one shadowed sun (one direction for bricks, clay and colour), hemisphere + environment fill, and
  // for the current room a warm fill and (desktop) an area light in its main window. Lights never toggle visibility
  // (that recompiles every program); they share SHADOW_LAYER so the shadow-only render sees the same light set.
  sun.castShadow = true;
  sun.shadow.mapSize.setScalar(stage.quality.shadow || (lite ? 1024 : 2048));
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 2.5;
  const fill = new THREE.PointLight(0xffdcb4, 0, 9, 2);
  if (!lite && !ltcReady) {
    RectAreaLightUniformsLib.init();
    ltcReady = true;
  }
  // One area light (the room's main window): each LTC light costs ~1.5 ms of GPU at 1440x900 @1.5 on an iGPU.
  const glows = lite ? [] : [new THREE.RectAreaLight(0xffead0, 0, 1, 1)];
  const glowPower = [0];
  for (const l of [hemi, sun, fill, ...glows]) {
    l.layers.enable(SHADOW_LAYER);
    scene.add(l);
  }
  scene.add(sun.target);
  own.push(sun);

  // Shadow camera fitted once to SHADOW_BOX as seen from the sun (tight frustum: sharper texels, no acne slack).
  {
    const corner = new THREE.Vector3();
    sun.position.copy(SUN).multiplyScalar(60);
    sun.target.position.set(0, 0, 0);
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    const cam = sun.shadow.camera;
    cam.position.copy(sun.position);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const lo = new THREE.Vector3(Infinity, Infinity, Infinity);
    const hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? SHADOW_BOX.max.x : SHADOW_BOX.min.x, i & 2 ? SHADOW_BOX.max.y : SHADOW_BOX.min.y, i & 4 ? SHADOW_BOX.max.z : SHADOW_BOX.min.z);
      corner.applyMatrix4(cam.matrixWorldInverse);
      lo.min(corner);
      hi.max(corner);
    }
    Object.assign(cam, { left: lo.x, right: hi.x, bottom: lo.y, top: hi.y, near: Math.max(0.5, -hi.z - 1), far: -lo.z + 1 });
    cam.updateProjectionMatrix();
  }

  let room = -1;
  const fillAt = new THREE.Vector3();
  const carried = new THREE.Vector3();
  const placeRoom = (i: number) => {
    if (i === room) return;
    room = i;
    const r = ROOMS.find((x) => x.id === STOPS[i].room);
    if (r) fillAt.set(r.anchor[0], 2.9, r.anchor[1]);
    const wins = TOUR_VIEWS[STOPS[i].view].windows;
    glows.forEach((l, k) => {
      const w = wins[k];
      glowPower[k] = w ? w.intensity : 0;
      if (!w) return;
      l.color.set(w.color ?? 0xffead0);
      l.width = w.width;
      l.height = w.height;
      l.position.set(...w.position);
      l.lookAt(...w.target);
    });
  };

  const WHITE = new THREE.Color(0xffffff);
  const HEMI_SKY = new THREE.Color(0xfff2df);
  const HEMI_CLAY_GROUND = new THREE.Color(0xc9c5bc);
  const HEMI_GROUND = new THREE.Color(0x35402f);
  const SUN_GOLD = new THREE.Color(0xffd2a2);
  /**
   * c: 0 the clay model (neutral studio light) → 1 colour (golden hour). inside: 0 exterior → 1 interior. roomW: the
   * current room's lights (0 at stop edges, where they move). eye + dwell: between dwells the warm fill rides just under
   * the ceiling above the camera (passages otherwise go grey), and settles on the room's anchor as the dwell begins.
   * Returns the exposure.
   */
  const rig = (stop: number, inside: number, roomW: number, c: number, eye?: THREE.Vector3, dwell = 1) => {
    const lerp = THREE.MathUtils.lerp;
    hemi.color.lerpColors(WHITE, HEMI_SKY, c);
    hemi.groundColor.lerpColors(HEMI_CLAY_GROUND, HEMI_GROUND, c);
    sun.color.lerpColors(WHITE, SUN_GOLD, c);
    hemi.intensity = lerp(lite ? 0.45 : 0.8, lerp(0.55, 0.3, inside), c);
    sun.intensity = lerp(lite ? 3.4 : 2.6, lerp(3.1, 2.6, inside), c);
    scene.environmentIntensity = lerp(0.35, lerp(0.42, 0.16, inside), c);
    placeRoom(stop);
    if (eye) fill.position.lerpVectors(carried.set(eye.x, 3.4, eye.z), fillAt, dwell);
    else fill.position.copy(fillAt);
    fill.intensity = c * 26 * inside * (0.35 + 0.65 * roomW) * (0.6 + 0.4 * dwell);
    glows.forEach((l, k) => (l.intensity = c * glowPower[k] * inside * roomW));
    const inExp = (TOUR_VIEWS[STOPS[stop].view].exposure ?? 1.02) * 0.8;
    return lerp(1.05, lerp(0.75, inExp, inside), c);
  };
  /** The build's table look over the rig, by weight b: warm key, low fill, a strong sun (crisp shadows on the table). */
  const tableLook = (b: number) => {
    const lerp = THREE.MathUtils.lerp;
    hemi.intensity = lerp(hemi.intensity, 0.32, b);
    hemi.color.lerp(TABLE_SKY, b);
    hemi.groundColor.lerp(TABLE_GROUND, b);
    sun.color.lerp(TABLE_SUN, b);
    sun.intensity = lerp(sun.intensity, 3.4, b);
    scene.environmentIntensity = lerp(scene.environmentIntensity, 0.2, b);
  };

  // ---- Post (desktop): scene → GTAO at half resolution from the depth buffer (normals rebuilt from depth,
  // no second scene pass) → finish (AO, ACES, grade, dither) → SMAA. Lite renders straight to the canvas.
  // The bricks and the clay model draw through the same chain, AO included from the end of the build (contact
  // shading keeps the white model legible on the paper), so the hand-off frames match.
  const AO_MIX = 0.9;
  if (!lite) {
    const rt = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(1, 1),
    });
    composer = new EffectComposer(renderer, rt);
    composer.setPixelRatio(stage.quality.dpr);
    composer.setSize(stage.size.width, stage.size.height);
    composer.addPass(new RenderPass(scene, camera));
    gtao = new GTAOPass(scene, camera, 1, 1);
    const fullSize = gtao.setSize.bind(gtao);
    gtao.setSize = (w, h) => fullSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    gtao.setGBuffer(rt.depthTexture!);
    gtao.output = GTAOPass.OUTPUT.Off; // the finish pass multiplies the AO in
    gtao.needsSwap = false;
    gtao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.5, thickness: 1.2, scale: 1, samples: 12 });
    gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 8 });
    gtao.setSceneClipBox(SHADOW_BOX);
    composer.addPass(gtao);
    finish = new ShaderPass(FINISH);
    finish.uniforms.tAO.value = gtao.gtaoMap;
    finish.uniforms.aoMix.value = 0;
    composer.addPass(finish);
    smaa = new SMAAPass();
    composer.addPass(smaa);
  }
  if (!stage.quality.shadow) sun.castShadow = false; // a rung pinned below shadows (dev ?rung=N)
  /** RenderPass draws into the composer's read buffer; GTAO samples that buffer's depth. */
  const bindDepth = () => {
    const d = composer!.readBuffer.depthTexture;
    if (gtao && d && gtao.depthTexture !== d) gtao.setGBuffer(d);
  };

  // ---- Programs. On this class of GPU a compile stalls the whole GPU process for 0.03-0.3 s even with
  // KHR_parallel_shader_compile, so they go one at a time (the world's only in scroll lulls). Program keys depend on
  // the target: the scene draws into the composer's buffer (desktop) or the canvas (lite), passes into their own.
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const probes: THREE.Material[] = []; // kept alive: a disposed probe would release the program it compiled
  // Post passes draw a position+uv triangle (no normals), the shadow proxies are position-only.
  const postGeo = new THREE.BufferGeometry();
  postGeo.setAttribute("position", new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  postGeo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
  const posGeo = new THREE.BufferGeometry();
  posGeo.setAttribute("position", postGeo.getAttribute("position"));
  own.push(quad.geometry, postGeo, posGeo);
  const probe = (m: THREE.Material, g: THREE.BufferGeometry = quad.geometry) => new THREE.Mesh(g, m);
  const live = composer ? composer.readBuffer : null;
  /** One unit per material and object variant under `root`, lit by `into`'s lights. */
  const units = (root: THREE.Object3D, into: THREE.Scene): Unit[] => {
    const seen = new Set<string>();
    const list: Unit[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.layers.isEnabled(0)) return; // the shadow proxies never draw in a camera pass
      for (const mat of Array.isArray(m.material) ? m.material : [m.material]) {
        const key = `${mat.uuid}|${+!!(o as THREE.InstancedMesh).isInstancedMesh}|${m.geometry.attributes.color?.itemSize ?? 0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push([o, camera, live, into]);
      }
    });
    return list;
  };
  /**
   * Units whose program already exists link nothing, so a step runs on until one new program is linking: each link
   * holds the GPU process for 50-90 ms here, so a frame between two keeps the loader (or the held house) moving.
   */
  const compileAll = async (list: Array<Unit | (() => Promise<void>)>, gate: boolean) => {
    const programs = () => renderer.info.programs?.length ?? 0;
    for (let i = 0; i < list.length; ) {
      if (gate) await lull();
      const unit = list[i];
      const n0 = programs();
      if (typeof unit === "function") {
        i++;
        await unit();
      } else {
        const jobs: Promise<void>[] = [];
        while (i < list.length && typeof list[i] !== "function" && programs() === n0) jobs.push(compileUnit(list[i++] as Unit));
        await Promise.all(jobs);
      }
      await frame();
      // A link stalls the GPU process (the compositor too): a clean frame after each keeps the loader animating.
      if (programs() !== n0) await frame();
      if (sig.aborted) throw aborted();
    }
  };

  await frame();
  if (aborted_()) return abort();
  try {
    scene.environment = await stage.environmentAsync();
  } catch {
    return abort();
  }
  if (aborted_()) return abort();
  mark("env");

  // ---- Phase 1: the brick layer on a clay floor (the world's ground as the clay model shows it).
  try {
    layer = await createBrickLayer({ scene, lite, signal: sig, front: R.front, anisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()) });
  } catch (e) {
    teardown();
    throw e;
  }
  if (!layer || aborted_()) return abort();
  const L = layer;
  const floorGeo = new THREE.PlaneGeometry(420, 420).rotateX(-Math.PI / 2);
  const floorMat = new THREE.MeshStandardMaterial({ color: TABLE, roughness: 0.9 });
  own.push(floorGeo, floorMat);
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.y = -0.02;
  floor.receiveShadow = true;
  scene.add(floor);
  rig(0, 0, 0, 0);
  L.pose(0, aspect, camera);
  camera.updateMatrixWorld();
  try {
    const list: Array<Unit | (() => Promise<void>)> = units(L.group, scene);
    list.push([floor, camera, live, scene]);
    for (const m of L.casters) list.push(() => depthUnit(m, m.customDepthMaterial!, THREE.BackSide));
    if (gtao && finish && smaa) {
      const s = smaa as unknown as Record<"_materialEdges" | "_materialWeights" | "_materialBlend", THREE.Material>;
      for (const m of [gtao.gtaoMaterial, gtao.pdMaterial, finish.material, s._materialEdges, s._materialWeights]) list.push([probe(m, postGeo), ortho, live, undefined]);
      list.push([probe(s._materialBlend, postGeo), ortho, null, undefined]);
    }
    await compileAll(list, false);
    L.textures.forEach((t) => renderer.initTexture(t));
    // GTAO allocates its targets and noise textures on its first render (AO comes in mid-build): up front instead.
    if (gtao) {
      renderer.initRenderTarget(gtao.gtaoRenderTarget);
      renderer.initRenderTarget(gtao.pdRenderTarget);
      for (const m of [gtao.gtaoMaterial, gtao.pdMaterial]) renderer.initTexture(m.uniforms.tNoise.value as THREE.Texture);
    }
    await stage.drained();
  } catch {
    return abort();
  }
  if (aborted_()) return abort();
  mark("bricks");

  // ---- World (phase 2): assembled on the CPU, patched for the reveal, linked and uploaded in lulls. Until it is
  // ready the finished clay bricks hold the opening pose.
  let exterior: THREE.Object3D[] = [];
  const clouds: Array<{ m: THREE.MeshBasicMaterial; opacity: number }> = [];
  const bootWorld = async () => {
    const k = await take(lite, sig, () => undefined);
    try {
      await lull(); // patching and listing the world is a few ms of main thread: not mid-scroll or mid-intro
    } catch (e) {
      disposeKit(k);
      throw e;
    }
    kit = k;
    const { world, casters } = k;
    exterior = k.exterior;
    const ext = new Set<THREE.Object3D>(exterior);
    const meshes: THREE.Mesh[] = [];
    world.root.traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh)));
    const mats = (m: THREE.Mesh) => (Array.isArray(m.material) ? m.material : [m.material]);
    const inMats = new Set<THREE.Material>();
    for (const m of meshes) if (!ext.has(m)) mats(m).forEach((x) => inMats.add(x));
    // A material the house and the garden share: the garden gets its own copy (same program family, growth on).
    const copies = new Map<THREE.Material, THREE.Material>();
    const extOf = (x: THREE.Material) => {
      if (!inMats.has(x) || !(x as THREE.MeshStandardMaterial).isMeshStandardMaterial) return x;
      let c = copies.get(x);
      if (!c) {
        c = x.clone();
        c.onBeforeCompile = x.onBeforeCompile;
        c.customProgramCacheKey = x.customProgramCacheKey;
        copies.set(x, c);
        own.push(c);
      }
      return c;
    };
    for (const m of meshes) if (ext.has(m)) m.material = Array.isArray(m.material) ? m.material.map(extOf) : extOf(m.material);
    const done = new Set<THREE.Material>();
    for (const m of meshes) {
      const isExt = ext.has(m);
      for (const x of mats(m)) {
        if (done.has(x)) continue;
        done.add(x);
        if ((x as THREE.MeshStandardMaterial).isMeshStandardMaterial) clayify(x, R, isExt);
        else if ((x as THREE.ShaderMaterial).uniforms?.sunPosition) {
          // The sky: paper while clay (the colour the backdrop lands on), the sky as colour comes in.
          const sky = x as THREE.ShaderMaterial;
          sky.uniforms.uClay = R.sky;
          sky.uniforms.uPaper = R.paper;
          sky.fragmentShader = `uniform float uClay;\nuniform vec3 uPaper;\n${sky.fragmentShader.replace("gl_FragColor = vec4( texColor, 1.0 );", "gl_FragColor = vec4( mix( texColor, uPaper, uClay ), 1.0 );")}`;
        } else if (isExt && (x as THREE.MeshBasicMaterial).isMeshBasicMaterial && x.transparent) clouds.push({ m: x as THREE.MeshBasicMaterial, opacity: x.opacity });
      }
    }
    // Shadows follow the pieces: house and plot proxies drop their furniture, the garden's grow (the roof's are fixed).
    const depthIn = pieceDepth(R, false);
    const depthExt = pieceDepth(R, true);
    own.push(depthIn, depthExt);
    for (const c of casters) {
      if (c.userData.role !== "roof") c.customDepthMaterial = c.userData.role === "ext" ? depthExt : depthIn;
      c.visible = false;
    }
    world.root.visible = false;
    world.roofGroup.visible = false;
    scene.add(world.root);
    for (const c of casters) scene.add(c);
    mark("kit");

    const list: Array<Unit | (() => Promise<void>)> = units(world.root, scene);
    // The shadow pass draws the (position-only) proxies with a depth material: back faces (front-sided) and both
    // (double-sided), with the scene's lights but no fog; the roof's with the default one, the rest with piece depth.
    for (const side of [THREE.BackSide, THREE.DoubleSide]) {
      const m = new THREE.MeshDepthMaterial({ side });
      probes.push(m);
      list.push([probe(m, posGeo), camera, scratch, scene, true]);
    }
    for (const c of casters.filter((x) => x.customDepthMaterial)) {
      const side = (c.material as THREE.Material).side === THREE.DoubleSide ? THREE.DoubleSide : THREE.BackSide;
      list.push(() => depthUnit(c, c.customDepthMaterial!, side));
    }
    list.push([probe(plan), ortho, scratch, scene]);
    await compileAll(list, true);
    mark("compiled");

    // Upload every texture and buffer before the hand-off, a slice at a time, in lulls.
    const textures = new Set<THREE.Texture>();
    world.root.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const x of m ? (Array.isArray(m) ? m : [m]) : [])
        for (const val of Object.values(x)) if ((val as THREE.Texture)?.isTexture && !(val as THREE.Texture).isRenderTargetTexture) textures.add(val as THREE.Texture);
    });
    // Each step is capped by CPU time and by texels: an upload's GPU cost (copy, mipmaps) lands after the call returns.
    let t = performance.now();
    let texels = 0;
    for (const tex of textures) {
      renderer.initTexture(tex);
      const img = tex.image as { width?: number; height?: number } | null;
      texels += (img?.width ?? 0) * (img?.height ?? 0);
      if (performance.now() - t > 6 || texels >= 1 << 20) {
        texels = 0;
        await stage.drained(); // uploads go through a shared transfer buffer: a full one blocks the next upload
        await lull();
        t = performance.now();
      }
    }
    // The shadow proxies upload through the shadow pass, one per lull (each is a buffer of several MB); the live
    // shadow map is redrawn after each.
    if (sun.castShadow && renderer.shadowMap.enabled)
      for (const c of casters) {
        await lull();
        for (const o of casters) o.visible = o === c;
        renderer.shadowMap.needsUpdate = true;
        renderer.setRenderTarget(scratch);
        renderer.render(scene, shadowOnly);
        renderer.setRenderTarget(null);
        c.visible = false;
        shadowsDirty = dirty = true;
        await stage.drained();
      }
    // Buffers upload on first draw: draw the world in chunks into a 1 px target from a camera that sees it all.
    const all = new THREE.OrthographicCamera(-600, 600, 600, -600, 1, 4000);
    all.position.set(0, 2000, 0);
    all.lookAt(0, 0, 0);
    all.updateMatrixWorld();
    const parts = [...world.root.children];
    for (let i = 0; i < parts.length; i += 24) {
      await lull();
      const shown = parts.map((o) => o.visible);
      const wasRoot: boolean = world.root.visible;
      const wasRoof: boolean = world.roofGroup.visible;
      try {
        world.root.visible = true;
        // The roof waits hidden for the dive; its buffers upload now all the same.
        parts.forEach((o, n) => (o.visible = (shown[n] || o === world.roofGroup) && n >= i && n < i + 24));
        // Lite's programs are keyed to the canvas, desktop's to any render target.
        renderer.setRenderTarget(live && scratch);
        if (!live) renderer.setViewport(0, 0, 1, 1);
        renderer.render(scene, all);
        if (!live) renderer.setViewport(0, 0, stage.size.width, stage.size.height);
        renderer.setRenderTarget(null);
      } finally {
        parts.forEach((o, n) => (o.visible = shown[n]));
        world.root.visible = wasRoot;
        world.roofGroup.visible = wasRoof;
      }
      // Lite drew into the canvas, which clears it: the live view goes back in this task, before it is composited
      // (the build redraws only on change, so the cleared canvas would otherwise stay on screen).
      if (!live && brickFrame) render();
      await stage.drained();
    }
    mark("uploaded");
    if (sig.aborted) return;
    for (const o of exterior) o.visible = false; // the garden grows in with the colour
    ready = true;
    dirty = true;
    opts.onLive();
  };
  let warming: Promise<void> | null = null;
  const warm = () =>
    void (warming ??= bootWorld().catch((e) => {
      if (!sig.aborted && (e as DOMException)?.name !== "AbortError") console.error("[tour]", e);
    }));

  // ---- Shadows: the world's are rendered on demand from the proxies by a camera that sees only SHADOW_LAYER; the
  // bricks' (layer 0) with the next camera pass.
  const shadowOnly = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1);
  shadowOnly.position.set(0, -5000, 0);
  shadowOnly.lookAt(0, -6000, 0);
  shadowOnly.layers.set(SHADOW_LAYER);
  shadowOnly.updateMatrixWorld();
  /** World shadows for the current state: `garden` casts (growing) once colour has started. */
  const refreshShadows = (garden: boolean) => {
    shadowsDirty = false;
    if (!kit || !sun.castShadow || !renderer.shadowMap.enabled) return;
    for (const c of kit.casters) {
      const role = c.userData.role;
      c.visible = role === "roof" ? kit.world.roofGroup.visible : role !== "ext" || garden;
    }
    const prev = renderer.getRenderTarget();
    renderer.shadowMap.needsUpdate = true;
    renderer.setRenderTarget(scratch);
    renderer.render(scene, shadowOnly);
    renderer.setRenderTarget(prev);
  };

  /** Shadows-off rung: compile the shadowless variants first (in lulls), then drop the shadow (no stall). */
  const dropShadows = () =>
    (shadowless ??= (async () => {
      const twin = new THREE.Scene();
      twin.fog = scene.fog;
      twin.environment = scene.environment;
      for (const l of [hemi, sun, fill, ...glows]) twin.add(l.clone());
      twin.children.forEach((l) => (l.castShadow = false));
      const roots: THREE.Object3D[] = [L.group, floor, ...(kit ? [kit.world.root] : [])];
      await compileAll(
        roots.flatMap((r) => units(r, twin)),
        true,
      ).catch(() => undefined);
      if (!stage.quality.shadow) {
        sun.castShadow = false;
        dirty = true;
      }
    })());

  mark("ready");
  const bootUntil = performance.now() + BOOT_WAIT;
  let brickFrame = false;
  if (opts.eager) warm();

  // ---- Frame state
  const track = { h0: 0, h1: 1, t0: 1, t1: 2 };
  let yTarget = 0;
  let y = 0; // smoothed scroll
  let yVel = 0;
  let booted = false; // first setScroll snaps (no fly-in on boot or resume)
  let intro = 0;
  let pendingQ = 0;
  let qShown = 0;
  let cutAt = -1;
  let shown = false; // the world (rather than the bricks) is on screen
  let roofOn = false;
  let roofDrop = -1;
  let lookSnap = true;
  let dwelt = false; // the camera has reached the first room's dwell
  const lookQ = new THREE.Quaternion();
  const lookTo = new THREE.Quaternion();
  let held = true;
  let lastE = -1;
  let lastFront = -1;
  let gardenOn = false;
  let drawn = 0; // draw() calls
  let swapAt = -10; // the draw() the bricks and the world swapped on
  let elapsedNow = 0;
  let exposure = 1.05;
  let bricksAnnounced = false;
  let wasReady = false;
  let e = 0;
  let c = 0;
  let side = 1; // the hero copy's claim on the frame (SIDE)
  let silent = false; // snapshot draws: no frame out to the page's UI
  let cut = false; // this frame jumped: eased state (exposure) lands at once
  let sideShown = -1;
  let yDrawn = -1;

  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const v = new THREE.Vector3();
  const pinAnchors = STOPS.map((s) => {
    const r = ROOMS.find((x) => x.id === s.room)!;
    return new THREE.Vector3(r.anchor[0], 1.4, r.anchor[1]);
  });
  const eyeAnchors = STOPS.map((s) => new THREE.Vector3(...s.eye));
  const out: TourFrame = {
    q: 0,
    yaw: 0,
    pitch: 0,
    mu: 0,
    mv: 0,
    pins: new Float32Array(STOPS.length * 3),
    eye: new Float32Array(3),
  };

  const project = (p: THREE.Vector3, arr: Float32Array, at: number) => {
    v.copy(p).project(camera);
    arr[at] = (v.x * 0.5 + 0.5) * stage.size.width;
    arr[at + 1] = (0.5 - v.y * 0.5) * stage.size.height;
    arr[at + 2] = v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2 ? 1 : 0; // z ≥ 1: behind the camera
  };

  // Dev-only rail overlay (?rail): the spline drawn over a top view, with the live camera marked.
  const params = process.env.NODE_ENV !== "production" ? new URLSearchParams(location.search) : null;
  const dev = !!params?.has("rail");
  const instant = !!params?.has("instant"); // dev: no smoothing, for screenshots under software GL
  let overview: THREE.OrthographicCamera | null = null;
  const overlay = new THREE.Group();
  const marker = new THREE.Mesh(new THREE.SphereGeometry(0.25), new THREE.MeshBasicMaterial({ color: 0xff3366, depthTest: false }));
  own.push(marker.geometry, marker.material as THREE.Material);
  if (dev) {
    const a = stage.size.width / stage.size.height;
    overview = new THREE.OrthographicCamera(-11 * a, 11 * a, 11, -11, 0.1, 200);
    overview.up.set(1, 0, 0);
    overview.position.set(0, 60, -1.3);
    overview.lookAt(0, 0, -1.3);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x1f5e44, depthTest: false });
    for (const cv of rail.curves) overlay.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(cv.getPoints(80)), lineMat));
    marker.renderOrder = overlay.renderOrder = 10;
    overlay.add(marker);
    scene.add(overlay);
  }

  /** Lifts the roof (and its shadow proxy) `drop` metres off its seat. */
  const seatRoof = (drop: number) => {
    if (!kit) return;
    kit.world.roofGroup.position.y = drop;
    for (const cst of kit.casters)
      if (cst.userData.role === "roof") {
        cst.position.y = drop;
        cst.updateMatrix();
      }
  };

  /**
   * Bricks or world on screen (one frame swaps them: the clay bricks lie on the clay walls). The drawing stays under
   * the house until the front passes it. The swap frame keeps the bricks' shadow map (the flattened bricks cast what
   * the clay walls do); the world's own shadows are drawn on a later frame, so the swap's first world draw stands alone.
   */
  const show = (world: boolean) => {
    if (world !== shown) {
      lookSnap = true;
      swapAt = drawn;
    }
    shown = world;
    L.group.visible = true;
    for (const o of L.group.children) o.visible = !world || (o === L.sheet && R.front.value < SHEET_GONE);
    floor.visible = !world;
    if (kit) kit.world.root.visible = world;
    if (!world) {
      for (const cst of kit?.casters ?? []) cst.visible = false;
      shadowsDirty = true;
    }
    lift = -1;
    dirty = true;
  };

  const ramp01 = (x: number, a: number, b: number) => Math.min(Math.max((x - a) / (b - a), 0), 1);
  /** Page scroll at hero progress p / tour progress q. */
  const atP = (pp: number) => track.h0 + pp * (track.h1 - track.h0);
  const atQ = (qq: number) => track.t0 + qq * (track.t1 - track.t0);

  /** Shifts the view clear of the hero copy by weight k, plus the portrait interiors' downward lift (fraction of h). */
  const frameLens = (k: number, down: number) => {
    const { width: w, height: h } = stage.size;
    const ox = aspect >= 1.3 ? -SIDE.x * w * k : 0;
    const oy = (aspect < 1 ? SIDE.y * h * k : 0) + h * down;
    if (ox || oy) camera.setViewOffset(w, h, ox, oy, w, h);
    else camera.clearViewOffset(); // both update the projection
    sideShown = k;
  };

  const draw = (dt: number, elapsed: number) => {
    elapsedNow = elapsed;
    drawn++;
    // ---- Progress: one spring on the page scroll, then the build (hero) and tour (Explore) spans of it. A jump (nav
    // link, Home/End, the stage back on screen after a stop) cuts to the page's place instead of flying through rooms.
    if (Math.abs(yTarget - y) > JUMP * stage.size.height) {
      y = yTarget;
      yVel = 0;
      lookSnap = cut = true;
    }
    if (reduced || instant) {
      y = yTarget;
      yVel = 0;
    } else if (y !== yTarget || yVel !== 0) {
      const x = y - yTarget;
      const k = yVel + SPRING * x;
      const d = Math.exp(-SPRING * dt);
      y = yTarget + (x + k * dt) * d;
      yVel = (yVel - SPRING * k * dt) * d;
      if (Math.abs(y - yTarget) < 0.05 && Math.abs(yVel) < 0.5) {
        y = yTarget;
        yVel = 0;
      }
    }
    // Not ready: the finished house holds the opening pose, and the world's setup stops waiting for lulls. Once it is
    // up the spring glides on from there; a visitor already deep in the tour (deep link) is put where the page is
    // instead of flown through the rooms.
    waiting = !ready && yTarget >= atP(BUILD.end);
    if (!ready && y > track.t0) {
      y = track.t0;
      yVel = 0;
    }
    if (ready && !wasReady) {
      wasReady = true;
      if (ramp01(yTarget, track.t0, track.t1) > GLIDE_MAX) {
        y = yTarget;
        yVel = 0;
        lookSnap = true;
      }
    }
    if (y !== yDrawn) {
      yDrawn = y;
      dirty = true;
    }
    // The copy holds the house to one side until it leaves, then the house glides to the centre as colour comes in.
    side = 1 - smooth(atP(HERO_P.hudOut[0]), atQ(SIDE_OUT), y);
    const p = ramp01(y, track.h0, track.h1);
    const q = ready ? ramp01(y, track.t0, track.t1) : 0;
    e = intro + (1 - intro) * ramp01(p, 0, BUILD.end);
    L.setProgress(e, reduced);
    const change = L.update(dt);
    still = !change && y === yTarget;
    L.setClay(smooth(FLATTEN[0], FLATTEN[1], L.progress));
    if (change) dirty = true;
    if (Math.abs(e - lastE) > 1e-7) {
      lastE = e;
      dirty = true;
    }
    const world = ready && L.progress >= 1;
    if (world !== shown) show(world);

    // Reduced motion: discrete tour states, cut behind the veil.
    if (reduced) {
      const s = snap(q);
      if (s !== pendingQ) {
        pendingQ = s;
        cutAt = elapsed + VEIL_S;
        opts.onVeil();
      }
      if (cutAt >= 0 && elapsed >= cutAt) {
        qShown = pendingQ;
        cutAt = -1;
      }
    } else qShown = q;
    if (shown && qShown >= FIRST_DWELL) dwelt = true;

    const revealed = shown && qShown >= TOUR.reveal;
    if (held === revealed) stage.hold((held = !revealed));

    if (brickFrame && !bricksAnnounced && (ready || !opts.eager || performance.now() >= bootUntil)) {
      bricksAnnounced = true;
      booting = false;
      calmAt = performance.now() + CURTAIN_MS;
      opts.onBricks({ total: L.total, laid: L.laid });
    }
    if (!shown) {
      // ---- Build: the bricks on the table, in the table look the tour's colour later comes in from; draws only when
      // something changed (a visitor held at the hand-off redraws nothing).
      if (!dirty && !shadowsDirty) return;
      camera.near = 0.5;
      L.pose(L.progress, aspect, camera);
      frameLens(side, 0);
      c = 0;
      // A jump back from the tour (or a resume) skips the reveal's way down: the drawing is whole again.
      R.front.value = frontAt(0);
      R.clay.value = R.sky.value = 1;
      rig(0, 0, 0, 0);
      tableLook(1);
      exposure = TABLE_EXPOSURE;
      paperize(exposure, 1);
      const fog = scene.fog as THREE.Fog;
      fog.color.copy(paperFog);
      fog.near = TABLE_FOG[0];
      fog.far = TABLE_FOG[1];
      renderer.toneMappingExposure = exposure;
      if (change === 2 || shadowsDirty) {
        shadowsDirty = false;
        renderer.shadowMap.needsUpdate = true;
      }
      dirty = false;
      render(smooth(AO_IN[0], AO_IN[1], L.progress));
      brickFrame = true;
      cut = false;
      out.q = 0;
      if (!silent) opts.onFrame(out);
      return;
    }

    // ---- Tour: the world from the opening pose; colour comes in over the reveal.
    const W = kit!.world;
    rail.pose(qShown, pos, look);
    if (!reduced) {
      // Idle orbit, ±3° on a 12 s sine, through the outro only (the opening hands over from a still build camera).
      const idle = smooth(0.955, 0.975, qShown);
      if (idle > 0)
        pos
          .sub(look)
          .applyAxisAngle(THREE.Object3D.DEFAULT_UP, idle * THREE.MathUtils.degToRad(3) * Math.sin((elapsed / 12) * Math.PI * 2))
          .add(look);
    }
    camera.position.copy(pos);
    camera.lookAt(look);
    // The look eases toward the rail's (one damped slerp): turns at keys and the dwell pans never snap.
    if (!lookSnap && !reduced && !instant) {
      lookTo.copy(camera.quaternion);
      camera.quaternion.copy(lookQ).slerp(lookTo, damp(LOOK_RATE, dt));
    }
    lookQ.copy(camera.quaternion);
    lookSnap = false;

    // Colour starts where the build ends (the hero's last stretch) and is in by TOUR.reveal.
    // Eased out (cubic): the front crosses the house within a few dozen px of the hand-off, so the clay never lingers.
    // Reduced motion: the clay house while the hero copy is on it, then (a cut) the finished, coloured house.
    c = reduced ? +(y >= atP(HERO_P.hudOut[0])) : 1 - (1 - ramp01(y, atP(BUILD.end), atQ(TOUR.reveal))) ** 3;
    // One wavy front from the house outward: colour behind it, furniture dropping in and the garden growing as it passes.
    const front = frontAt(c);
    R.front.value = front;
    R.clay.value = 1 - smooth(0.9, 1, c);
    R.sky.value = 1 - c;
    // The garden (and the world's first shadow pass) waits two frames past the swap: its first draws and the shadow
    // render do not land on the swap frame. Nothing grows that early (the front is still inside the house).
    const settled = drawn - swapAt >= 2;
    const garden = c > 0 && settled;
    if (garden !== gardenOn) {
      gardenOn = garden;
      for (const o of exterior) o.visible = garden;
      shadowsDirty = true;
    }
    if (settled && swapAt >= 0) {
      swapAt = -10;
      shadowsDirty = true; // the world's own shadows replace the bricks'
    }
    const sheetOn = front < SHEET_GONE;
    if (L.sheet.visible !== sheetOn) L.sheet.visible = sheetOn;
    for (const cl of clouds) cl.m.opacity = cl.opacity * c;
    // Shadows follow the pieces: refresh at most every other frame while the front crosses the shadow box.
    if (!settled) shadowsDirty = false;
    else if (front !== lastFront) {
      if (Math.min(front, lastFront) < FRONT_SHADOW) shadowsDirty ||= (renderer.info.render.frame & 1) === 0;
      lastFront = front;
    }
    // The roof lowers into place as the camera comes down to the porch (and lifts off again on the crane out).
    const drop = overview ? ROOF_LIFT : ROOF_LIFT * smooth(ROOF_Y + 0.8, 9.5, pos.y);
    if (drop !== roofDrop) {
      const on = drop < ROOF_LIFT - 1e-3;
      if (on !== roofOn) {
        roofOn = W.roofGroup.visible = on;
        shadowsDirty = true;
      }
      seatRoof(drop);
      if (on) shadowsDirty ||= (renderer.info.render.frame & 1) === 0 || drop === 0;
      roofDrop = drop;
    }

    // Room lights follow the stop the camera is in; they fade at the stop edges so they can move unseen.
    const s = stopAt(qShown);
    const stop = s ? s.i : qShown < TOUR.walk ? 0 : STOPS.length - 1;
    const roomW = s ? smooth(0, 0.12, s.t) * (1 - smooth(0.9, 1, s.t)) : qShown < TOUR.walk ? smooth(TOUR.dive, TOUR.walk, qShown) : 0;
    const inside = 1 - smooth(ROOF_Y - 1.6, ROOF_Y + 0.4, pos.y);
    const dwell = s ? smooth(0.2, 0.35, s.t) * (1 - smooth(0.85, 0.97, s.t)) : 1;
    // Colour comes in over the build's table look (the hand-off frame is the build's light exactly).
    const lit = rig(stop, inside, roomW, c, pos, dwell);
    tableLook(1 - c);
    const goal = THREE.MathUtils.lerp(lit, TABLE_EXPOSURE, 1 - c);
    exposure = cut ? goal : exposure + (goal - exposure) * damp(RATE.camera, dt);
    cut = false;
    renderer.toneMappingExposure = exposure;
    paperize(exposure, 1 - c);
    const fog = scene.fog as THREE.Fog;
    fog.color.lerpColors(paperFog, haze, c);
    fog.near = THREE.MathUtils.lerp(TABLE_FOG[0], 110, c);
    fog.far = THREE.MathUtils.lerp(TABLE_FOG[1], 380, c);
    // Near plane: 6 cm when walking past door jambs, 50 cm outside (depth precision for the dollhouse and AO).
    const near = THREE.MathUtils.lerp(0.5, 0.06, inside);
    // Portrait interiors: a wider lens (a 65° vertical lens is only ~33° across on a phone, all wall) and the
    // view shifted down so the room's subject sits above the room card instead of under it.
    const wantLift = PORTRAIT.lift * tall * inside;
    if (Math.abs(near - camera.near) > 1e-3 || Math.abs(wantLift - lift) > 1e-4 || side !== sideShown) {
      camera.near = near;
      lift = wantLift;
      camera.fov = THREE.MathUtils.lerp(planFov(aspect), PORTRAIT.fov, tall * inside);
      frameLens(side, lift);
    }

    if (!reduced && !lite) W.update(dt);
    if (shadowsDirty) refreshShadows(gardenOn);
    if (overview) {
      marker.position.copy(pos);
      renderer.render(scene, overview);
    } else render();

    // Frame out: projected anchors, compass, minimap.
    camera.getWorldDirection(dir);
    out.q = qShown;
    out.yaw = Math.atan2(-dir.x, -dir.z);
    out.pitch = Math.asin(dir.y);
    out.mu = (pos.z - MAP.z0) / (MAP.z1 - MAP.z0);
    out.mv = (MAP.x - pos.x) / (2 * MAP.x);
    pinAnchors.forEach((pp, i) => project(pp, out.pins, i * 3));
    project(eyeAnchors[s ? s.i : 0], out.eye, 0);
    if (!s) out.eye[2] = 0;
    if (!silent) opts.onFrame(out);
  };

  /**
   * Backdrop and clay fog that land on exactly the page's paper (no band where the floor meets the sky); table: the
   * build's warm table tone instead (0..1). The sky's clay colour is the same backdrop, so the sky fades in from it.
   */
  function paperize(exp: number, table = 0) {
    // Desktop tone-maps everything, fog and backdrop included, in the finish pass. Lite draws to the canvas,
    // where three applies fog after tone mapping and clears to the untouched background: the colour as is.
    const ground = table > 0 ? tone.lerpColors(paper, TABLE_BG, table) : paper;
    untone(ground, exp, R.paper.value); // the sky goes through tone mapping on both paths
    if (composer) backdrop.copy(paperFog.copy(R.paper.value));
    else paperFog.copy(backdrop.copy(ground));
  }

  /** ao: AO weight (the build turns it on as the last pieces settle; the half-res pass is skipped while it is 0). */
  function render(ao = 1) {
    if (composer) {
      bindDepth();
      const w = quality().ao ? ao : 0;
      if (gtao) gtao.enabled = w > 0;
      finish!.uniforms.exposure.value = exposure;
      finish!.uniforms.aoMix.value = AO_MIX * w;
      composer.render();
    } else renderer.render(scene, camera);
  }

  // ---- Snapshots: drawn into offscreen targets between live frames, read back asynchronously (PBO) and
  // JPEG-encoded by the browser off the main thread. The live canvas is never resized or blocked.
  const [SW, SH] = lite ? [800, 450] : [1200, 675];
  // Stills supersample 2x2 instead of MSAA: the finish pass's bilinear tap at each output pixel centre averages the
  // four source texels. A multisampled target made Mesa recompile every world program on the first still (a 400 ms
  // GPU-process stall); the live view draws single-sampled (SMAA), so these variants already exist.
  // The targets live only for the one shots() pass (the HDR one is ~40 MB on desktop).
  // JPEG encoding runs in a worker: canvas.toBlob on the main thread encodes synchronously when the page never
  // idles (it renders every frame here). The canvas path stays as the fallback (no OffscreenCanvas in workers).
  let encoder: Worker | null = null;
  let seq = 0;
  const encode = (px: Uint8Array, w: number, h: number) =>
    new Promise<Blob | null>((resolve) => {
      try {
        if (!encoder) {
          const src = URL.createObjectURL(new Blob([ENCODER], { type: "text/javascript" }));
          encoder = new Worker(src);
          URL.revokeObjectURL(src);
        }
      } catch {
        return resolve(null);
      }
      const id = ++seq;
      const worker = encoder;
      const done = (ev: MessageEvent<{ id: number; blob: Blob | null }>) => {
        if (ev.data.id !== id) return;
        worker.removeEventListener("message", done);
        resolve(ev.data.blob);
      };
      worker.addEventListener("message", done);
      worker.addEventListener("error", () => resolve(null), { once: true }); // e.g. a CSP without blob: workers
      worker.postMessage({ id, w, h, px: px.buffer }, [px.buffer]);
    });
  /**
   * Reads a (resolved) target back without blocking a frame: readPixels into a pixel-pack buffer, a fence polled
   * once per frame, then the copy-out, which is a synchronous round trip to the GPU process (it waits behind every
   * queued command), only once the visitor has stopped scrolling and the frame's work is done (idle callback).
   */
  const readback = async (rt: THREE.WebGLRenderTarget, w: number, h: number) => {
    const px = new Uint8Array(w * h * 4);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, px.byteLength, gl.STREAM_READ);
    // The resolve framebuffer (MSAA targets draw into a separate multisampled one).
    const fb = (renderer.properties.get(rt) as { __webglFramebuffer: WebGLFramebuffer }).__webglFramebuffer;
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    try {
      while (sync && gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
        await frame();
        if (disposed) throw aborted();
      }
      for (;;) {
        while (!disposed && performance.now() - lastScroll < 1000) await new Promise((r) => setTimeout(r, 100));
        if (disposed) throw aborted();
        await new Promise((r) => (typeof requestIdleCallback === "function" ? requestIdleCallback(r, { timeout: 500 }) : setTimeout(r, 0)));
        if (performance.now() - lastScroll >= 1000) break;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    } finally {
      gl.deleteBuffer(buf);
      if (sync) gl.deleteSync(sync);
    }
    return px;
  };
  const grab = async (rt: THREE.WebGLRenderTarget, w: number, h: number) => {
    const px = await readback(rt, w, h);
    const fallback = px.slice();
    const blob = await encode(px, w, h);
    if (blob) return URL.createObjectURL(blob);
    const img = new ImageData(w, h);
    const row = w * 4;
    for (let yy = 0; yy < h; yy++) img.data.set(fallback.subarray((h - 1 - yy) * row, (h - yy) * row), yy * row); // GL rows are bottom-up
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    cv.getContext("2d")!.putImageData(img, 0, 0);
    return cv.toDataURL("image/jpeg", 0.82);
  };

  /** Renders one offscreen view of the world with `setup`, then puts the live state back. */
  const offscreen = (setup: () => void, renderIt: () => void) => {
    const W = kit!.world;
    const was = shown;
    const clay = R.clay.value;
    const front = R.front.value;
    overlay.visible = false;
    L.group.visible = floor.visible = false;
    W.root.visible = true;
    setup();
    refreshShadows(gardenOn);
    renderIt();
    overlay.visible = true;
    R.clay.value = clay;
    R.front.value = front;
    for (const o of exterior) o.visible = gardenOn;
    for (const cl of clouds) cl.m.opacity = cl.opacity * c;
    scene.overrideMaterial = null;
    W.roofGroup.visible = roofOn;
    seatRoof(Math.max(0, roofDrop));
    show(was);
    shadowsDirty = true; // the shot's shadow map (roof on, garden grown) is not the live one
    room = -1;
  };

  const shots = async (): Promise<Shots> => {
    const still = new THREE.PerspectiveCamera(55, 16 / 9, 0.06, 3000);
    const rooms: string[] = [];
    const stillHdr = new THREE.WebGLRenderTarget(SW * 2, SH * 2, { type: THREE.HalfFloatType });
    const stillLdr = new THREE.WebGLRenderTarget(SW, SH);
    const mapRt = new THREE.WebGLRenderTarget(MAP_W, MAP_H, { samples: 4 });
    const finishStill = new THREE.ShaderMaterial({ ...FINISH, uniforms: THREE.UniformsUtils.clone(FINISH.uniforms) });
    const finishQuad = new FullScreenQuad(finishStill);
    // Stills only feed the minimap, hover cards and drawer, so they wait for the world and for the visitor to stop
    // scrolling for a second, and until the camera has reached its first room (the hand-off and reveal draw new
    // programs for the first time) unless the page has been still for longer: renders and readbacks never land mid-scroll.
    const settle = async () => {
      for (let k = 0; k < 3; k++) await frame();
      for (;;) {
        const quiet = performance.now() - lastScroll;
        if (disposed || (!parked && ready && !busy() && quiet >= 1000 && (dwelt || quiet >= 2500))) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (disposed) throw aborted();
    };
    try {
      await settle();
      if (lite) {
        // Lite draws the live view to the canvas, so its offscreen program variants still need compiling.
        renderer.setRenderTarget(stillHdr);
        const job = renderer.compileAsync(scene, still);
        renderer.setRenderTarget(null);
        await job;
      }
      for (let i = 0; i < STOPS.length; i++) {
        await settle();
        offscreen(
          () => {
            R.clay.value = 0;
            R.front.value = 1e5;
            for (const o of exterior) o.visible = true;
            for (const cl of clouds) cl.m.opacity = cl.opacity;
            kit!.world.roofGroup.visible = true;
            seatRoof(0);
            rail.pose(dwellAt(i), still.position, look);
            still.lookAt(look);
            still.updateMatrixWorld();
            finishStill.uniforms.exposure.value = rig(i, 1, 1, 1);
            (scene.fog as THREE.Fog).color.copy(haze);
            Object.assign(scene.fog!, { near: 110, far: 380 });
          },
          () => {
            renderer.setRenderTarget(stillHdr);
            renderer.render(scene, still);
            finishStill.uniforms.tDiffuse.value = stillHdr.texture;
            renderer.setRenderTarget(stillLdr);
            finishQuad.render(renderer);
            renderer.setRenderTarget(null);
          },
        );
        rooms.push(await grab(stillLdr, SW, SH));
        mark(`shot:${i}`);
      }
      await settle();
      const top = new THREE.OrthographicCamera(MAP.z0 - (MAP.z0 + MAP.z1) / 2, MAP.z1 - (MAP.z0 + MAP.z1) / 2, MAP.x, -MAP.x, 1, 200);
      top.up.set(1, 0, 0);
      top.position.set(0, 60, (MAP.z0 + MAP.z1) / 2);
      top.lookAt(0, 0, (MAP.z0 + MAP.z1) / 2);
      top.updateMatrixWorld();
      offscreen(
        () => {
          for (const o of exterior) o.visible = false;
          scene.overrideMaterial = plan;
          kit!.world.roofGroup.visible = false;
        },
        () => {
          renderer.setRenderTarget(mapRt);
          renderer.render(scene, top);
          renderer.setRenderTarget(null);
        },
      );
      const map = await grab(mapRt, MAP_W, MAP_H);
      mark("shot:map");
      encoder?.terminate();
      encoder = null;
      return { map, rooms };
    } catch (err) {
      rooms.forEach((u) => URL.revokeObjectURL(u));
      throw err;
    } finally {
      // After a teardown the context is gone with them; disposing again is harmless.
      for (const d of [stillHdr, stillLdr, mapRt, finishStill, finishQuad]) d.dispose();
    }
  };

  // GPU pacing, as in build.ts: at most two frames in flight, extra rAFs skip (fence polling never blocks), so
  // uncapped rAF cannot queue frames until a WebGL call stalls the main thread. Skipped time carries into dt.
  const inFlight: WebGLSync[] = [];
  let owed = 0;
  let lastTick = 0;
  const loop = (dt: number, elapsed: number) => {
    // The stage was stopped (off screen, hidden tab): the page moved meanwhile, so the first frame back lands where it
    // is instead of springing there from a stale spot.
    const now = performance.now();
    if (now - lastTick > STALE_MS) {
      y = yTarget;
      yVel = 0;
      lookSnap = cut = true;
    }
    lastTick = now;
    // A fence from before a context loss reads null (not UNSIGNALED), so it drains instead of stalling the loop.
    while (inFlight.length && gl.getSyncParameter(inFlight[0], gl.SYNC_STATUS) !== gl.UNSIGNALED) gl.deleteSync(inFlight.shift()!);
    owed = Math.min(0.05, owed + dt);
    if (inFlight.length > 1) return;
    const before = renderer.info.render.frame;
    draw(owed, elapsed);
    owed = 0;
    if (renderer.info.render.frame === before) return; // nothing drawn
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) inFlight.push(fence);
  };
  stage.start(loop);
  mark("live");

  if (process.env.NODE_ENV !== "production") {
    (window as unknown as { __tour?: unknown }).__tour = {
      THREE,
      scene,
      camera,
      renderer,
      composer,
      layer: L,
      world: () => kit?.world,
      rail: () => rail,
      R,
      state: () => ({ y, yTarget, track: { ...track }, e, q: qShown, c, shown, ready, intro, held, elapsed: elapsedNow, frames: renderer.info.render.frame }),
      info: () => ({
        ...renderer.info.render,
        programs: renderer.info.programs?.length,
        geometries: renderer.info.memory.geometries,
        textures: renderer.info.memory.textures,
      }),
      quality: () => stage.quality,
    };
  }

  return {
    setScroll(yy) {
      yTarget = yy;
      // Boot: start where the page is (no fly-in).
      if (!booted) {
        booted = true;
        y = yy;
        yVel = 0;
        lookSnap = true;
      }
    },
    setTrack(tk) {
      Object.assign(track, tk);
      dirty = true;
    },
    setIntro(i) {
      intro = i;
    },
    land(cut, at) {
      L.land(cut, at);
    },
    warm,
    shots,
    park(on) {
      parked = on;
      if (on) return stage.stop();
      booted = false; // resume where the page is (the next setScroll snaps)
      dirty = true;
      stage.start(loop);
    },
    snapshot(into, at) {
      if (!brickFrame || gl.isContextLost()) return false;
      const src = renderer.domElement;
      // The settled view at `at`, drawn and copied in one task: the drawing buffer is not preserved past compositing.
      y = yTarget = at ?? yTarget;
      yVel = 0;
      lookSnap = dirty = silent = true;
      try {
        draw(0, elapsedNow);
      } finally {
        silent = false;
      }
      into.width = src.width;
      into.height = src.height;
      const ctx = into.getContext("2d");
      if (!ctx) return false;
      ctx.drawImage(src, 0, 0, into.width, into.height);
      return true;
    },
    dispose() {
      encoder?.terminate();
      teardown();
      if (process.env.NODE_ENV !== "production") delete (window as unknown as { __tour?: unknown }).__tour;
    },
  };
}
