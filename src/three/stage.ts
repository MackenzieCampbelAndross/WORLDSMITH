// Shared WebGL renderer factory. Owns the canvas, sizing, the render loop, pausing,
// context loss and the adaptive quality ladder. Engines (tour.ts, build.ts) own scenes, cameras and rendering.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

/** One rung of the adaptive quality ladder. Level 0 is full quality. */
export interface Quality {
  level: number;
  dpr: number;
  /** The engine's ambient-occlusion pass may run. */
  ao: boolean;
  /** Shadow map size; 0 = shadows off. */
  shadow: number;
}

export interface StageOptions {
  /** Element the canvas is appended to; the canvas fills it and follows its size. */
  container: HTMLElement;
  /** Mobile/coarse quality: DPR cap 1.25 and shadows off by default. Coarse pointers get the 1.25 cap regardless. */
  lite?: boolean;
  /** Shadow map on (one directional light, 1024 map is the engine's job). Default: !lite. */
  shadows?: boolean;
  /** Shadow map size at full quality; above 1024 the ladder steps it to 1024 before switching shadows off. Default 1024. */
  shadowSize?: number;
  /** The engine has an AO pass the ladder may switch off (after resolution, before shadows). */
  ao?: boolean;
  /** MSAA on the default framebuffer. Default: !lite and DPR < 2. Engines with their own AA pass false. */
  antialias?: boolean;
  /** Tone-mapping exposure (ACES filmic). Default 0.78. */
  exposure?: number;
  /** Called on creation and every resize with CSS pixel size; update camera aspect here. */
  onResize?: (width: number, height: number) => void;
  /** Context lost: the loop is paused. Show the poster. */
  onContextLost?: () => void;
  /** Context back: rebuild GPU resources the engine created (render targets, env maps), then the loop resumes. */
  onContextRestored?: () => void;
  /**
   * Adaptive quality moved a rung (either way). DPR is already applied to the renderer; the engine applies AO
   * and the shadow size, and owns switching shadows off and on (the stage leaves shadowMap.enabled alone, since
   * flipping it recompiles every program).
   */
  onQuality?: (q: Quality) => void;
}

export interface Stage {
  renderer: THREE.WebGLRenderer;
  canvas: HTMLCanvasElement;
  /** Current CSS pixel size of the container. */
  size: { width: number; height: number };
  /** Current ladder rung (also mirrored on canvas.dataset.quality for debugging). */
  readonly quality: Quality;
  /** Runs frame(dt, elapsed) each rAF while on screen, tab visible and context alive. dt in s, clamped to 0.05. */
  start: (frame: (dt: number, elapsed: number) => void) => void;
  stop: () => void;
  /** Prefiltered RoomEnvironment for scene.environment. The PMREM generator is freed at once; dispose() frees the texture. */
  environment: () => THREE.Texture;
  /**
   * The same environment without a long task: its shaders are linked first (stage.link), then the PMREM is drawn
   * on a drained GPU queue. Spread over a few frames; prefer it to environment() on any path the visitor sees.
   */
  environmentAsync: () => Promise<THREE.Texture>;
  /** Resolves once the GPU has run everything queued so far (a fence polled once per frame; never blocks). */
  drained: () => Promise<void>;
  /**
   * Compiles `root`'s programs as drawn by `camera` into `target` (null: the canvas) with `into`'s lights, waits
   * for the links on a drained queue, then makes each new program's first-use queries (link status, uniform
   * locations) while they answer at once. A program first used by a draw instead blocks the main thread until
   * its link is done (40-110 ms per program on Mesa/ANGLE).
   */
  link: (root: THREE.Object3D, camera: THREE.Camera, target?: THREE.WebGLRenderTarget | null, into?: THREE.Scene) => Promise<void>;
  /**
   * Holds the quality ladder where it is (frames are not counted) while `on`: a rung change resizes the drawing
   * buffer (a 60-70 ms task at DPR 2), so callers hold it through boot work they schedule themselves (an intro).
   * The ladder also ignores its first 2.5 s after every start.
   */
  hold: (on: boolean) => void;
  /** Stops everything, frees the renderer and its context, removes the canvas. Idempotent. */
  dispose: () => void;
}

// Ladder (60 fps target, 16.7 ms): step down when two windows in a row have a p95 frame over 18 ms (one window
// is often a scroll-driven UI burst, not a steady load). The bar is 60 fps, not the display's refresh: a 120 Hz
// display missing a vsync lands on 16.7 ms, still 60 fps. On displays slower than 60 Hz the bar rises to 1.15 x
// the window's p10, so they step down only when they miss frames. A window spans at least 1 s and 60 frames, so
// uncapped rAF (benchmarks) cannot turn one stall into a slow window. Step up only after 3 s of p90 under 9 ms,
// and never within 8 s of a step down.
const WINDOW = 60;
const WINDOW_MS = 1000;
const SLOW_MS = 18;
const FAST_MS = 9;
const FAST_FOR_MS = 3000;
const HOLD_MS = 8000;
/** A rung change resizes the buffers (a visible hitch): it waits for this long without scrolling... */
const LULL_MS = 250;
/** ...unless the page has kept scrolling this long with its p95 frame over STRUGGLE_MS (under ~28 fps). */
const DEFER_MAX_MS = 2500;
const STRUGGLE_MS = 2 * SLOW_MS;

/** Dev timeline marks (stage:*), for correlating frame gaps with context creation and teardown. */
const mark = (name: string) => void (process.env.NODE_ENV !== "production" && performance.mark(`stage:${name}`));

/** Creates a stage, or null when WebGL is unavailable (show the HTML fallback). */
export function createStage(opts: StageOptions): Stage | null {
  mark("create");
  const { container, lite = false } = opts;
  const deviceDpr = window.devicePixelRatio || 1;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const maxDpr = Math.min(deviceDpr, lite || coarse ? 1.25 : 1.5);
  const shadows = opts.shadows ?? !lite;
  const shadowSize = opts.shadowSize ?? 1024;

  // Rungs: resolution first (0.25 steps to 1), then AO, then a 1024 shadow map, then no shadows.
  const ladder: Quality[] = [];
  for (let d = maxDpr; ; d = Math.max(1, d - 0.25)) {
    ladder.push({
      level: ladder.length,
      dpr: d,
      ao: !!opts.ao,
      shadow: shadows ? shadowSize : 0,
    });
    if (d <= 1) break;
  }
  const floor = ladder[ladder.length - 1];
  if (opts.ao) ladder.push({ ...floor, level: ladder.length, ao: false });
  if (shadows && shadowSize > 1024)
    ladder.push({
      ...ladder[ladder.length - 1],
      level: ladder.length,
      shadow: 1024,
    });
  if (shadows)
    ladder.push({
      ...ladder[ladder.length - 1],
      level: ladder.length,
      shadow: 0,
    });
  // Dev: ?rung=N pins the ladder at rung N (no adaptation), for measuring each rung.
  const rung = process.env.NODE_ENV !== "production" ? new URLSearchParams(location.search).get("rung") : null;
  const pinned = rung !== null;
  let quality = ladder[Math.min(ladder.length - 1, Math.max(0, Number(rung) || 0))];

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: opts.antialias ?? (deviceDpr < 2 && !lite),
      powerPreference: "high-performance",
    });
  } catch {
    return null;
  }
  const canvas = renderer.domElement;
  canvas.style.cssText = "display:block;width:100%;height:100%";
  canvas.dataset.quality = String(quality.level);
  renderer.setPixelRatio(quality.dpr);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = opts.exposure ?? 0.78;
  renderer.shadowMap.enabled = shadows;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Shader errors are a development concern; the check forces a synchronous wait on every new program.
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
  container.appendChild(canvas);

  const size = { width: 1, height: 1 };
  const resize = () => {
    size.width = Math.max(1, container.clientWidth);
    size.height = Math.max(1, container.clientHeight);
    // updateStyle=false: CSS keeps the canvas at 100% so layout never waits on the drawing buffer.
    renderer.setSize(size.width, size.height, false);
    opts.onResize?.(size.width, size.height);
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  const timer = new THREE.Timer();
  let frame: ((dt: number, elapsed: number) => void) | null = null;
  let raf = 0;
  let onScreen = true;
  let lost = false;
  let last = 0;
  let veiled = false; // stopped: the canvas holds a frame that is stale by the time it runs again

  // ---- Adaptive quality
  const deltas: number[] = [];
  let span = 0; // ms covered by deltas
  let settle = 30; // frames ignored after a start or a rung change (compiles, resizes)
  let fastFor = 0;
  let slowRun = 0;
  let holdUntil = 0;

  const setLevel = (level: number, now: number) => {
    const prev = quality;
    quality = ladder[level];
    canvas.dataset.quality = String(level);
    settle = 30;
    fastFor = 0;
    slowRun = 0;
    if (level > prev.level) holdUntil = now + HOLD_MS;
    if (quality.dpr !== prev.dpr) {
      renderer.setPixelRatio(quality.dpr);
      renderer.setSize(size.width, size.height, false);
    }
    if (opts.onQuality) opts.onQuality(quality);
    else if (!quality.shadow && prev.shadow) renderer.shadowMap.enabled = false;
  };

  // Rung changes land in scroll lulls: the resize hitch is then never seen mid-move.
  let lastScroll = 0;
  const onScroll = () => void (lastScroll = performance.now());
  addEventListener("scroll", onScroll, { passive: true });
  let pending = -1;
  let pendingSince = 0;
  const request = (level: number, now: number) => {
    if (pending < 0) pendingSince = now;
    pending = level;
  };
  let lastP95 = 0;
  const flush = (now: number) => {
    if (pending < 0 || held || (now - lastScroll < LULL_MS && (now - pendingSince < DEFER_MAX_MS || lastP95 < STRUGGLE_MS))) return;
    const level = pending;
    pending = -1;
    if (level !== quality.level) setLevel(level, now);
  };

  let held = false;
  let graceUntil = 0;
  const adapt = (ms: number, now: number) => {
    if (pinned || held || now < graceUntil) return;
    if (ms > 100) return; // hitches (compiles, tab switches) are not a steady frame rate
    if (settle > 0) return void settle--;
    deltas.push(ms);
    span += ms;
    if (deltas.length < WINDOW || span < WINDOW_MS) return;
    deltas.sort((a, b) => a - b);
    const at = (q: number) => deltas[Math.floor(deltas.length * q)];
    const p10 = at(0.1);
    const p90 = at(0.9);
    const p95 = at(0.95);
    const windowMs = span;
    lastP95 = p95;
    deltas.length = 0;
    span = 0;
    if (pending >= 0) return; // a change is already waiting for a lull
    if (p95 > Math.max(SLOW_MS, p10 * 1.15)) {
      if (++slowRun >= 2 && quality.level < ladder.length - 1) request(quality.level + 1, now);
      return;
    }
    slowRun = 0;
    fastFor = p90 < FAST_MS ? fastFor + windowMs : 0;
    // Without onQuality the engine cannot turn shadows back on, so the ladder never climbs past that rung.
    const next = ladder[quality.level - 1];
    if (next && fastFor >= FAST_FOR_MS && now >= holdUntil && (opts.onQuality || next.shadow === quality.shadow)) request(next.level, now);
  };

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    if (last) adapt(now - last, now);
    flush(now);
    last = now;
    timer.update(now);
    frame?.(Math.min(timer.getDelta(), 0.05), timer.getElapsed());
    if (veiled) {
      veiled = false;
      canvas.style.visibility = "";
    }
  };

  const running = () => frame !== null && onScreen && !document.hidden && !lost;
  const sync = () => {
    if (running() && !raf) {
      last = 0;
      deltas.length = 0;
      span = 0;
      graceUntil = performance.now() + 2500;
      settle = 30;
      timer.reset();
      raf = requestAnimationFrame(tick);
    } else if (!running() && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
      // Hidden until the first frame after a restart: coming back on screen, the old frame would show for a frame
      // (observers report after the paint that reveals it).
      veiled = true;
      canvas.style.visibility = "hidden";
    }
  };

  // -1px: a stage that only touches the viewport edge (e.g. Process at the #compare anchor) counts as intersecting.
  const io = new IntersectionObserver(
    ([entry]) => {
      onScreen = entry.isIntersecting;
      sync();
    },
    { rootMargin: "-1px" },
  );
  io.observe(container);
  document.addEventListener("visibilitychange", sync);

  const onLost = (e: Event) => {
    e.preventDefault(); // allows the browser to restore the context
    lost = true;
    sync();
    opts.onContextLost?.();
  };
  const onRestored = () => {
    lost = false;
    opts.onContextRestored?.();
    sync();
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  const envs: THREE.Texture[] = [];
  let disposed = false;

  const gl = renderer.getContext() as WebGL2RenderingContext;
  const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
  const drained = async () => {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    while (fence && !disposed && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) await nextFrame();
    if (fence) gl.deleteSync(fence);
  };
  type Program = { isReady: () => boolean; getUniforms: () => unknown };
  const parallel = renderer.extensions.has("KHR_parallel_shader_compile");
  const linked = new WeakSet<Program>();
  const link = async (root: THREE.Object3D, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null = null, into?: THREE.Scene) => {
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(target);
    renderer.compile(root, camera, into);
    renderer.setRenderTarget(prev);
    mark("link");
    await drained();
    // isReady and the first-use queries are synchronous round trips: cheap now that the queue is empty.
    const fresh = (renderer.info.programs as unknown as Program[]).filter((prog) => !linked.has(prog));
    while (parallel && !disposed && !fresh.every((prog) => prog.isReady())) await nextFrame();
    if (disposed) return;
    for (const prog of fresh) {
      linked.add(prog);
      prog.getUniforms();
    }
  };
  // shortcut: reaches into PMREMGenerator internals (three r186: _setSize, _allocateTargets, _blurMaterial,
  // _ggxMaterial) to link its shaders ahead of fromScene(); re-check on a three upgrade (fails safe: links less).
  type PmremInside = { _setSize?: (n: number) => void; _allocateTargets?: () => THREE.WebGLRenderTarget; _blurMaterial?: THREE.Material | null; _ggxMaterial?: THREE.Material | null };
  const environmentAsync = async () => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const inside = pmrem as unknown as PmremInside;
    const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    const cube = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
    const empty = new THREE.BufferGeometry();
    // Disposed only after fromScene: a material's dispose releases its program (and the link with it).
    const background = new THREE.MeshBasicMaterial({ side: THREE.BackSide, depthWrite: false, depthTest: false });
    try {
      await link(room, cube, rt);
      if (inside._setSize && inside._allocateTargets) {
        inside._setSize(256);
        inside._allocateTargets().dispose(); // fromScene makes its own; the ping-pong target and materials stay
      }
      const flat = new THREE.OrthographicCamera();
      await link(new THREE.Mesh(empty, background), cube, rt);
      for (const m of [inside._blurMaterial, inside._ggxMaterial]) if (m) await link(new THREE.Mesh(empty, m), flat, rt);
      await drained();
      if (disposed) throw new DOMException("Disposed", "AbortError");
      const tex = pmrem.fromScene(room, 0.04).texture;
      envs.push(tex);
      return tex;
    } finally {
      rt.dispose();
      pmrem.dispose();
      room.dispose();
      background.dispose();
      empty.dispose();
    }
  };

  return {
    renderer,
    canvas,
    size,
    get quality() {
      return quality;
    },
    start(f) {
      frame = f;
      sync();
    },
    stop() {
      frame = null;
      sync();
    },
    environment() {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      const tex = pmrem.fromScene(room, 0.04).texture;
      pmrem.dispose();
      room.dispose();
      envs.push(tex);
      return tex;
    },
    environmentAsync,
    drained,
    link,
    hold(on) {
      held = on;
      deltas.length = 0;
      span = 0;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mark("dispose");
      frame = null;
      cancelAnimationFrame(raf);
      raf = 0;
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
      removeEventListener("scroll", onScroll);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      timer.dispose();
      for (const t of envs) t.dispose();
      renderer.dispose();
      renderer.forceContextLoss(); // frees the context now instead of at GC (browsers cap live contexts)
      canvas.remove();
    },
  };
}
