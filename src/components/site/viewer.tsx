"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { createStage } from "@/three/stage";
import { buildWorldAsync, DEFAULT_VIEWS, ROOMS, SPAWN, SUN_DIRECTION, type World } from "@/three/world";
import { damp } from "@/lib/ease";
import { useLanding } from "./context";

export type ViewMode = "overview" | "dollhouse" | "fpp";

interface PropertyViewerProps {
  reducedMotion: boolean;
  onReady: () => void;
  onGuide?: () => void;
  /** ROOMS id to start at (Explore's "Walk this room freely"). */
  room?: string;
}

const EYE_HEIGHT = 1.62;
const PLAYER_RADIUS = 0.3;
const WALK = 1.7;
const SPRINT = 3.2;
const PITCH_MAX = 1.45;
const MOUSE_LOOK = 0.0022;
const TOUCH_LOOK = 0.0045;
// Chrome's pointer-lock movementX occasionally reports a jump of hundreds of px in one event.
const LOOK_SPIKE = 250;
const JOY_R = 48;
const JOY_DEAD = 0.12;
const GLIDE_S = 1.2;
/** Keyboard turn (Q / E), rad/s: the look target moves at this rate and the view damps after it like a mouse look. */
const KEY_TURN = 1.9;
const MOVE_KEYS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ShiftLeft", "ShiftRight"];

// Keyboard focus ring and the coarse-pointer 44 px target, shared by every control in the top bar.
const RING = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vellum";
const BTN = `px-3 py-1.5 pointer-coarse:min-h-11 pointer-coarse:px-3.5 rounded-full text-[10px] sm:text-[11px] font-semibold tracking-[0.14em] uppercase font-display bg-ink/70 backdrop-blur-sm text-vellum/75 hover:text-vellum transition-colors ${RING}`;

interface Engine {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  orbit: OrbitControls;
  /** Walk state; yaw/pitch are the damped camera angles, `look` the input target. */
  player: { x: number; z: number; yaw: number; pitch: number };
  look: { yaw: number; pitch: number; touch: boolean };
  vel: THREE.Vector2;
  eyeY: number;
  /** Colliders that can touch a walker (y overlaps the body); the walk tests only these. */
  blocks: THREE.Box3[];
  keys: Set<string>;
  mode: ViewMode;
  tween: { from: THREE.Vector3; to: THREE.Vector3; fromT: THREE.Vector3; toT: THREE.Vector3; t: number } | null;
  /** Camera pose the walk view blends in from (t < 1 while gliding). */
  glide: { pos: THREE.Vector3; q: THREE.Quaternion; t: number };
  joy: { id: number | null; ox: number; oy: number; dx: number; dy: number };
  lookTouch: { id: number | null; x: number; y: number };
  /** Drops held keys and touches (blur, tab hidden, mode change) so nothing walks on by itself. */
  release: () => void;
  step?: (dt: number) => void;
}

/** Pushes a circle of PLAYER_RADIUS at p out of every box in xz and removes the into-wall part of vel (slides). */
function resolve(boxes: THREE.Box3[], p: { x: number; z: number }, vel: THREE.Vector2) {
  const R = PLAYER_RADIUS;
  for (let it = 0; it < 3; it++) {
    let hit = false;
    for (const b of boxes) {
      const cx = Math.max(b.min.x, Math.min(p.x, b.max.x));
      const cz = Math.max(b.min.z, Math.min(p.z, b.max.z));
      let nx = p.x - cx;
      let nz = p.z - cz;
      const d2 = nx * nx + nz * nz;
      if (d2 >= R * R) continue;
      let pen: number;
      if (d2 > 1e-10) {
        const d = Math.sqrt(d2);
        nx /= d;
        nz /= d;
        pen = R - d;
      } else {
        // Centre inside the box: leave along the shallowest side.
        const l = p.x - b.min.x, r = b.max.x - p.x, f = p.z - b.min.z, k = b.max.z - p.z;
        const m = Math.min(l, r, f, k);
        nx = m === l ? -1 : m === r ? 1 : 0;
        nz = nx ? 0 : m === f ? -1 : 1;
        pen = m + R;
      }
      p.x += nx * pen;
      p.z += nz * pen;
      const vn = vel.x * nx + vel.y * nz;
      if (vn < 0) {
        vel.x -= vn * nx;
        vel.y -= vn * nz;
      }
      hit = true;
    }
    if (!hit) return;
  }
}

function overlaps(boxes: THREE.Box3[], x: number, z: number) {
  const R2 = PLAYER_RADIUS * PLAYER_RADIUS;
  for (const b of boxes) {
    const dx = x - Math.max(b.min.x, Math.min(x, b.max.x));
    const dz = z - Math.max(b.min.z, Math.min(z, b.max.z));
    if (dx * dx + dz * dz < R2) return true;
  }
  return false;
}

/** Shadows are static (rendered once): any change to what casts them must ask for a redraw. */
function showRoof(engine: Engine, world: World, on: boolean) {
  if (world.roofGroup.visible === on) return;
  world.roofGroup.visible = on;
  engine.renderer.shadowMap.needsUpdate = true;
}

const orbitTween = (engine: Engine, pos: THREE.Vector3, target: THREE.Vector3) => {
  engine.tween = { from: engine.camera.position.clone(), to: pos.clone(), fromT: engine.orbit.target.clone(), toT: target.clone(), t: 0 };
};

export default function PropertyViewer({ reducedMotion, onReady, onGuide, room }: PropertyViewerProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const joyRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<Engine | null>(null);
  const worldRef = useRef<World | null>(null);
  const [mode, setMode] = useState<ViewMode>("overview");
  const [roofOn, setRoofOn] = useState(true);
  const [selectedRoom, setSelectedRoom] = useState<string>("");
  const [locked, setLocked] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  // The landing's probe already knows (no throwaway context per open); createStage can still fail.
  const { hasWebGL } = useLanding();
  const [failed, setFailed] = useState(false);
  const [lost, setLost] = useState(false);
  const webglOk = hasWebGL !== false && !failed;
  // Touch copy only where touch is the main pointer: a touchscreen laptop still has a mouse to look with.
  const [isTouch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);

  const rooms = ROOMS;

  // The loader waits on onReady; release it when WebGL is unavailable so the
  // fallback message shows instead of a stuck loading screen.
  const readySent = useRef(false);
  useEffect(() => {
    if (!webglOk && !readySent.current) {
      readySent.current = true;
      onReady();
    }
  }, [webglOk, onReady]);

  // Engine bootstrap (once)
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount || !webglOk) return;

    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const ac = new AbortController();
    /** Everything once the world is built; returns the teardown (undefined: no stage). */
    const begin = (world: World): (() => void) | undefined => {
      const scene = new THREE.Scene();
      scene.fog = new THREE.Fog(0xd8c3a4, 110, 380);
      // Far 2000: the sky box (unit box scaled 2000) reaches ~1732 m at its corners.
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.1, 2000);
      camera.position.copy(DEFAULT_VIEWS.overview.pos);
      const sun = new THREE.DirectionalLight(0xffc07c, 3.1);
      // Portrait: a 62° vertical lens is ~36° across on a phone (a tunnel); 75° reads the room.
      let baseFov = 62;
      let fovKick = 0;

      // The landing's shared stage: DPR caps (1.5 desktop, 1.25 touch), the adaptive quality ladder (60 fps
      // budget), pausing off screen and context loss/restore.
      const stage = createStage({
        container: mount,
        lite: coarse,
        shadows: true,
        // Static map (rendered on change only), so 2048 costs nothing per frame; 1024 on touch for memory.
        shadowSize: coarse ? 1024 : 2048,
        antialias: true,
        exposure: 0.75,
        onResize(w, h) {
          camera.aspect = w / h;
          baseFov = w < h ? 75 : 62;
          camera.fov = baseFov + fovKick;
          camera.updateProjectionMatrix();
        },
        onContextLost: () => setLost(true),
        onContextRestored() {
          scene.environment = stage!.environment(); // the prefiltered env map lived in the lost context
          stage!.renderer.shadowMap.needsUpdate = true;
          setLost(false);
        },
        onQuality(q) {
          sun.castShadow = q.shadow > 0;
          if (q.shadow && sun.shadow.mapSize.x !== q.shadow) {
            sun.shadow.mapSize.set(q.shadow, q.shadow);
            sun.shadow.map?.dispose();
            sun.shadow.map = null;
          }
          stage!.renderer.shadowMap.needsUpdate = true;
        },
      });
      if (!stage) {
        setFailed(true);
        return undefined;
      }
      const renderer = stage.renderer;
      renderer.domElement.tabIndex = 0;

      // Image-based lighting for believable PBR response. Hemi and IBL sit higher than the tour's because the
      // practical lamps are stripped below.
      scene.environment = stage.environment();
      scene.environmentIntensity = 0.6;

      const hemi = new THREE.HemisphereLight(0xf3d6b4, 0x3d3a2c, 0.85);
      scene.add(hemi);
      sun.position.copy(SUN_DIRECTION).multiplyScalar(80);
      sun.castShadow = true;
      sun.shadow.mapSize.set(coarse ? 1024 : 2048, coarse ? 1024 : 2048);
      sun.shadow.camera.left = -34;
      sun.shadow.camera.right = 34;
      sun.shadow.camera.top = 36;
      sun.shadow.camera.bottom = -36;
      sun.shadow.camera.far = 220;
      sun.shadow.bias = -0.00035;
      sun.shadow.normalBias = 0.025;
      sun.shadow.radius = 2.5;
      scene.add(sun);
      scene.add(sun.target);

      worldRef.current = world;
      scene.add(world.root);
      world.roofGroup.visible = true;

      // Seven point lights in every standard shader cost more per pixel than the rest of the lighting; the tour
      // strips them too.
      const lamps: THREE.Object3D[] = [];
      world.root.traverse((o) => void ((o as THREE.PointLight).isPointLight && lamps.push(o)));
      lamps.forEach((l) => l.removeFromParent());
      // The shadow map is drawn once, so whatever world.update moves (traffic) must not cast into it.
      const rest = world.root.children.map((o) => o.position.clone());
      world.update(0.5);
      world.root.children.forEach((o, i) => {
        if (!o.position.equals(rest[i])) o.traverse((m) => void (m.castShadow = false));
      });
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = true;

      const orbit = new OrbitControls(camera, renderer.domElement);
      orbit.target.copy(DEFAULT_VIEWS.overview.target);
      orbit.enableDamping = true;
      orbit.maxPolarAngle = Math.PI / 2 - 0.03;
      orbit.minDistance = 3;
      orbit.maxDistance = 90;
      orbit.update();

      const el = renderer.domElement;
      const engine: Engine = {
        renderer, scene, camera, orbit,
        player: { x: SPAWN[0], z: SPAWN[1], yaw: Math.PI, pitch: 0 },
        look: { yaw: Math.PI, pitch: 0, touch: false },
        vel: new THREE.Vector2(),
        eyeY: world.floorAt(SPAWN[0], SPAWN[1]) + EYE_HEIGHT,
        // Boxes below 0.3 m (rugs, plinths, floor plates) are stepped over; above 1.9 m they pass overhead.
        blocks: world.colliders.filter((c) => c.max.y > 0.3 && c.min.y < 1.9),
        keys: new Set(),
        mode: "overview",
        tween: null,
        glide: { pos: new THREE.Vector3(), q: new THREE.Quaternion(), t: 1 },
        joy: { id: null, ox: 0, oy: 0, dx: 0, dy: 0 },
        lookTouch: { id: null, x: 0, y: 0 },
        release() {
          engine.keys.clear();
          engine.joy.id = engine.lookTouch.id = null;
          engine.joy.dx = engine.joy.dy = 0;
          if (joyRef.current) joyRef.current.style.display = "none";
        },
      };
      engineRef.current = engine;

      // Input
      const onKeyDown = (e: KeyboardEvent) => {
        if (engine.mode !== "fpp") return;
        // Never steal keys from form fields, even while the viewer is mounted.
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
        ) {
          return;
        }
        if (MOVE_KEYS.includes(e.code)) {
          e.preventDefault(); // no page scroll while the viewer drives movement
          engine.keys.add(e.code);
        }
      };
      const onKeyUp = (e: KeyboardEvent) => engine.keys.delete(e.code);
      const onHidden = () => document.hidden && engine.release();
      window.addEventListener("keydown", onKeyDown, { passive: false });
      window.addEventListener("keyup", onKeyUp);
      window.addEventListener("blur", engine.release);
      document.addEventListener("visibilitychange", onHidden);

      const turn = (dx: number, dy: number, rate: number, touch: boolean) => {
        engine.look.yaw -= dx * rate;
        engine.look.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, engine.look.pitch - dy * rate));
        engine.look.touch = touch;
      };
      const onLockMove = (e: MouseEvent) => {
        if (document.pointerLockElement !== el || engine.mode !== "fpp") return;
        if (Math.abs(e.movementX) > LOOK_SPIKE || Math.abs(e.movementY) > LOOK_SPIKE) return;
        turn(e.movementX, e.movementY, MOUSE_LOOK, false);
      };
      const onLockChange = () => setLocked(document.pointerLockElement === el);
      document.addEventListener("mousemove", onLockMove);
      document.addEventListener("pointerlockchange", onLockChange);

      // Raw mouse deltas (no OS acceleration) where supported; plain lock otherwise. Both reject when the
      // user just left the lock, which is fine: the next click asks again.
      const lock = () => {
        el.requestPointerLock({ unadjustedMovement: true })
          ?.catch(() => el.requestPointerLock()?.catch(() => undefined));
      };

      // Pointer events: a mouse locks for look (touch laptops included), touch splits left joystick / right look.
      let rect = el.getBoundingClientRect();
      const onDown = (e: PointerEvent) => {
        if (engine.mode !== "fpp") return;
        if (e.pointerType === "mouse") {
          if (document.pointerLockElement !== el) lock();
          return;
        }
        // Touch pointers are captured to the canvas implicitly, so moves keep coming after the finger leaves it.
        rect = el.getBoundingClientRect();
        if (e.clientX - rect.left < rect.width / 2 && engine.joy.id === null) {
          Object.assign(engine.joy, { id: e.pointerId, ox: e.clientX, oy: e.clientY, dx: 0, dy: 0 });
          const ring = joyRef.current;
          if (ring) {
            ring.style.display = "block";
            ring.style.transform = `translate(${e.clientX - rect.left - JOY_R - 12}px, ${e.clientY - rect.top - JOY_R - 12}px)`;
          }
          if (knobRef.current) knobRef.current.style.transform = "";
        } else if (engine.lookTouch.id === null) {
          Object.assign(engine.lookTouch, { id: e.pointerId, x: e.clientX, y: e.clientY });
        }
      };
      const onMove = (e: PointerEvent) => {
        if (engine.mode !== "fpp") return;
        const j = engine.joy;
        if (e.pointerId === j.id) {
          let rx = (e.clientX - j.ox) / JOY_R;
          let ry = (e.clientY - j.oy) / JOY_R;
          const mag = Math.hypot(rx, ry);
          if (mag > 1) {
            rx /= mag;
            ry /= mag;
          }
          // Radial deadzone, then a soft curve so small pushes creep and a full push walks.
          const m = mag < JOY_DEAD ? 0 : Math.pow((Math.min(mag, 1) - JOY_DEAD) / (1 - JOY_DEAD), 1.6);
          const n = Math.min(mag, 1) || 1;
          j.dx = (rx / n) * m;
          j.dy = (ry / n) * m;
          if (knobRef.current) knobRef.current.style.transform = `translate(${rx * JOY_R}px, ${ry * JOY_R}px)`;
        } else if (e.pointerId === engine.lookTouch.id) {
          turn(e.clientX - engine.lookTouch.x, e.clientY - engine.lookTouch.y, TOUCH_LOOK, true);
          engine.lookTouch.x = e.clientX;
          engine.lookTouch.y = e.clientY;
        }
      };
      const onUp = (e: PointerEvent) => {
        if (e.pointerId === engine.joy.id) {
          engine.joy.id = null;
          engine.joy.dx = engine.joy.dy = 0;
          if (joyRef.current) joyRef.current.style.display = "none";
        }
        if (e.pointerId === engine.lookTouch.id) engine.lookTouch.id = null;
      };
      el.addEventListener("pointerdown", onDown);
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerup", onUp);
      el.addEventListener("pointercancel", onUp);

      // Loop (the stage owns sizing and the rAF)
      const near: THREE.Box3[] = [];
      const euler = new THREE.Euler(0, 0, 0, "YXZ");
      const walkQ = new THREE.Quaternion();
      let bob = 0;
      let bobAmp = 0;

      const walk = (dt: number) => {
        const p = engine.player;
        const look = engine.look;
        const turnKeys = +engine.keys.has("KeyQ") - +engine.keys.has("KeyE");
        if (turnKeys) {
          look.yaw += turnKeys * KEY_TURN * dt;
          look.touch = false;
        }
        const lr = damp(look.touch ? 14 : 30, dt);
        p.yaw += (look.yaw - p.yaw) * lr;
        p.pitch += (look.pitch - p.pitch) * lr;
        const fx = -Math.sin(p.yaw);
        const fz = -Math.cos(p.yaw);

        const k = engine.keys;
        let mz = 0, mx = 0;
        if (k.has("ArrowUp") || k.has("KeyW")) mz += 1;
        if (k.has("ArrowDown") || k.has("KeyS")) mz -= 1;
        if (k.has("ArrowLeft") || k.has("KeyA")) mx -= 1;
        if (k.has("ArrowRight") || k.has("KeyD")) mx += 1;
        mz -= engine.joy.dy;
        mx += engine.joy.dx;
        const len = Math.hypot(mx, mz);
        if (len > 1) {
          mx /= len;
          mz /= len;
        }
        const sprint = k.has("ShiftLeft") || k.has("ShiftRight");
        const speed = sprint ? SPRINT : WALK;
        // Exponential approach: ~0.25 s to full speed, ~0.2 s to a stop, at any frame rate.
        const v = engine.vel;
        const a = damp(len > 0.01 ? 10 : 14, dt);
        v.x += ((fx * mz - fz * mx) * speed - v.x) * a;
        v.y += ((fz * mz + fx * mx) * speed - v.y) * a;

        // Sub-steps keep each move under half the radius, so a sprint never tunnels into a thin wall.
        const travel = v.length() * dt;
        const steps = Math.max(1, Math.ceil(travel / (PLAYER_RADIUS / 2)));
        near.length = 0;
        const reach = travel + PLAYER_RADIUS + 0.5;
        for (const b of engine.blocks) {
          if (p.x > b.min.x - reach && p.x < b.max.x + reach && p.z > b.min.z - reach && p.z < b.max.z + reach) near.push(b);
        }
        for (let i = 0; i < steps; i++) {
          p.x += (v.x * dt) / steps;
          p.z += (v.y * dt) / steps;
          resolve(near, p, v);
        }

        // Damped eye: the floor steps 0.26 m at the porch and house edges.
        engine.eyeY += (world.floorAt(p.x, p.z) + EYE_HEIGHT - engine.eyeY) * damp(12, dt);
        const speedNow = v.length();
        let bobY = 0, bobX = 0;
        if (!reducedMotion) {
          // One step every 0.75 m: a dip per step, a sway per stride, fading out as the walk stops.
          bob += speedNow * dt * ((2 * Math.PI) / 1.5);
          bobAmp += (Math.min(speedNow / WALK, 1.5) - bobAmp) * damp(8, dt);
          bobY = Math.sin(2 * bob) * 0.018 * bobAmp;
          bobX = Math.sin(bob) * 0.008 * bobAmp;
        }
        const kick = !reducedMotion && sprint && speedNow > WALK ? 4 : 0;
        fovKick += (kick - fovKick) * damp(6, dt);
        if (Math.abs(camera.fov - (baseFov + fovKick)) > 1e-3) {
          camera.fov = baseFov + fovKick;
          camera.updateProjectionMatrix();
        }

        camera.position.set(p.x - fz * bobX, engine.eyeY + bobY, p.z + fx * bobX);
        euler.set(p.pitch, p.yaw, 0);
        walkQ.setFromEuler(euler);
        const g = engine.glide;
        if (g.t < 1) {
          g.t = Math.min(1, g.t + dt / GLIDE_S);
          const e = g.t < 0.5 ? 4 * g.t ** 3 : 1 - (-2 * g.t + 2) ** 3 / 2;
          camera.position.lerpVectors(g.pos, camera.position, e);
          camera.quaternion.slerpQuaternions(g.q, walkQ, e);
        } else {
          camera.quaternion.copy(walkQ);
        }
      };

      const step = (dt: number) => {
        world.update(dt);
        if (engine.mode === "fpp") return walk(dt);
        if (fovKick) {
          fovKick = 0;
          camera.fov = baseFov;
          camera.updateProjectionMatrix();
        }
        if (engine.tween) {
          const tw = engine.tween;
          tw.t = reducedMotion ? 1 : Math.min(1, tw.t + dt / 0.9);
          const k = 1 - Math.pow(1 - tw.t, 3);
          camera.position.lerpVectors(tw.from, tw.to, k);
          orbit.target.lerpVectors(tw.fromT, tw.toT, k);
          if (tw.t >= 1) engine.tween = null;
        }
        // dampingFactor is applied per update: derive it from dt so inertia feels the same at 60 and 144 Hz.
        orbit.dampingFactor = damp(5, dt);
        orbit.update();
      };

      if (process.env.NODE_ENV !== "production") {
        engine.step = step;
        (window as unknown as { __wsEngine?: Engine }).__wsEngine = engine;
      }
      // Programs link without blocking the main thread (KHR_parallel_shader_compile); the loader holds until then.
      renderer
        .compileAsync(scene, camera)
        .catch(() => undefined)
        .then(() => {
          if (ac.signal.aborted) return;
          stage.start((dt) => {
            step(dt);
            renderer.render(scene, camera);
          });
          onReady();
        });

      return () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", engine.release);
        document.removeEventListener("visibilitychange", onHidden);
        document.removeEventListener("mousemove", onLockMove);
        document.removeEventListener("pointerlockchange", onLockChange);
        el.removeEventListener("pointerdown", onDown);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
        if (document.pointerLockElement === el) document.exitPointerLock();
        orbit.dispose();
        world.dispose();
        stage.dispose(); // frees the context now: one live context at a time, Explore rebuilds as soon as this closes
        engineRef.current = null;
        worldRef.current = null;
      };
    };

    // Touch: the lite world (no lawn blades, clouds or traffic; lighter textures), as Explore uses. Built in idle
    // slices so the loader keeps animating; the tour has released its own world by now (one world at a time).
    let end: (() => void) | undefined;
    buildWorldAsync({ lite: coarse, signal: ac.signal }).then(
      (world) => {
        if (ac.signal.aborted) return world.dispose();
        end = begin(world);
        if (!end) world.dispose();
      },
      (e) => {
        if (ac.signal.aborted) return;
        console.error("[viewer]", e);
        setFailed(true);
      },
    );
    return () => {
      ac.abort();
      end?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Walk placement: glide when the straight path is open, else cut and let the look settle in.
  const placeWalker = useCallback((x: number, z: number, yaw: number, pitch: number) => {
    const engine = engineRef.current;
    const world = worldRef.current;
    if (!engine || !world) return;
    const p = engine.player;
    const dist = Math.hypot(x - p.x, z - p.z);
    let open = !reducedMotion;
    for (let s = 0.25; open && s < dist; s += 0.25) open = !overlaps(engine.blocks, p.x + ((x - p.x) * s) / dist, p.z + ((z - p.z) * s) / dist);
    if (open) {
      engine.glide.pos.copy(engine.camera.position);
      engine.glide.q.copy(engine.camera.quaternion);
      engine.glide.t = 0;
      p.yaw = yaw;
      p.pitch = pitch;
    } else {
      // A cut: start the look a little off so the landing reads as a settle, not a jump.
      p.yaw = yaw + (reducedMotion ? 0 : 0.17);
      p.pitch = pitch;
    }
    p.x = x;
    p.z = z;
    engine.look.yaw = yaw;
    engine.look.pitch = pitch;
    engine.vel.set(0, 0);
    engine.eyeY = world.floorAt(x, z) + EYE_HEIGHT;
  }, [reducedMotion]);

  // Mode switching
  const applyMode = useCallback((next: ViewMode) => {
    const engine = engineRef.current;
    const world = worldRef.current;
    if (!engine || !world) return;
    const wasWalking = engine.mode === "fpp";
    engine.mode = next;
    engine.release();
    setMode(next);
    setSelectedRoom("");
    const el = engine.renderer.domElement;

    if (next === "fpp") {
      engine.orbit.enabled = false;
      engine.tween = null;
      if (!wasWalking) {
        Object.assign(engine.player, { x: SPAWN[0], z: SPAWN[1], yaw: Math.PI, pitch: 0 });
        Object.assign(engine.look, { yaw: Math.PI, pitch: 0 });
        engine.vel.set(0, 0);
        engine.eyeY = world.floorAt(SPAWN[0], SPAWN[1]) + EYE_HEIGHT;
        engine.glide.pos.copy(engine.camera.position);
        engine.glide.q.copy(engine.camera.quaternion);
        engine.glide.t = reducedMotion ? 1 : 0;
      }
      showRoof(engine, world, true);
      setRoofOn(true);
      setShowHelp(true);
    } else {
      if (document.pointerLockElement === el) document.exitPointerLock();
      engine.glide.t = 1;
      engine.orbit.enabled = true;
      if (wasWalking) {
        // Orbit around a point straight ahead, so the camera turns nowhere as the tween starts.
        engine.camera.getWorldDirection(engine.orbit.target).multiplyScalar(6).add(engine.camera.position);
      }
      const view = next === "overview" ? DEFAULT_VIEWS.overview : DEFAULT_VIEWS.dollhouse;
      orbitTween(engine, view.pos, view.target);
      showRoof(engine, world, next === "overview");
      setRoofOn(next === "overview");
      setShowHelp(false);
    }
  }, [reducedMotion]);

  const toggleRoof = useCallback(() => {
    const world = worldRef.current;
    const engine = engineRef.current;
    if (!world || !engine || engine.mode === "fpp") return;
    const next = !world.roofGroup.visible;
    showRoof(engine, world, next);
    setRoofOn(next);
  }, []);

  const resetView = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.mode === "fpp") {
      placeWalker(SPAWN[0], SPAWN[1], Math.PI, 0);
    } else {
      const view = engine.mode === "overview" ? DEFAULT_VIEWS.overview : DEFAULT_VIEWS.dollhouse;
      orbitTween(engine, view.pos, view.target);
    }
  }, [placeWalker]);

  const selectRoom = useCallback((id: string) => {
    const engine = engineRef.current;
    const world = worldRef.current;
    if (!engine || !world || !id) return;
    setSelectedRoom(id);
    const room = world.rooms.find((r) => r.id === id);
    if (!room) return;
    if (engine.mode === "fpp") {
      // The porch: on the deck in front of the door (its anchor is the threshold), as the walk itself starts.
      const [x, z] = id === "porch" ? SPAWN : room.anchor;
      const candidates: Array<[number, number]> = [
        [x, z], [x + 0.6, z], [x - 0.6, z], [x, z + 0.6], [x, z - 0.6],
      ];
      const [sx, sz] = candidates.find(([cx, cz]) => !overlaps(engine.blocks, cx, cz)) ?? [x, z];
      // Face the room's framed subject; when standing on top of it, take the framing's own direction.
      const [px, , pz] = room.view.pos;
      const [tx, ty, tz] = room.view.target;
      let dx = tx - sx, dz = tz - sz;
      if (Math.hypot(dx, dz) < 1.2) {
        dx = tx - px;
        dz = tz - pz;
      }
      const eye = world.floorAt(sx, sz) + EYE_HEIGHT;
      placeWalker(sx, sz, Math.atan2(-dx, -dz), Math.max(-0.35, Math.min(0.2, Math.atan2(ty - eye, Math.hypot(dx, dz)))));
    } else {
      orbitTween(engine, new THREE.Vector3(...room.view.pos), new THREE.Vector3(...room.view.target));
    }
  }, [placeWalker]);

  // Open at the requested room (overview tween into it).
  useEffect(() => {
    if (room) selectRoom(room);
  }, [room, selectRoom]);

  // Auto-hide the instruction overlay
  useEffect(() => {
    if (!showHelp) return;
    const t = setTimeout(() => setShowHelp(false), 8000);
    return () => clearTimeout(t);
  }, [showHelp]);

  if (!webglOk) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center bg-ink text-vellum font-body px-8 text-center">
        <p className="font-display text-lg tracking-[0.18em] text-signal mb-3">CRESTION LABS</p>
        <p className="text-sm text-vellum/70 max-w-md leading-relaxed">
          Your browser does not support WebGL, which is required to walk through this house in 3D.
          Please try a modern desktop browser, or contact our studio for a guided presentation.
        </p>
      </div>
    );
  }

  const walking = mode === "fpp";
  const modeBtn = (m: ViewMode, label: ReactNode) => (
    <button
      type="button"
      aria-pressed={mode === m}
      onClick={() => applyMode(m)}
      className={`px-2.5 sm:px-4 py-1.5 pointer-coarse:min-h-11 pointer-coarse:px-3 rounded-full text-[10px] sm:text-[11px] font-semibold tracking-[0.14em] uppercase transition-colors duration-200 font-display ${RING} ${
        mode === m ? "bg-signal text-ink" : "bg-ink/10 text-vellum/75 hover:bg-vellum/20"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div data-stage className="relative w-full h-full bg-ink">
      <div ref={mountRef} className="absolute inset-0" />

      <div className="absolute top-3 left-3 right-3 flex flex-wrap items-center gap-2 pointer-events-none">
        <div role="group" aria-label="View mode" className="flex gap-1 p-1 rounded-full bg-ink/70 backdrop-blur-sm pointer-events-auto">
          {modeBtn("overview", "Overview")}
          {modeBtn("dollhouse", "Dollhouse")}
          {/* Same names as the onboarding deck and Numbers; the short form keeps the group on a 390 px phone. */}
          {modeBtn("fpp", <><span className="sm:hidden">1st person</span><span className="hidden sm:inline">First person</span></>)}
        </div>
        <div className="ml-auto flex items-center gap-2 pointer-events-auto">
          {!walking && (
            <button
              type="button"
              onClick={toggleRoof}
              className={BTN}
            >
              {roofOn ? "Hide roof" : "Show roof"}
            </button>
          )}
          <select
            aria-label="Jump to room"
            value={selectedRoom}
            onChange={(e) => selectRoom(e.target.value)}
            className={`max-w-[9.5rem] px-2.5 py-1.5 pointer-coarse:min-h-11 rounded-full text-[10px] sm:text-[11px] font-medium font-body bg-ink/70 backdrop-blur-sm text-vellum/85 border border-vellum/15 ${RING}`}
          >
            <option value="">Select room…</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>{r.label}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={resetView}
            className={BTN}
          >
            Reset
          </button>
          <button
            type="button"
            onClick={() => {
              setShowHelp((v) => !v);
              onGuide?.();
            }}
            aria-label="Controls help"
            className={`size-8 pointer-coarse:size-11 rounded-full bg-ink/70 backdrop-blur-sm text-signal text-sm font-display font-semibold hover:text-vellum transition-colors ${RING}`}
          >
            ?
          </button>
        </div>
      </div>

      {walking && showHelp && (
        <div className="absolute bottom-3 pointer-coarse:bottom-20 left-1/2 -translate-x-1/2 flex flex-col items-center gap-1.5 pointer-events-none">
          {!isTouch && !locked && (
            <p className="px-4 py-2 rounded-full bg-ink/85 backdrop-blur-sm text-signal text-[11px] font-body font-semibold tracking-[0.12em] uppercase">
              Click inside the experience to look around
            </p>
          )}
          <p className="flex flex-wrap justify-center gap-x-4 gap-y-1 px-4 py-2 rounded-full bg-ink/85 backdrop-blur-sm text-vellum/85 text-[10px] sm:text-[11px] font-body tracking-[0.06em] text-center">
            {(isTouch
              ? [["MOVE", "left half"], ["LOOK", "drag right half"]]
              : [["MOVE", "WASD / arrow keys"], ["TURN", "Q / E"], ["RUN", "hold Shift"], ["LOOK", "mouse"], ["EXIT MOUSE LOOK", "Esc"]]
            ).map(([k, v]) => (
              <span key={k}>
                <span className="font-display font-semibold text-signal">{k}</span> — {v}
              </span>
            ))}
          </p>
        </div>
      )}

      {lost && (
        <p role="status" className="absolute inset-0 grid place-items-center bg-ink/80 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-vellum/85">
          Reconnecting the 3D view…
        </p>
      )}

      {/* Touch joystick: drawn at the touch point, the knob travels JOY_R, the same radius the input uses. */}
      <div
        ref={joyRef}
        style={{ display: "none", width: 2 * JOY_R + 24, height: 2 * JOY_R + 24 }}
        className="absolute left-0 top-0 rounded-full border-2 border-signal/50 bg-ink/40 pointer-events-none"
      >
        <div ref={knobRef} className="absolute left-1/2 top-1/2 -ml-5 -mt-5 size-10 rounded-full bg-signal/80" />
      </div>
    </div>
  );
}
