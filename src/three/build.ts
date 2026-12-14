// Process "Build it" engine: the villa rig standing on its own vellum plan, seen from a
// 3/4 overhead camera with a slow idle orbit. The section's anime timeline drives set(p, cam).
import * as THREE from "three";
import { createStage } from "./stage";
import { PLAN_SHEET, createVellumPlanTexture } from "./textures";
import { revealMaterial, villaSteps, type VillaWorldRig } from "./villa";

/** Dev timeline marks (build:*), for correlating frame gaps with boot steps. */
const mark = (name: string) => void (process.env.NODE_ENV !== "production" && performance.mark(`build:${name}`));

const INK = 0x0b100d;
const TARGET = new THREE.Vector3(0.4, 1.2, 0.6);
const PITCH = [62, 26]; // degrees above the horizon, before and after the build
const YAW = [-24, 11]; // +35° over the build
const RADIUS = 46; // ×0.82 by the end of the build
const ORBIT = 0.6; // idle orbit, degrees per second
const D = THREE.MathUtils.DEG2RAD;

export interface BuildEngine {
  /** p: rig progress 0..1. cam: camera move 0..1 (pitch, radius and yaw). */
  set: (p: number, cam: number) => void;
  dispose: () => void;
}

export interface BuildOptions {
  /** Mobile quality: DPR 1.25, no shadows, coarser foliage. */
  lite?: boolean;
  /** Reduced motion: no idle orbit. */
  still?: boolean;
  /** The first real frame is about to be drawn; the canvas shows nothing (keep the poster up) until then. */
  onReady?: () => void;
}

/** Layout size (CSS px) of the poster image: the drawn sheet's 4:3 canvas. */
const SHEET_PX = { w: 2048, h: 1536 };

/** Sizes the lens for a w×h stage. Returns the pull-back factor narrow screens need to keep the plot's width. */
function lens(camera: THREE.PerspectiveCamera, w: number, h: number) {
  camera.aspect = w / h;
  // Desktop: push the villa right of the copy stack. Portrait: lift it above the copy.
  if (w >= 900) camera.setViewOffset(w, h, -w * 0.1, -h * 0.02, w, h);
  else camera.setViewOffset(w, h, 0, h * 0.17, w, h);
  camera.updateProjectionMatrix();
  return Math.max(1, 1.25 / camera.aspect);
}

const spherical = new THREE.Spherical();
function aim(camera: THREE.PerspectiveCamera, cam: number, idle: number, fit: number) {
  const pitch = THREE.MathUtils.lerp(PITCH[0], PITCH[1], cam);
  spherical.set(RADIUS * fit * (1 - 0.18 * cam), (90 - pitch) * D, (THREE.MathUtils.lerp(YAW[0], YAW[1], cam) + idle) * D);
  camera.position.setFromSpherical(spherical).add(TARGET);
  camera.lookAt(TARGET);
}

/** CSS matrix3d taking a W×H element onto the screen quad p (TL, TR, BR, BL): the square-to-quad homography. */
export function quadMatrix(p: number[][], W: number, H: number) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / den;
  const h = (dx1 * dy3 - dx3 * dy1) / den;
  const m = [x1 - x0 + g * x1, y1 - y0 + g * y1, x3 - x0 + h * x3, y3 - y0 + h * y3];
  return `matrix3d(${m[0] / W},${m[1] / W},0,${g / W},${m[2] / H},${m[3] / H},0,${h / H},0,0,1,0,${x0},${y0},0,1)`;
}

/**
 * The plan sheet as an image (the drawn sheet, exported with this poster's tone baked in), CSS-projected exactly
 * where the engine's first frame draws it. Process shows it while Explore holds the page's one WebGL context, so
 * the section never scrolls in as bare ink, and the engine then fades in over it without a jump. An image decodes
 * off the main thread; drawing the sheet here cost a long task and a 40+ ms GPU raster mid-scroll. Returns a disposer.
 */
export function createPoster(container: HTMLElement): () => void {
  const sheet = new Image(SHEET_PX.w, SHEET_PX.h);
  sheet.decoding = "async";
  sheet.alt = "";
  sheet.src = "/stills/sheet.webp";
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 600);
  const v = new THREE.Vector3();
  sheet.style.cssText = `position:absolute;left:0;top:0;width:${SHEET_PX.w}px;height:${SHEET_PX.h}px;max-width:none;transform-origin:0 0;image-rendering:-webkit-optimize-contrast`; // an upscaled stand-in: bilinear is enough
  const layout = () => {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    aim(camera, 0, 0, lens(camera, w, h));
    camera.updateMatrixWorld();
    const quad = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([sx, sz]) => {
      v.set((sx * PLAN_SHEET.w) / 2, 0, (sz * PLAN_SHEET.d) / 2).project(camera);
      return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
    });
    sheet.style.transform = quadMatrix(quad, SHEET_PX.w, SHEET_PX.h);
  };
  layout();
  container.appendChild(sheet);
  const ro = new ResizeObserver(layout);
  ro.observe(container);
  return () => {
    ro.disconnect();
    sheet.remove();
  };
}

// One villa per page, built ahead in idle slices and kept across engines: its geometry and textures are CPU-side
// and each engine uploads them again, so an engine created as Explore lets go of the context does no geometry work.
interface RigJob {
  lite: boolean;
  steps: Generator<void, VillaWorldRig, void>;
  rig?: VillaWorldRig;
}
let job: RigJob | null = null;
const rigJob = (lite: boolean) => (job?.lite === lite ? job : (job = { lite, steps: villaSteps({ lite }) }));
/** Runs one build step; returns the rig once it is built. */
const advance = (j: RigJob) => {
  if (!j.rig) {
    const r = j.steps.next();
    if (r.done) j.rig = r.value;
  }
  return j.rig;
};

/**
 * Builds the villa (textures first) in idle slices ahead of the engine, only while the page is at rest: a step
 * (one generated texture) can take 20 ms, a dropped frame mid-scroll. Returns a canceller.
 */
export function prewarm(lite: boolean): () => void {
  const j = rigJob(lite);
  const idle = window.requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 50));
  const cancel = window.cancelIdleCallback ?? window.clearTimeout;
  let lastScroll = performance.now();
  const onScroll = () => void (lastScroll = performance.now());
  addEventListener("scroll", onScroll, { passive: true });
  const stop = () => {
    cancel(id);
    removeEventListener("scroll", onScroll);
  };
  const run = (d?: IdleDeadline) => {
    for (let n = 0; !j.rig && performance.now() - lastScroll > 300 && (d ? d.timeRemaining() > 2 : n < 1); n++) advance(j);
    if (j.rig) stop();
    else id = idle(run);
  };
  let id = idle(run);
  return stop;
}

/** Returns null when WebGL is unavailable. */
export function createBuild(container: HTMLElement, { lite = false, still = false, onReady }: BuildOptions = {}): BuildEngine | null {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(INK);
  const fog = new THREE.Fog(INK, 50, 150);
  scene.fog = fog;
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 600);
  let fit = 1;
  let shadowsDrawnAt = -1; // rig progress the shadow map was last drawn at
  let inFlight: WebGLSync[] = []; // fences after the last drawn frames, oldest first

  const stage = createStage({
    container,
    lite,
    // MSAA on every path: the stage renders at 1.5x at most (1.25x lite), below the native DPR of retina screens
    // and phones, and the slats and mullions stair-step without it. The buffer is small enough for it to be cheap.
    antialias: true,
    shadowSize: 2048, // the ladder steps to 1024 after resolution, then fades shadows out
    onResize: (w, h) => {
      fit = lens(camera, w, h);
      fog.near = 50 * fit;
      fog.far = 150 * fit;
    },
    onContextRestored: () => {
      scene.environment = stage?.environment() ?? null;
      shadowsDrawnAt = -1;
      inFlight = []; // sync objects die with the context
    },
    // Shadows off fades them out and stops redrawing the map. The light keeps casting: dropping its shadow would
    // recompile every program, a stall of most of a second just when the device is already struggling.
    onQuality: (q) => {
      if (lite) return;
      sun.shadow.intensity = q.shadow ? 1 : 0;
      if (q.shadow && sun.shadow.mapSize.x !== q.shadow) {
        sun.shadow.mapSize.set(q.shadow, q.shadow);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      shadowsDrawnAt = -1;
    },
  });
  if (!stage) return null;
  const { renderer } = stage;
  scene.environmentIntensity = 0.4;
  // Shadows only change while the rig moves: the idle orbit moves the camera, never the sun or the geometry.
  renderer.shadowMap.autoUpdate = false;

  // Golden hour: a low warm sun from front-right rakes long shadows across the sheet.
  scene.add(new THREE.HemisphereLight(0xc9d6e2, 0x2a2419, 0.55));
  const sun = new THREE.DirectionalLight(0xffd6a0, 3.2);
  sun.position.set(20, 15, 14);
  sun.castShadow = !lite;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 17, bottom: -17, near: 1, far: 80 });
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.025;
  scene.add(sun);

  const j = rigJob(lite);
  let rig: VillaWorldRig | null = null;

  const planTex = createVellumPlanTexture();
  planTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const planGeo = new THREE.PlaneGeometry(PLAN_SHEET.w, PLAN_SHEET.d).rotateX(-Math.PI / 2);
  const planMat = new THREE.MeshStandardMaterial({ map: planTex, roughness: 0.92, metalness: 0, transparent: true });
  const plan = new THREE.Mesh(planGeo, planMat);
  plan.receiveShadow = true;
  plan.renderOrder = 1; // after the (transparent) lawn, so the fading sheet blends over grass instead of ink
  scene.add(plan);

  // Start-up, one short step per frame and nothing drawn until it is done: the environment, then every program
  // (linked on a drained GPU queue, so no frame waits on a shader), then one texture upload per frame, then
  // throwaway frames of the build at four stages (buffers, first draws and the shadow pass) so the click never
  // waits on any of it. Every step that makes a synchronous GL call first lets the GPU queue drain.
  const gl = renderer.getContext() as WebGL2RenderingContext;
  let disposed = false;
  // Scroll lulls: every GPU step below waits until the page has not scrolled for 250 ms. On Mesa a program link
  // stalls the whole GPU process (the compositor too) for 50-180 ms, so mid-scroll each one drops frames; at rest
  // nothing on screen moves (the poster stays up until the first frame), so the same stall is not seen.
  let lastScroll = performance.now();
  const onScroll = () => void (lastScroll = performance.now());
  addEventListener("scroll", onScroll, { passive: true });
  const lull = async () => {
    while (!disposed && performance.now() - lastScroll < 250) await new Promise((r) => setTimeout(r, 50));
  };
  async function boot() {
    // The villa is usually built ahead by prewarm(); otherwise its remaining steps run here, ~8 ms per frame.
    for (;;) {
      const t = performance.now();
      while (!advance(j) && performance.now() - t < 8);
      if (j.rig) break;
      await new Promise((r) => requestAnimationFrame(r));
      if (disposed) return;
    }
    rig = j.rig;
    scene.add(rig.group);
    revealMaterial(planMat, rig.reveal, true); // the drawing dissolves as the lawn grows out over it
    await lull();
    if (disposed) return;
    scene.environment = await stage!.environmentAsync();
    mark("env");
    // One material variant per link: queued together, the GPU process links them back to back and stalls the
    // page's compositing for 250+ ms; one per frame keeps each stall to a single program.
    const seen = new Set<string>();
    const units: THREE.Object3D[] = [];
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const key = `${(m.material as THREE.Material).uuid}|${+!!(o as THREE.InstancedMesh).isInstancedMesh}|${!!(o as THREE.InstancedMesh).instanceColor}|${!!m.geometry.attributes.color}`;
      if (!seen.has(key) && seen.add(key)) units.push(o);
    });
    // compile() skips hidden objects, and the rig hides most of the villa until its step: show all while linking
    const hidden: THREE.Object3D[] = [];
    scene.traverse((o) => void (!o.visible && hidden.push(o)));
    try {
      for (const o of units) {
        await lull();
        if (disposed) return;
        hidden.forEach((h) => (h.visible = true));
        const job = stage!.link(o, camera, null, scene); // compiles synchronously, then waits
        hidden.forEach((h) => (h.visible = false));
        await job;
      }
    } finally {
      hidden.forEach((h) => (h.visible = false));
    }
    mark("linked");
    // The shadow pass makes its depth programs on first draw and uses them at once (a blocking link). Make the
    // same variants here: three's depth material as the pass sets it up per caster (all front-sided here, so
    // drawn back-sided), with the scene's lights, no fog and a render target bound (no tone mapping).
    const casters = new THREE.Group();
    const kinds = new Set<string>();
    scene.traverse((o) => {
      const m = o as THREE.InstancedMesh;
      if (!m.isMesh || !m.castShadow) return;
      const kind = `${!!(m.material as THREE.MeshStandardMaterial).map}|${!!m.isInstancedMesh}|${!!m.instanceColor}|${!!m.geometry.attributes.color}|${!!m.geometry.attributes.normal}`;
      if (kinds.has(kind)) return;
      kinds.add(kind);
      const depth = new THREE.MeshDepthMaterial({ side: THREE.BackSide, map: (m.material as THREE.MeshStandardMaterial).map });
      const proxy = m.isInstancedMesh ? new THREE.InstancedMesh(m.geometry, depth, 1) : new THREE.Mesh(m.geometry, depth);
      if (m.isInstancedMesh) (proxy as THREE.InstancedMesh).instanceColor = m.instanceColor;
      casters.add(proxy);
    });
    const target = new THREE.WebGLRenderTarget(1, 1);
    scene.fog = null;
    for (const c of casters.children) {
      await lull();
      if (disposed) break;
      scene.fog = null;
      const linked = stage!.link(c, camera, target, scene); // compiles synchronously, then waits
      scene.fog = fog;
      await linked;
    }
    target.dispose();
    mark("depth");
    const uploads = new Set<THREE.Texture>();
    scene.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (mat) for (const v of Object.values(mat)) if (v instanceof THREE.Texture) uploads.add(v);
    });
    for (const t of uploads) {
      await lull();
      if (disposed) return;
      renderer.initTexture(t);
      await stage!.drained();
    }
    mark("textures");
    for (const k of [0.25, 0.5, 0.75, 1]) {
      await lull();
      if (disposed) return;
      mark(`frame:${k}`);
      rig.update(k, 0);
      renderer.shadowMap.needsUpdate = true;
      renderer.render(scene, camera);
      await stage!.drained(); // the driver builds each program's variants on its first draw
    }
    shadowsDrawnAt = -1;
    removeEventListener("scroll", onScroll);
    mark("ready");
  }
  let booted = false;
  let readied = false;
  boot().then(
    () => void (booted = !disposed),
    () => undefined, // disposed mid-boot
  );

  let p = 0;
  let cam = 0;
  let idle = 0;

  stage.start((dt, elapsed) => {
    if (!still) idle += ORBIT * dt;
    if (!booted) return;
    if (!readied) {
      readied = true;
      onReady?.();
    }
    // GPU pacing: at most two frames in flight. Uncapped rAF (benchmarks, fast screens) otherwise queues frames faster
    // than the GPU drains them, until some WebGL call stalls the main thread for 50-300 ms. While the frame before
    // last is unfinished this frame is skipped (fence polling never blocks); under vsync its fence has long signalled.
    // A fence from before a context loss reads null (not UNSIGNALED), so it drains instead of stalling the loop.
    while (inFlight.length && gl.getSyncParameter(inFlight[0], gl.SYNC_STATUS) !== gl.UNSIGNALED) gl.deleteSync(inFlight.shift()!);
    if (inFlight.length > 1) return;
    rig!.update(p, elapsed);
    plan.visible = rig!.reveal.value < 26;
    if (p !== shadowsDrawnAt && sun.shadow.intensity) {
      shadowsDrawnAt = p;
      renderer.shadowMap.needsUpdate = true;
    }
    aim(camera, cam, idle, fit);
    renderer.render(scene, camera);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (fence) inFlight.push(fence);
  });

  return {
    set(nextP, nextCam) {
      p = nextP;
      cam = nextCam;
    },
    dispose() {
      disposed = true;
      removeEventListener("scroll", onScroll);
      rig?.dispose();
      planTex.dispose();
      planGeo.dispose();
      planMat.dispose();
      stage.dispose();
    },
  };
}
