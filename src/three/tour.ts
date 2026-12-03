// Explore engine (spec §2.3, §4.2): the live world on a scroll-driven camera rail. Owns the scene, camera,
// light rig, post chain, clay override, runtime snapshots and the per-frame projection of pins/eye hotspots.
// Load only through import(): three stays lazy. The CPU side (world build, staging, static batching, shadow
// proxies) is assembled ahead of time in idle slices by prewarm(); createTour() only adds GPU work.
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
import { STOPS, TOUR, dwellAt, stopAt } from "@/content/rooms";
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

export interface TourOptions {
  container: HTMLElement;
  lite: boolean;
  reduced: boolean;
  onFrame: (f: TourFrame) => void;
  /** A cut (clay→materials, or a reduced-motion jump) lands in 140 ms: flash the paper veil now. */
  onVeil: () => void;
  onLost: () => void;
  onRestored: () => void;
}

export interface Tour {
  /** Raw pinned scroll progress; the camera follows at RATE.camera. */
  setTarget: (q: number) => void;
  /** Renders the minimap and room stills, one per few frames, encoded off the main thread. */
  shots: () => Promise<Shots>;
  /** Parked: no frames (another engine has the screen), GPU state kept so resuming costs nothing. */
  park: (on: boolean) => void;
  dispose: () => void;
}

const PAPER = 0xecece2;
const CLAY = 0xf2f0ec;
const HAZE = 0xd8c3a4;
const VEIL_S = 0.14; // cut lands at the veil's peak
/** Phone portrait interiors: vertical lens (degrees) and downward view shift (fraction of the height). */
const PORTRAIT = { fov: 80, lift: 0.17 };
// Clay is lit like a studio model: high sun, short soft shadows. The walkthrough keeps the golden-hour sun.
const CLAY_SUN = new THREE.Vector3(-0.32, 0.88, -0.34).normalize();
// Minimap view: world z runs across, world x up (spec: 200×124 tile).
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

/** Reduced motion: discrete stops (spec §2.3). */
function snap(q: number) {
  if (q < TOUR.swap) return 0;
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
 * Final pass (desktop): AO multiply, ACES, sRGB, then the grade BuyerTourViewer shipped with as a CSS filter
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
    world.avatar.group.visible = false;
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
 * Static batching (spec §4.2 draw-call budget): merges every mesh that never moves into one mesh per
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
    const key = [m.material.uuid, +m.castShadow, +m.receiveShadow, inRoof ? "roof" : ext.has(o) ? "ext" : "in", Object.keys(g.attributes).sort().join(), !!g.index].join("|");
    const list = buckets.get(key);
    if (list) list.push(m);
    else buckets.set(key, [m]);
  });

  const made: THREE.BufferGeometry[] = [];
  let t = performance.now();
  try {
    for (const [key, list] of buckets) {
      if (list.length < 2) continue;
      const parts = list.map((m) => m.geometry.clone().applyMatrix4(m.matrixWorld));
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

// ---------------------------------------------------------------- GPU engine

/**
 * Builds the tour into a new stage from a prewarmed (or freshly assembled) world. Reports up to 0.75
 * while the world assembles and 1 once every shader is compiled (the caller owns the first 40 %:
 * the chunk import). Null when WebGL is unavailable or aborted.
 */
export async function createTour(opts: TourOptions, onProgress: (p: number) => void, signal: AbortSignal): Promise<Tour | null> {
  const { container, lite, reduced } = opts;
  let kit: Kit;
  try {
    kit = await take(lite, signal, (p) => onProgress(0.4 + 0.35 * p));
  } catch {
    return null;
  }
  if (signal.aborted) {
    disposeKit(kit);
    return null;
  }
  onProgress(0.75);
  // Scroll lulls: heavy GPU setup (context, compiles, uploads) waits for the page to stop scrolling unless the
  // section is near, so it never lands on top of the hero's scrubbing.
  let lastScroll = performance.now();
  const onScroll = () => (lastScroll = performance.now());
  addEventListener("scroll", onScroll, { passive: true });
  const near = () => {
    const r = container.getBoundingClientRect();
    return r.bottom > -innerHeight * 0.5 && r.top < innerHeight * 1.5;
  };
  const lull = async () => {
    while (!near() && performance.now() - lastScroll < 400 && !signal.aborted) await new Promise((r) => setTimeout(r, 100));
    if (signal.aborted) throw aborted();
  };
  try {
    await lull();
  } catch {
    removeEventListener("scroll", onScroll);
    disposeKit(kit);
    return null;
  }
  const { world, exterior, casters } = kit;

  const camera = new THREE.PerspectiveCamera(55, 1, 0.5, 3000);
  let tall = 0; // portrait weight, from the stage size
  let lift = 0; // interior framing applied: fraction of the height the view is shifted down
  let rail = createRail();
  let fit = 1;
  let composer: EffectComposer | null = null;
  let shadowsDirty = true;

  const scene = new THREE.Scene();
  const hemi = new THREE.HemisphereLight(0xfff2df, 0x35402f, 0.5);
  const sun = new THREE.DirectionalLight(0xffd2a2, 2);
  const clay = new THREE.MeshStandardMaterial({ color: CLAY, roughness: 0.9 });
  // Minimap ink: a plan drawing from the top view, shaded by height (wall heads ink, furniture grey, floor paper).
  const plan = new THREE.ShaderMaterial({
    vertexShader: "varying float vY; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vY = w.y; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader:
      "varying float vY; void main() { vec3 c = mix(vec3(0.925, 0.925, 0.886), vec3(0.78, 0.765, 0.73), smoothstep(0.32, 0.5, vY)); gl_FragColor = vec4(mix(c, vec3(0.16, 0.19, 0.17), smoothstep(2.6, 3.4, vY)), 1.0); }",
  });

  mark("kit");
  const stage = createStage({
    container,
    lite,
    shadows: true,
    shadowSize: lite ? 1024 : 2048,
    ao: !lite,
    antialias: false, // desktop: SMAA in the post chain; lite: no MSAA
    exposure: 0.9,
    onResize(w, h) {
      const aspect = w / h;
      camera.aspect = aspect;
      camera.fov = aspect < 1 ? 65 : 55;
      camera.updateProjectionMatrix();
      // Portrait rooms: up to 1 on phones (the room card covers the lower ~45 %), easing out toward square.
      tall = THREE.MathUtils.clamp((1 - aspect) / 0.4, 0, 1);
      lift = -1; // re-apply the interior framing on the next frame
      composer?.setSize(w, h);
      // Pull the dollhouse back on narrow screens so the model stays in frame.
      const next = Math.round(THREE.MathUtils.clamp((1.6 / aspect) ** 0.35, 1, 1.6) * 20) / 20;
      if (next !== fit) rail = createRail((fit = next));
    },
    onContextLost: opts.onLost,
    onContextRestored() {
      scene.environment = stage!.environment(); // context restore: a one-off synchronous compile is fine
      shadowsDirty = true;
      opts.onRestored();
    },
    onQuality(q) {
      composer?.setPixelRatio(q.dpr);
      if (gtao) gtao.enabled = q.ao;
      if (finish) finish.uniforms.aoMix.value = q.ao ? AO_MIX : 0;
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
    disposeKit(kit);
    return null;
  }
  mark("stage");
  const { renderer } = stage;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const abort = () => {
    removeEventListener("scroll", onScroll);
    disposeKit(kit);
    clay.dispose();
    plan.dispose();
    composer?.passes.forEach((p) => p.dispose());
    composer?.dispose();
    stage.dispose();
    return null;
  };
  // Static lighting: the shadow map re-renders only when the scene changes (clay swap, roof, sun).
  renderer.shadowMap.autoUpdate = false;

  /** Root, camera, target (null: canvas), lights from (undefined: none), and whether the draw has no fog. */
  type Unit = [THREE.Object3D, THREE.Camera, THREE.WebGLRenderTarget | null, THREE.Scene | undefined, boolean?];
  /** Links a unit's programs with no main-thread stall (stage.link: fence-gated first use). */
  const compileUnit = ([o, cam, rt, into, noFog]: Unit) => {
    const fog = into?.fog ?? null;
    if (into && noFog) into.fog = null; // link compiles synchronously before its first await
    const job = stage.link(o, cam, rt, into);
    if (into) into.fog = fog;
    return job;
  };
  const scratch = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });

  // Let the poster and percentage paint before the GPU work.
  await frame();
  if (signal.aborted) return abort();

  const paper = new THREE.Color(PAPER);
  const backdrop = new THREE.Color(PAPER);
  scene.background = backdrop;
  scene.fog = new THREE.Fog(PAPER, 40, 90); // always on: toggling fog recompiles every material
  try {
    await lull();
  } catch {
    return abort();
  }
  try {
    scene.environment = await stage.environmentAsync();
  } catch {
    return abort();
  }
  if (signal.aborted) return abort();
  mark("env");
  scene.add(world.root);
  for (const c of casters) scene.add(c);

  // ---- Light rig: one shadowed sun, hemisphere + environment fill, and for the current room a warm fill
  // and (desktop) an area light in its main window. Lights never toggle visibility (that recompiles every
  // program); they share SHADOW_LAYER so the shadow-only render sees the same light set and reuses programs.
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

  /** Fits the shadow camera to SHADOW_BOX as seen from the sun (tight frustum: sharper texels, no acne slack). */
  const corner = new THREE.Vector3();
  const fitShadow = (dir: THREE.Vector3) => {
    sun.position.copy(dir).multiplyScalar(60);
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
    Object.assign(cam, {
      left: lo.x,
      right: hi.x,
      bottom: lo.y,
      top: hi.y,
      near: Math.max(0.5, -hi.z - 1),
      far: -lo.z + 1,
    });
    cam.updateProjectionMatrix();
  };
  const sunDir = new THREE.Vector3();
  const sunWant = SUN_DIRECTION;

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

  /**
   * inside: 0 exterior → 1 interior. roomW: the current room's lights (0 at stop edges, where they move).
   * eye + dwell: between dwells the warm fill rides just under the ceiling above the camera (passages and
   * doorways otherwise go grey), and settles on the room's anchor as the dwell begins.
   */
  const rig = (stop: number, inside: number, roomW: number, clayOn: boolean, eye?: THREE.Vector3, dwell = 1) => {
    const lerp = THREE.MathUtils.lerp;
    const dir = clayOn ? CLAY_SUN : sunWant;
    if (sunDir.distanceToSquared(dir) > 1e-8) {
      sunDir.copy(dir);
      fitShadow(dir);
      shadowsDirty = true;
    }
    // Clay reads as a white model under neutral light; the walkthrough is golden hour.
    hemi.color.set(clayOn ? 0xffffff : 0xfff2df);
    hemi.groundColor.set(clayOn ? 0xc9c5bc : 0x35402f);
    sun.color.set(clayOn ? 0xffffff : 0xffd2a2);
    hemi.intensity = clayOn ? (lite ? 0.45 : 0.8) : lerp(0.55, 0.3, inside);
    sun.intensity = clayOn ? (lite ? 3.4 : 2.6) : lerp(3.1, 2.6, inside);
    scene.environmentIntensity = clayOn ? 0.35 : lerp(0.42, 0.16, inside);
    placeRoom(stop);
    if (eye) fill.position.lerpVectors(carried.set(eye.x, 3.4, eye.z), fillAt, dwell);
    else fill.position.copy(fillAt);
    fill.intensity = clayOn ? 0 : 26 * inside * (0.35 + 0.65 * roomW) * (0.6 + 0.4 * dwell);
    glows.forEach((l, k) => (l.intensity = clayOn ? 0 : glowPower[k] * inside * roomW));
    const inExp = (TOUR_VIEWS[STOPS[stop].view].exposure ?? 1.02) * 0.8;
    return clayOn ? 1.05 : lerp(0.75, inExp, inside);
  };

  const applyClay = (on: boolean) => {
    scene.overrideMaterial = on ? clay : null;
    for (const o of exterior) o.visible = !on;
    shadowsDirty = true;
  };

  // ---- Shadows: rendered on demand from the proxies by a camera that sees only SHADOW_LAYER and looks at nothing.
  const shadowOnly = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1);
  shadowOnly.position.set(0, -5000, 0);
  shadowOnly.lookAt(0, -6000, 0);
  shadowOnly.layers.set(SHADOW_LAYER);
  shadowOnly.updateMatrixWorld();
  const refreshShadows = () => {
    shadowsDirty = false;
    if (!sun.castShadow || !renderer.shadowMap.enabled) return;
    const clayOn = scene.overrideMaterial === clay;
    for (const c of casters) {
      const role = c.userData.role;
      c.visible = role === "roof" ? world.roofGroup.visible : role !== "ext" || !clayOn;
    }
    const prev = renderer.getRenderTarget();
    renderer.shadowMap.needsUpdate = true;
    renderer.setRenderTarget(scratch);
    renderer.render(scene, shadowOnly);
    renderer.setRenderTarget(prev);
  };

  // ---- Post (desktop): scene → GTAO at half resolution from the depth buffer (normals rebuilt from depth,
  // no second scene pass) → finish (AO, ACES, grade, dither) → SMAA. Lite renders straight to the canvas.
  const AO_MIX = 0.9;
  let gtao: GTAOPass | null = null;
  let finish: ShaderPass | null = null;
  let smaa: SMAAPass | null = null;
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
    gtao.updateGtaoMaterial({
      radius: 0.55,
      distanceExponent: 1.5,
      thickness: 1.2,
      scale: 1,
      samples: 12,
    });
    gtao.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 3,
      radius: 6,
      rings: 2,
      samples: 8,
    });
    gtao.setSceneClipBox(SHADOW_BOX);
    composer.addPass(gtao);
    finish = new ShaderPass(FINISH);
    finish.uniforms.tAO.value = gtao.gtaoMap;
    finish.uniforms.aoMix.value = AO_MIX;
    composer.addPass(finish);
    smaa = new SMAAPass();
    composer.addPass(smaa);
    gtao.enabled = stage.quality.ao;
    finish.uniforms.aoMix.value = stage.quality.ao ? AO_MIX : 0;
  }
  if (!stage.quality.shadow) sun.castShadow = false; // a rung pinned below shadows (dev ?rung=N)
  /** RenderPass draws into the composer's read buffer; GTAO samples that buffer's depth. */
  const bindDepth = () => {
    const d = composer!.readBuffer.depthTexture;
    if (gtao && d && gtao.depthTexture !== d) gtao.setGBuffer(d);
  };

  // ---- Programs, compiled before the first frame. On this class of GPU a compile stalls the whole GPU process
  // for 0.03-0.3 s even with KHR_parallel_shader_compile, so they go one at a time: away from the section only
  // while the page is not scrolling; near or in it, one per frame (all at once froze the page for over 1 s,
  // since the compositor waits on the same GPU thread). Program keys depend on the target:
  // the scene draws into the composer's buffer (desktop) or the canvas (lite), passes into their own targets.
  rig(0, 1, 1, false);
  rail.pose(0, camera.position, new THREE.Vector3());
  camera.updateMatrixWorld();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const probes: THREE.Material[] = []; // kept alive: a disposed probe would release the program it compiled
  // Program keys depend on the geometry's attributes too: post passes draw a position+uv triangle (no normals),
  // the shadow proxies are position-only.
  const postGeo = new THREE.BufferGeometry();
  postGeo.setAttribute("position", new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  postGeo.setAttribute("uv", new THREE.Float32BufferAttribute([0, 2, 0, 0, 2, 0], 2));
  const posGeo = new THREE.BufferGeometry();
  posGeo.setAttribute("position", postGeo.getAttribute("position"));
  const probe = (m: THREE.Material, g: THREE.BufferGeometry = quad.geometry) => new THREE.Mesh(g, m);
  const live = composer ? composer.readBuffer : null;
  /** One unit per material and object variant under `root`, lit by `into`'s lights, plus the clay override. */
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
    list.push([probe(clay), camera, live, into]);
    return list;
  };
  const compileAll = async (list: Unit[]) => {
    for (const unit of list) {
      await lull();
      await compileUnit(unit);
      await frame();
    }
  };
  {
    const list = units(scene, scene);
    // The shadow pass draws the (position-only) proxies with its depth material: back faces (front-sided) and both
    // (double-sided), with the scene's lights but no fog.
    for (const side of [THREE.BackSide, THREE.DoubleSide]) {
      const m = new THREE.MeshDepthMaterial({ side });
      probes.push(m);
      list.push([probe(m, posGeo), camera, scratch, scene, true]);
    }
    list.push([probe(plan), ortho, scratch, scene]);
    if (gtao && finish && smaa) {
      const s = smaa as unknown as Record<"_materialEdges" | "_materialWeights" | "_materialBlend", THREE.Material>;
      for (const m of [gtao.gtaoMaterial, gtao.pdMaterial, finish.material, s._materialEdges, s._materialWeights]) list.push([probe(m, postGeo), ortho, live, undefined]);
      list.push([probe(s._materialBlend, postGeo), ortho, null, undefined]);
    }
    try {
      await compileAll(list);
    } catch {
      return abort();
    }
    mark("compiled");
  }
  if (signal.aborted) return abort();

  // Upload every texture and buffer before the first visible frame, a slice at a time (the clay hold hides
  // the garden, so its textures would otherwise upload mid-scroll at the swap).
  try {
    const textures = new Set<THREE.Texture>();
    scene.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      for (const x of m ? (Array.isArray(m) ? m : [m]) : [])
        for (const val of Object.values(x)) if ((val as THREE.Texture)?.isTexture && !(val as THREE.Texture).isRenderTargetTexture) textures.add(val as THREE.Texture);
    });
    let t = performance.now();
    for (const tex of textures) {
      renderer.initTexture(tex);
      if (performance.now() - t > 6) {
        await stage.drained(); // uploads go through a shared transfer buffer: a full one blocks the next upload
        await lull();
        t = performance.now();
      }
    }
    // Buffers upload on first draw: draw the world in chunks into a 1 px target from a camera that sees it all.
    // The shadow map goes first: it uploads the proxies (one per frame: each is a buffer of several MB, and the
    // copy is main-thread time), and the draws below sample it.
    if (sun.castShadow && renderer.shadowMap.enabled)
      for (const c of casters) {
        for (const o of casters) o.visible = o === c;
        renderer.shadowMap.needsUpdate = true;
        renderer.setRenderTarget(scratch);
        renderer.render(scene, shadowOnly);
        renderer.setRenderTarget(null);
        await stage.drained();
        await lull();
      }
    refreshShadows();
    const all = new THREE.OrthographicCamera(-600, 600, 600, -600, 1, 4000);
    all.position.set(0, 2000, 0);
    all.lookAt(0, 0, 0);
    all.updateMatrixWorld();
    const parts = [...world.root.children];
    const shown = parts.map((o) => o.visible);
    try {
      for (let i = 0; i < parts.length; i += 24) {
        parts.forEach((o, k) => (o.visible = shown[k] && k >= i && k < i + 24));
        // Lite's programs are keyed to the canvas (hidden under the poster), desktop's to any render target.
        renderer.setRenderTarget(live && scratch);
        if (!live) renderer.setViewport(0, 0, 1, 1);
        renderer.render(scene, all);
        if (!live) renderer.setViewport(0, 0, stage.size.width, stage.size.height);
        renderer.setRenderTarget(null);
        await stage.drained();
        await lull();
      }
    } finally {
      parts.forEach((o, k) => (o.visible = shown[k]));
    }
    mark("uploaded");
  } catch {
    return abort();
  }

  /** Shadows-off rung: compile the shadowless variants first (in lulls), then drop the shadow (no stall). */
  let shadowless: Promise<void> | null = null;
  const dropShadows = () =>
    (shadowless ??= (async () => {
      const twin = new THREE.Scene();
      twin.fog = scene.fog;
      twin.environment = scene.environment;
      for (const l of [hemi, sun, fill, ...glows]) twin.add(l.clone());
      twin.children.forEach((l) => (l.castShadow = false));
      await compileAll(units(world.root, twin)).catch(() => undefined);
      if (!stage.quality.shadow) sun.castShadow = false;
    })());

  onProgress(1);
  mark("ready");

  // ---- Frame state
  let target = 0;
  let q = 0;
  let pendingQ = 0;
  let cutAt = -1;
  let clayOn = true;
  let wantClay = true;
  let swapAt = -1;
  applyClay(true);
  let roofOn = false;
  world.roofGroup.visible = false;
  let elapsedNow = 0;
  let exposure = 1.05;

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
  if (dev) {
    const a = stage.size.width / stage.size.height;
    overview = new THREE.OrthographicCamera(-11 * a, 11 * a, 11, -11, 0.1, 200);
    overview.up.set(1, 0, 0);
    overview.position.set(0, 60, -1.3);
    overview.lookAt(0, 0, -1.3);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0x1f5e44,
      depthTest: false,
    });
    for (const c of rail.curves) overlay.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(c.getPoints(80)), lineMat));
    marker.renderOrder = overlay.renderOrder = 10;
    overlay.add(marker);
    scene.add(overlay);
  }

  /** Paper backdrop and clay fog that land on exactly the page's paper (no band where the floor meets the sky). */
  const paperize = (exp: number) => {
    // Desktop tone-maps everything, fog and backdrop included, in the finish pass. Lite draws to the canvas,
    // where three applies fog after tone mapping and clears to the untouched background: paper as is.
    if (composer) backdrop.copy(untone(paper, exp, scene.fog!.color));
    else (scene.fog as THREE.Fog).color.copy(backdrop.copy(paper));
  };

  const draw = (dt: number, elapsed: number) => {
    elapsedNow = elapsed;
    // Progress: rate-3 camera smoothing, or discrete cuts behind the veil when motion is reduced.
    if (reduced) {
      const s = snap(target);
      if (s !== pendingQ) {
        pendingQ = s;
        cutAt = elapsed + VEIL_S;
        opts.onVeil();
      }
      if (cutAt >= 0 && elapsed >= cutAt) {
        q = pendingQ;
        cutAt = -1;
      }
    } else {
      q += (target - q) * damp(RATE.camera, dt);
      if (instant || Math.abs(target - q) < 1e-5) q = target;
    }

    rail.pose(q, pos, look);
    if (!reduced) {
      // Idle orbit, ±3° on a 12 s sine, during the clay hold and the outro.
      const idle = 1 - smooth(0.03, 0.06, q) + smooth(0.955, 0.975, q);
      if (idle > 0)
        pos
          .sub(look)
          .applyAxisAngle(THREE.Object3D.DEFAULT_UP, idle * THREE.MathUtils.degToRad(3) * Math.sin((elapsed / 12) * Math.PI * 2))
          .add(look);
    }
    camera.position.copy(pos);
    camera.lookAt(look);

    // Clay swap lands behind the veil.
    const clayNow = q < TOUR.swap;
    if (clayNow !== wantClay) {
      wantClay = clayNow;
      swapAt = reduced ? elapsed : elapsed + VEIL_S;
      if (!reduced) opts.onVeil();
    }
    if (swapAt >= 0 && elapsed >= swapAt) {
      applyClay((clayOn = wantClay));
      swapAt = -1;
    }
    const roof = pos.y < ROOF_Y && !overview;
    if (roof !== roofOn) {
      roofOn = world.roofGroup.visible = roof;
      shadowsDirty = true;
    }

    // Room lights follow the stop the camera is in; they fade at the stop edges so they can move unseen.
    const s = stopAt(q);
    const stop = s ? s.i : q < TOUR.walk ? 0 : STOPS.length - 1;
    const roomW = s ? smooth(0, 0.12, s.t) * (1 - smooth(0.9, 1, s.t)) : q < TOUR.walk ? smooth(TOUR.dive, TOUR.walk, q) : 0;
    const inside = 1 - smooth(ROOF_Y - 1.6, ROOF_Y + 0.4, pos.y);
    const dwell = s ? smooth(0.2, 0.35, s.t) * (1 - smooth(0.85, 0.97, s.t)) : 1;
    exposure += (rig(stop, inside, roomW, clayOn, pos, dwell) - exposure) * damp(RATE.camera, dt);
    renderer.toneMappingExposure = exposure;
    const fog = scene.fog as THREE.Fog;
    if (clayOn) paperize(exposure);
    else fog.color.set(HAZE);
    const d = pos.distanceTo(look);
    // Clay: the house (within ~15 m of the look point) stays clear; the floor beyond it melts into the paper.
    fog.near = clayOn ? d + 18 : 110;
    fog.far = clayOn ? d + 60 : 380;
    // Near plane: 6 cm when walking past door jambs, 50 cm outside (depth precision for the dollhouse and AO).
    const near = THREE.MathUtils.lerp(0.5, 0.06, inside);
    // Portrait interiors: a wider lens (a 65° vertical lens is only ~33° across on a phone, all wall) and the
    // view shifted down so the room's subject sits above the room card instead of under it.
    const wantLift = PORTRAIT.lift * tall * inside;
    if (Math.abs(near - camera.near) > 1e-3 || Math.abs(wantLift - lift) > 1e-4) {
      camera.near = near;
      lift = wantLift;
      camera.fov = THREE.MathUtils.lerp(camera.aspect < 1 ? 65 : 55, PORTRAIT.fov, tall * inside);
      const { width: w, height: h } = stage.size;
      if (lift > 0) camera.setViewOffset(w, h, 0, h * lift, w, h);
      else camera.clearViewOffset();
      camera.updateProjectionMatrix();
    }

    if (!reduced && !lite) world.update(dt);
    if (shadowsDirty) refreshShadows();
    if (overview) {
      marker.position.copy(pos);
      renderer.render(scene, overview);
    } else if (composer) {
      bindDepth();
      finish!.uniforms.exposure.value = exposure;
      composer.render(dt);
    } else renderer.render(scene, camera);

    // Frame out: projected anchors, compass, minimap.
    dir.copy(look).sub(pos).normalize();
    out.q = q;
    out.yaw = Math.atan2(-dir.x, -dir.z);
    out.pitch = Math.asin(dir.y);
    out.mu = (pos.z - MAP.z0) / (MAP.z1 - MAP.z0);
    out.mv = (MAP.x - pos.x) / (2 * MAP.x);
    pinAnchors.forEach((p, i) => project(p, out.pins, i * 3));
    project(eyeAnchors[s ? s.i : 0], out.eye, 0);
    if (!s) out.eye[2] = 0;
    opts.onFrame(out);
  };

  // ---- Snapshots: drawn into offscreen targets between live frames, read back asynchronously (PBO) and
  // JPEG-encoded by the browser off the main thread. The live canvas is never resized or blocked.
  const [SW, SH] = lite ? [800, 450] : [1200, 675];
  // Stills supersample 2x2 instead of MSAA: the finish pass's bilinear tap at each output pixel centre averages the
  // four source texels. A multisampled target made Mesa recompile every world program on the first still (a 400 ms
  // GPU-process stall); the live view draws single-sampled (SMAA), so these variants already exist.
  const stillHdr = new THREE.WebGLRenderTarget(SW * 2, SH * 2, {
    type: THREE.HalfFloatType,
  });
  const stillLdr = new THREE.WebGLRenderTarget(SW, SH);
  const mapRt = new THREE.WebGLRenderTarget(MAP_W, MAP_H, { samples: 4 });
  const finishStill = new THREE.ShaderMaterial({
    ...FINISH,
    uniforms: THREE.UniformsUtils.clone(FINISH.uniforms),
  });
  const finishQuad = new FullScreenQuad(finishStill);
  let disposed = false;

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
      const done = (e: MessageEvent<{ id: number; blob: Blob | null }>) => {
        if (e.data.id !== id) return;
        worker.removeEventListener("message", done);
        resolve(e.data.blob);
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
        while (!disposed && performance.now() - lastScroll < 300) await new Promise((r) => setTimeout(r, 100));
        if (disposed) throw aborted();
        await new Promise((r) => (typeof requestIdleCallback === "function" ? requestIdleCallback(r, { timeout: 500 }) : setTimeout(r, 0)));
        if (performance.now() - lastScroll >= 300) break;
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
    for (let y = 0; y < h; y++) img.data.set(fallback.subarray((h - 1 - y) * row, (h - y) * row), y * row); // GL rows are bottom-up
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    c.getContext("2d")!.putImageData(img, 0, 0);
    return c.toDataURL("image/jpeg", 0.82);
  };

  /** Renders one offscreen view with `setup`, then puts the live state back (the next draw refreshes shadows). */
  const offscreen = (setup: () => void, render: () => void) => {
    overlay.visible = false;
    setup();
    refreshShadows();
    render();
    overlay.visible = true;
    world.roofGroup.visible = roofOn;
    applyClay(clayOn);
    room = -1;
  };

  const shots = async (): Promise<Shots> => {
    const still = new THREE.PerspectiveCamera(55, 16 / 9, 0.06, 3000);
    const rooms: string[] = [];
    // Stills only feed the minimap, hover cards and drawer, so they wait for the visitor to stop scrolling
    // (near the section too): eight offscreen renders and readbacks would otherwise land mid-scroll.
    const settle = async () => {
      for (let k = 0; k < 3; k++) await frame();
      while (!disposed && performance.now() - lastScroll < 300) await new Promise((r) => setTimeout(r, 100));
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
            applyClay(false);
            world.roofGroup.visible = true;
            rail.pose(dwellAt(i), still.position, look);
            still.lookAt(look);
            still.updateMatrixWorld();
            finishStill.uniforms.exposure.value = rig(i, 1, 1, false);
            (scene.fog as THREE.Fog).color.set(HAZE);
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
          applyClay(true);
          scene.overrideMaterial = plan;
          world.roofGroup.visible = false;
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
    } catch (e) {
      rooms.forEach((u) => URL.revokeObjectURL(u));
      throw e;
    }
  };

  // GPU pacing, as in build.ts: at most two frames in flight, extra rAFs skip (fence polling never blocks), so
  // uncapped rAF cannot queue frames until a WebGL call stalls the main thread. Skipped time carries into dt.
  const inFlight: WebGLSync[] = [];
  let owed = 0;
  const loop = (dt: number, elapsed: number) => {
    // A fence from before a context loss reads null (not UNSIGNALED), so it drains instead of stalling the loop.
    while (inFlight.length && gl.getSyncParameter(inFlight[0], gl.SYNC_STATUS) !== gl.UNSIGNALED) gl.deleteSync(inFlight.shift()!);
    owed = Math.min(0.05, owed + dt);
    if (inFlight.length > 1) return;
    draw(owed, elapsed);
    owed = 0;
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
      world,
      rail: () => rail,
      setTarget: (x: number) => (target = x),
      state: () => ({
        q,
        target,
        pendingQ,
        cutAt,
        elapsed: elapsedNow,
        frames: renderer.info.render.frame,
      }),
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
    setTarget(x) {
      target = THREE.MathUtils.clamp(x, 0, 1);
    },
    shots,
    park(on) {
      if (on) stage.stop();
      else stage.start(loop);
    },
    dispose() {
      disposed = true;
      removeEventListener("scroll", onScroll);
      encoder?.terminate();
      stage.stop();
      disposeKit(kit);
      clay.dispose();
      plan.dispose();
      sun.dispose();
      quad.geometry.dispose();
      postGeo.dispose();
      posGeo.dispose();
      composer?.passes.forEach((p) => p.dispose());
      composer?.dispose();
      stillHdr.dispose();
      stillLdr.dispose();
      mapRt.dispose();
      scratch.dispose();
      finishQuad.dispose();
      finishStill.dispose();
      marker.geometry.dispose();
      (marker.material as THREE.Material).dispose();
      overlay.traverse((o) => (o as THREE.Line).geometry?.dispose());
      stage.dispose();
      if (process.env.NODE_ENV !== "production") delete (window as unknown as { __tour?: unknown }).__tour;
    },
  };
}
