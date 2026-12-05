"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { SMAAPass } from "three/examples/jsm/postprocessing/SMAAPass.js";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

type LightingPreset = "daylight" | "evening" | "neutral";
type Quality = "low" | "medium" | "high";

interface Collider {
  min: [number, number];
  max: [number, number];
  height?: number;
  floor?: number;
  min_y?: number;
  max_y?: number;
}

interface RoomArea {
  id: number;
  name?: string;
  center: [number, number];
  area_m2?: number;
  floor?: number;
  elevation_m?: number;
  room_type?: string | null;
}

interface FloorInfo {
  index: number;
  name: string;
  elevation_m: number;
  height_m: number;
  rooms: number;
}

interface CollisionFile {
  walls?: Collider[];
  furniture?: Collider[];
  rooms?: RoomArea[];
  spawn?: { position: [number, number, number]; yaw?: number; floor?: number };
  wall_height?: number;
  floors?: FloorInfo[];
  vertical_circulation?: { mode?: string; stairs_reconstructed?: boolean };
}

/** A client-placed product, rendered at its real catalogue dimensions. */
export interface LivePlacement {
  id: string;
  floor: number;
  roomId: number;
  label: string;
  x: number;
  z: number;
  rotationDeg: number;
  /** [width, height, depth] in metres. */
  size: [number, number, number];
  color?: string | null;
  selected?: boolean;
}

/** Written into the GLB by scripts/lighting/bake_lightmap.py. */
interface LightmapInfo {
  version: number;
  texture: number;
  texCoord?: number;
  intensity: number;
  preset?: string;
}

interface BakedLightmap {
  texture: THREE.Texture;
  intensity: number;
  /** Lightmap pages by index (Creston Blender builds may have several). */
  pages?: Map<number, { texture: THREE.Texture; intensity: number }>;
  /** Render settings of a Creston-built scene (extras.crestionRender). */
  creston?: CrestonRender | null;
}

/**
 * Written by the Creston Blender pipeline (blender/build_scene.py). A scene
 * that carries it was built with authored PBR materials, ACES filmic tone
 * mapping and a calibrated exposure; the desktop app's reference harness
 * renders it the same way (desktop/src/harness/sceneSetup.ts).
 */
interface CrestonRender {
  version: number;
  toneMapping?: "ACESFilmic" | "Neutral" | "AgX";
  exposure?: number;
  environmentIntensity?: number;
}

/** Overall brightness of baked light relative to the real-time presets. */
const BAKED_GAIN = 0.42;

interface Runtime {
  setPlacements: (items: LivePlacement[]) => void;
  setLighting: (preset: LightingPreset) => void;
  setFurnitureVisible: (visible: boolean) => void;
  setCeilingVisible: (visible: boolean) => void;
  setQuality: (quality: Quality) => void;
  setFloor: (floor: number) => void;
  setDollhouse: (on: boolean) => void;
  setExterior: (on: boolean) => void;
  setBaked: (on: boolean) => void;
  teleportToRoom: (roomId: number) => void;
  reset: () => void;
}

interface DeliveredWorldProps {
  glbUrl: string;
  collisionUrl: string | null;
  className?: string;
  onStill?: (blob: Blob) => void;
  /** Client-placed furniture, drawn from the saved configuration. */
  livePlacements?: LivePlacement[];
  /** Drop to the Performance setting when the device can't hold a steady frame rate. */
  autoQuality?: boolean;
}

const EYE_HEIGHT = 1.6;
const PLAYER_RADIUS = 0.24;
const WALK_SPEED = 2.2;
const RUN_SPEED = 4.2;
const PITCH_LIMIT = Math.PI / 2.2;

interface LightingConfig {
  exposure: number;
  sunColor: number;
  sunIntensity: number;
  sunDirection: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fillColor: number;
  fillIntensity: number;
  lampColor: number;
  lampIntensity: number;
  envIntensity: number;
  /** Image-based lighting: a CC0 Poly Haven sky served from /hdri. */
  hdri: string;
  backgroundIntensity: number;
  skyTop: number;
  skyHorizon: number;
  groundColor: number;
}

const LIGHTING_PRESETS: Record<LightingPreset, LightingConfig> = {
  daylight: {
    exposure: 1.0,
    sunColor: 0xfff1dc,
    sunIntensity: 3.2,
    sunDirection: [0.5, 0.78, 0.38],
    hemiSky: 0xeaf1fa,
    // A warm, bright ground colour stands in for light bouncing off the
    // floor onto ceilings, which a real-time renderer doesn't trace.
    hemiGround: 0xe3d9c9,
    hemiIntensity: 0.32,
    fillColor: 0xdfe8f5,
    fillIntensity: 0.3,
    lampColor: 0xffe2bd,
    lampIntensity: 16,
    envIntensity: 0.42,
    hdri: "park",
    backgroundIntensity: 0.9,
    skyTop: 0x9abfe2,
    skyHorizon: 0xf0e6d4,
    groundColor: 0x6d7356,
  },
  evening: {
    exposure: 1.05,
    sunColor: 0xffa260,
    sunIntensity: 1.6,
    sunDirection: [-0.62, 0.3, -0.42],
    hemiSky: 0x56607e,
    hemiGround: 0x6a4e34,
    hemiIntensity: 0.45,
    fillColor: 0x8fa0c4,
    fillIntensity: 0.12,
    lampColor: 0xffc58a,
    lampIntensity: 22,
    envIntensity: 0.55,
    hdri: "sunset",
    backgroundIntensity: 0.8,
    skyTop: 0x222c45,
    skyHorizon: 0xc9895f,
    groundColor: 0x3e3a2c,
  },
  neutral: {
    exposure: 1.0,
    sunColor: 0xffffff,
    sunIntensity: 2.4,
    sunDirection: [0.2, 0.92, 0.36],
    hemiSky: 0xf1f3f5,
    hemiGround: 0xd5cfc4,
    hemiIntensity: 0.42,
    fillColor: 0xffffff,
    fillIntensity: 0.3,
    lampColor: 0xfff6e8,
    lampIntensity: 16,
    envIntensity: 0.5,
    hdri: "sky",
    backgroundIntensity: 1,
    skyTop: 0xc3ced8,
    skyHorizon: 0xefeee8,
    groundColor: 0x8e8c84,
  },
};

/** The dollhouse is shown as an architectural model on a soft studio backdrop. */
const STUDIO = { skyTop: 0xe9e7e2, skyHorizon: 0xc9c5bd, ground: 0xbdb8ae };

const LIGHTING_OPTIONS: { value: LightingPreset; label: string }[] = [
  { value: "daylight", label: "Daylight" },
  { value: "evening", label: "Evening" },
  { value: "neutral", label: "Neutral" },
];

const QUALITY_OPTIONS: { value: Quality; label: string }[] = [
  { value: "low", label: "Performance" },
  { value: "medium", label: "Balanced" },
  { value: "high", label: "High" },
];

// Balanced stays near 1:1 because ambient occlusion and shadows scale with
// pixel count; High is for desktop GPUs.
const qualityPixelRatio = (quality: Quality) =>
  Math.min(window.devicePixelRatio || 1, quality === "low" ? 1 : quality === "medium" ? 1.25 : 2);

const hudIcon =
  "flex h-8 w-8 items-center justify-center rounded-full border border-white/12 bg-[#111713]/80 text-[#f0f1e6]/70 backdrop-blur transition-colors hover:border-white/30 hover:text-[#f0f1e6]";
const hudPill =
  "rounded-full border border-white/12 bg-[#111713]/80 px-3.5 py-2 font-body text-[10.5px] text-[#f0f1e6]/60 transition-colors hover:border-white/25 hover:text-[#f0f1e6]";

function rootsMatching(model: THREE.Object3D, test: (name: string) => boolean): THREE.Object3D[] {
  const matches: THREE.Object3D[] = [];
  model.traverse((object) => {
    if (!test(object.name)) return;
    for (let parent = object.parent; parent; parent = parent.parent) {
      if (test(parent.name)) return;
    }
    matches.push(object);
  });
  return matches;
}

function contactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, size * 0.03, size / 2, size / 2, size * 0.5);
    // alphaMap samples the green channel, so the gradient must be grayscale.
    gradient.addColorStop(0, "#ffffff");
    gradient.addColorStop(0.52, "#7a7a7a");
    gradient.addColorStop(1, "#000000");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(canvas);
}

const TEXTURE_SLOTS = ["map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap", "aoMap"] as const;

function toPhysical(source: THREE.MeshStandardMaterial): THREE.MeshPhysicalMaterial {
  const physical = new THREE.MeshPhysicalMaterial();
  // Copy the standard fields only; MeshPhysicalMaterial.copy expects a physical source.
  THREE.MeshStandardMaterial.prototype.copy.call(physical, source);
  physical.defines = { STANDARD: "", PHYSICAL: "" };
  return physical;
}

const CRESTON_TONE_MAPPING: Record<string, THREE.ToneMapping> = {
  ACESFilmic: THREE.ACESFilmicToneMapping,
  Neutral: THREE.NeutralToneMapping,
  AgX: THREE.AgXToneMapping,
};

/** Creston-built materials are authored in Blender: only sharpen their textures. */
function keepAuthored(material: THREE.Material, anisotropy: number): THREE.Material {
  const record = material as unknown as Record<string, unknown>;
  for (const key of TEXTURE_SLOTS) {
    const texture = record[key];
    if (texture instanceof THREE.Texture) {
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
  }
  return material;
}

/**
 * Give the engine's materials the finish their names describe. Colours and
 * textures are left as exported (they carry the client's chosen finishes);
 * only how light reflects off each surface changes.
 */
function refineMaterial(material: THREE.Material, anisotropy: number): THREE.Material {
  const standard = material as THREE.MeshStandardMaterial;
  if (!standard.isMeshStandardMaterial) return material;
  const name = (material.name || "").toLowerCase();
  const record = standard as unknown as Record<string, unknown>;
  for (const key of TEXTURE_SLOTS) {
    const texture = record[key];
    if (texture instanceof THREE.Texture) {
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
  }
  // Normals are rebuilt per mesh, so smooth shading is safe.
  standard.flatShading = false;
  standard.envMapIntensity = 0.8;

  if (name.includes("glass")) {
    const glass = toPhysical(standard);
    glass.transparent = true;
    glass.opacity = 0.14;
    glass.roughness = 0.03;
    glass.metalness = 0;
    glass.ior = 1.5;
    glass.specularIntensity = 1;
    glass.envMapIntensity = 1.6;
    glass.side = THREE.DoubleSide;
    glass.depthWrite = false;
    return glass;
  }
  if (/(fabric|cushion|bedding|rug|curtain)/.test(name)) {
    const cloth = toPhysical(standard);
    cloth.roughness = 0.9;
    cloth.sheen = 0.8;
    cloth.sheenRoughness = 0.7;
    cloth.sheenColor = standard.color.clone().lerp(new THREE.Color(0xffffff), 0.35);
    cloth.envMapIntensity = 0.45;
    return cloth;
  }
  if (/(^|_)wood/.test(name) && !name.includes("floor")) {
    const wood = toPhysical(standard);
    wood.roughness = 0.55;
    wood.clearcoat = 0.3;
    wood.clearcoatRoughness = 0.35;
    wood.envMapIntensity = 0.7;
    return wood;
  }
  if (name.includes("wall")) {
    standard.normalScale.setScalar(0.28);
    standard.roughness = 0.93;
    standard.envMapIntensity = 0.55;
  } else if (name.includes("ceiling")) {
    standard.normalScale.setScalar(0.12);
    standard.roughness = 0.95;
    standard.envMapIntensity = 0.6;
  } else if (name.includes("floor_wood")) {
    standard.normalScale.setScalar(0.6);
    standard.roughness = 0.34;
    standard.envMapIntensity = 1;
  } else if (name.includes("floor_tile") || name.includes("stone")) {
    standard.roughness = 0.24;
    standard.envMapIntensity = 1.05;
  } else if (name.includes("metal")) {
    standard.envMapIntensity = 1.25;
  } else if (name.includes("ceramic")) {
    const ceramic = toPhysical(standard);
    ceramic.roughness = 0.12;
    ceramic.clearcoat = 0.6;
    ceramic.envMapIntensity = 1;
    return ceramic;
  } else if (name.includes("screen")) {
    standard.roughness = 0.06;
    standard.envMapIntensity = 1.4;
  } else if (name.endsWith("_light")) {
    // Lamp shades read as lit.
    standard.emissive = standard.color.clone();
    standard.emissiveIntensity = 0.85;
  } else if (name.includes("plant")) {
    standard.roughness = 0.62;
  }
  standard.needsUpdate = true;
  return standard;
}

const skyVertexShader = `
  varying vec3 vWorldPosition;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const skyFragmentShader = `
  uniform vec3 topColor;
  uniform vec3 bottomColor;
  uniform float offset;
  uniform float exponent;
  varying vec3 vWorldPosition;
  void main() {
    float h = normalize(vWorldPosition + vec3(0.0, offset, 0.0)).y;
    vec3 color = mix(bottomColor, topColor, pow(max(h, 0.0), exponent));
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// Matching grade + ±0.5 LSB dither from the hero showcase (applied after OutputPass sRGB).
const PORTAL_FINISH_GRADE = {
  name: "PortalFinishGrade",
  uniforms: { tDiffuse: { value: null } },
  vertexShader:
    "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() {
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      c = clamp((c - 0.5) * 1.07 + 0.5, 0.0, 1.0);
      c = clamp(mix(vec3(dot(c, vec3(0.213, 0.715, 0.072))), c, 1.06), 0.0, 1.0);
      float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      gl_FragColor = vec4(clamp(c + (n - 0.5) / 255.0, 0.0, 1.0), 1.0);
    }
  `,
};

function applyLawnShader(mat: THREE.MeshStandardMaterial) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader =
      "varying vec3 vLawnW;\n" +
      shader.vertexShader.replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\nvLawnW = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    shader.fragmentShader =
      `varying vec3 vLawnW;
      float lawnHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float lawnNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(lawnHash(i), lawnHash(i + vec2(1.0, 0.0)), f.x), mix(lawnHash(i + vec2(0.0, 1.0)), lawnHash(i + vec2(1.0, 1.0)), f.x), f.y);
      }\n` +
      shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#include <map_fragment>
        {
          float n = lawnNoise(vLawnW.xz * 0.07) * 0.6 + lawnNoise(vLawnW.xz * 0.29 + 7.0) * 0.4;
          diffuseColor.rgb *= mix(0.86, 1.10, n);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.14, 1.05, 0.80), smoothstep(0.6, 0.95, n) * 0.45);
          diffuseColor.rgb *= 1.0 + 0.03 * sign(sin(vLawnW.x * 2.4));
        }`,
      );
  };
  mat.customProgramCacheKey = () => "portal-lawn";
}

export function DeliveredWorld({
  glbUrl,
  collisionUrl,
  className = "",
  onStill,
  livePlacements,
  autoQuality = true,
}: DeliveredWorldProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const stillRef = useRef<DeliveredWorldProps["onStill"]>(onStill);
  const placementsRef = useRef<LivePlacement[]>(livePlacements ?? []);
  const [status, setStatus] = useState<"loading" | "ready" | "failed" | "lost">("loading");
  const [rebuild, setRebuild] = useState(0);
  const autoQualityRef = useRef(autoQuality);
  const [message, setMessage] = useState<string | null>(null);
  const [rooms, setRooms] = useState<RoomArea[]>([]);
  const [floors, setFloors] = useState<FloorInfo[]>([]);
  const [activeFloor, setActiveFloor] = useState(0);
  const [dollhouse, setDollhouse] = useState(false);
  const [exterior, setExterior] = useState(false);
  const [hasBaked, setHasBaked] = useState(false);
  const [bakedLight, setBakedLight] = useState(true);
  const [locked, setLocked] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [lighting, setLighting] = useState<LightingPreset>("daylight");
  const [furnitureVisible, setFurnitureVisible] = useState(true);
  const [ceilingVisible, setCeilingVisible] = useState(true);
  const [quality, setQuality] = useState<Quality>("medium");

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    let disposed = false;
    let frame = 0;
    const disposables: { dispose: () => void }[] = [];
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    let currentQuality: Quality = quality;
    renderer.setPixelRatio(qualityPixelRatio(quality));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Khronos PBR Neutral keeps finish colours true to the swatch, where ACES
    // pushed every wall and floor towards orange.
    renderer.toneMapping = THREE.NeutralToneMapping;
    renderer.shadowMap.enabled = quality !== "low";
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // updateStyle stays false: the canvas is sized by h-full w-full, so an inline
    // pixel size would freeze the view at its initial height and leave the rest black.
    renderer.setSize(mount.clientWidth, mount.clientHeight, false);
    renderer.domElement.className = "block h-full w-full touch-none";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      70,
      Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight),
      0.06,
      600,
    );
    camera.rotation.order = "YXZ";

    // Image-based lighting comes from a neutral interior environment: an
    // outdoor HDRI applied everywhere tinted every wall sky-blue, because a
    // real-time renderer can't tell which surfaces actually see the sky. The
    // preset's HDRI is shown as the sky outside the windows instead.
    const pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnvironment = new RoomEnvironment();
    const environment = pmrem.fromScene(roomEnvironment, 0.04);
    scene.environment = environment.texture;
    roomEnvironment.dispose();
    pmrem.dispose();
    const skies = new Map<string, Promise<{ background: THREE.Texture } | null>>();
    const loadSky = (name: string) => {
      let pending = skies.get(name);
      if (!pending) {
        pending = new EXRLoader()
          .loadAsync(`/hdri/${name}.exr`)
          .then((texture) => {
            if (disposed) {
              texture.dispose();
              return null;
            }
            texture.mapping = THREE.EquirectangularReflectionMapping;
            return { background: texture };
          })
          .catch(() => null);
        skies.set(name, pending);
      }
      return pending;
    };

    // Post-processing: ambient occlusion grounds furniture and corners, and a
    // faint bloom lets lamps and sunlit glass glow. Performance skips both.
    const composer = new EffectComposer(
      renderer,
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }),
    );
    composer.addPass(new RenderPass(scene, camera));
    const aoPass = new GTAOPass(scene, camera, Math.max(1, mount.clientWidth), Math.max(1, mount.clientHeight));
    aoPass.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.2, thickness: 1.2, scale: 1.15, samples: 16 });
    aoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 16 });
    aoPass.blendIntensity = 1;
    composer.addPass(aoPass);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.16, 0.55, 0.95);
    composer.addPass(bloomPass);
    // SMAAPass operates in linear space and must run before OutputPass.
    const smaaPass = new SMAAPass();
    composer.addPass(smaaPass);
    composer.addPass(new OutputPass());
    const finishPass = new ShaderPass(PORTAL_FINISH_GRADE);
    composer.addPass(finishPass);
    const applyPostQuality = (level: Quality) => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      const pr = qualityPixelRatio(level);
      bloomPass.enabled = level === "high";
      smaaPass.enabled = level !== "low";
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
    };
    applyPostQuality(quality);
    const renderFrame = () => {
      if (currentQuality === "low") renderer.render(scene, camera);
      else composer.render();
    };

    const colliders: THREE.Box3[] = [];
    const keys = new Set<string>();
    const view = { yaw: 0, pitch: -0.05 };
    let spawn: { position: [number, number, number]; yaw: number } = { position: [0, EYE_HEIGHT, 0], yaw: 0 };
    let roomAreas: RoomArea[] = [];
    let floorInfo: FloorInfo[] = [];
    let floorIndex = 0;
    const floorElevation = () => floorInfo[floorIndex]?.elevation_m ?? 0;
    let dragging = false;
    let lastPointer: { x: number; y: number } | null = null;
    // Orbit mode covers both the dollhouse cutaway and the exterior view.
    let dollhouseOn = false;
    let exteriorOn = false;
    const orbitView = { theta: 0.85, phi: 0.95, radius: 24, target: new THREE.Vector3() };
    const orbitPoint = () =>
      new THREE.Vector3(
        orbitView.target.x + orbitView.radius * Math.sin(orbitView.phi) * Math.cos(orbitView.theta),
        orbitView.target.y + orbitView.radius * Math.cos(orbitView.phi),
        orbitView.target.z + orbitView.radius * Math.sin(orbitView.phi) * Math.sin(orbitView.theta),
      );

    const resize = () => {
      const width = mount.clientWidth;
      const height = mount.clientHeight;
      if (!width || !height) return;
      renderer.setSize(width, height, false);
      composer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);

    const blocked = (position: THREE.Vector3) => {
      const base = floorElevation();
      const probe = new THREE.Box3(
        new THREE.Vector3(position.x - PLAYER_RADIUS, base + 0.2, position.z - PLAYER_RADIUS),
        new THREE.Vector3(position.x + PLAYER_RADIUS, base + EYE_HEIGHT, position.z + PLAYER_RADIUS),
      );
      return colliders.some((box) => box.intersectsBox(probe));
    };

    const canvas = renderer.domElement;
    const onLockChange = () => setLocked(document.pointerLockElement === canvas);
    // Pointer lock gives mouse-look on a click; dragging (mouse, touch or pen)
    // looks around without it, which also covers embeds where the browser
    // refuses pointer lock.
    const onMouseMove = (event: MouseEvent) => {
      if (document.pointerLockElement !== canvas) return;
      view.yaw -= event.movementX * 0.0022;
      view.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, view.pitch - event.movementY * 0.0022));
    };
    let dragDistance = 0;
    const onPointerMove = (event: PointerEvent) => {
      if (!dragging || !lastPointer || document.pointerLockElement === canvas) return;
      const dx = event.clientX - lastPointer.x;
      const dy = event.clientY - lastPointer.y;
      dragDistance += Math.abs(dx) + Math.abs(dy);
      if (dollhouseOn) {
        orbitView.theta -= dx * 0.005;
        orbitView.phi = Math.max(0.18, Math.min(1.35, orbitView.phi - dy * 0.004));
      } else {
        view.yaw -= dx * 0.0035;
        view.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, view.pitch - dy * 0.0035));
      }
      lastPointer = { x: event.clientX, y: event.clientY };
    };
    const onClick = () => {
      // A drag is a look gesture, not a request to capture the mouse.
      if (dragDistance > 6 || dollhouseOn || document.pointerLockElement === canvas) return;
      try {
        const request = canvas.requestPointerLock?.() as unknown;
        if (request instanceof Promise) request.catch(() => undefined);
      } catch {
        // Pointer lock unavailable (sandboxed embed): dragging still looks around.
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      dragging = true;
      dragDistance = 0;
      lastPointer = { x: event.clientX, y: event.clientY };
      canvas.setPointerCapture?.(event.pointerId);
    };
    const onPointerUp = () => {
      dragging = false;
      lastPointer = null;
    };
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const onKeyDown = (event: KeyboardEvent) => {
      // Typing in the Design Studio's fields must not walk the camera.
      if (typing(event.target)) return;
      keys.add(event.code);
    };
    const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
    // A key released while the window was unfocused never fires keyup, which
    // left the visitor walking on their own.
    const onBlur = () => keys.clear();

    document.addEventListener("pointerlockchange", onLockChange);
    document.addEventListener("mousemove", onMouseMove);
    canvas.addEventListener("click", onClick);
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    // Losing the WebGL context (GPU reset, driver timeout, too many contexts)
    // used to leave the bare green panel. Keep the context restorable and
    // rebuild the viewer on the Performance setting.
    const onContextLost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(frame);
      setStatus("lost");
    };
    const onContextRestored = () => {
      setQuality("low");
      setRebuild((count) => count + 1);
    };
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    const onWheel = (event: WheelEvent) => {
      if (!dollhouseOn) return;
      event.preventDefault();
      orbitView.radius = Math.max(
        6,
        Math.min(160, orbitView.radius * (1 + Math.sign(event.deltaY) * 0.1)),
      );
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });

    const clock = new THREE.Clock();
    let stillAt = 0;
    // The drawing buffer is cleared once the frame is presented, so the still has
    // to be read from the GPU inside the same animation frame as the render.
    const captureStill = () => {
      const gl = renderer.getContext();
      const width = gl.drawingBufferWidth;
      const height = gl.drawingBufferHeight;
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const rowBytes = width * 4;
      const flipped = new Uint8ClampedArray(pixels.length);
      for (let y = 0; y < height; y++) {
        const source = (height - 1 - y) * rowBytes;
        for (let x = 0; x < rowBytes; x += 4) {
          const target = y * rowBytes + x;
          flipped[target] = pixels[source + x];
          flipped[target + 1] = pixels[source + x + 1];
          flipped[target + 2] = pixels[source + x + 2];
          flipped[target + 3] = 255;
        }
      }
      const surface = document.createElement("canvas");
      surface.width = width;
      surface.height = height;
      surface.getContext("2d")?.putImageData(new ImageData(flipped, width, height), 0, 0);
      surface.toBlob((blob) => {
        if (blob) stillRef.current?.(blob);
      }, "image/jpeg", 0.85);
    };
    const animate = () => {
      frame = requestAnimationFrame(animate);
      const delta = Math.min(clock.getDelta(), 0.05);
      const speed = keys.has("ShiftLeft") || keys.has("ShiftRight") ? RUN_SPEED : WALK_SPEED;
      const forward = new THREE.Vector3(-Math.sin(view.yaw), 0, -Math.cos(view.yaw));
      const right = new THREE.Vector3(Math.cos(view.yaw), 0, -Math.sin(view.yaw));
      if (dollhouseOn) {
        const point = orbitPoint();
        camera.position.lerp(point, 1);
        camera.lookAt(orbitView.target);
        renderFrame();
        if (stillAt && performance.now() >= stillAt) {
          stillAt = 0;
          captureStill();
        }
        return;
      }
      const step = new THREE.Vector3();
      if (keys.has("KeyW") || keys.has("ArrowUp")) step.add(forward);
      if (keys.has("KeyS") || keys.has("ArrowDown")) step.sub(forward);
      if (keys.has("KeyD") || keys.has("ArrowRight")) step.add(right);
      if (keys.has("KeyA") || keys.has("ArrowLeft")) step.sub(right);
      if (step.lengthSq() > 0) {
        step.normalize().multiplyScalar(speed * delta);
        const attempt = camera.position.clone().add(new THREE.Vector3(step.x, 0, step.z));
        if (!blocked(attempt)) camera.position.copy(attempt);
        else {
          const alongX = camera.position.clone();
          alongX.x += step.x;
          if (!blocked(alongX)) camera.position.x = alongX.x;
          const alongZ = camera.position.clone();
          alongZ.z += step.z;
          if (!blocked(alongZ)) camera.position.z = alongZ.z;
        }
      }
      // The visitor stays on the storey they selected; the floor switch is the
      // only way to change level until a stair is reconstructed from a drawing.
      camera.position.y = floorElevation() + EYE_HEIGHT;
      camera.rotation.y = view.yaw;
      camera.rotation.x = view.pitch;
      renderFrame();
      trackFrameRate(delta);
      if (stillAt && performance.now() >= stillAt) {
        stillAt = 0;
        captureStill();
      }
    };

    let frameSamples = 0;
    let frameTime = 0;
    let qualityChecked = !autoQualityRef.current;
    // Measure a few seconds of walking; a device that can't hold a steady frame rate on
    // the Balanced setting (about 30 fps) drops to Performance (no shadows or post-processing).
    const trackFrameRate = (delta: number) => {
      if (qualityChecked || currentQuality === "low") return;
      frameSamples += 1;
      if (frameSamples <= 30) return;
      frameTime += delta;
      if (frameSamples >= 150) {
        qualityChecked = true;
        if (120 / frameTime < 30) setQuality("low");
      }
    };

    Promise.all([
      new Promise<{ model: THREE.Group; lightmap: BakedLightmap | null }>((resolve, reject) => {
        new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load(
          glbUrl,
          (gltf) => {
            // A world that went through the lighting bake carries a lightmap
            // (bounce light, soft room shadows) on its second UV set.
            const extras = (gltf.parser.json as {
              extras?: { crestionLightmap?: LightmapInfo; crestionLightmaps?: (LightmapInfo & { page?: number })[]; crestionRender?: CrestonRender };
            }).extras;
            const info = extras?.crestionLightmap;
            const creston = extras?.crestionRender ?? null;
            if (creston) {
              // Creston Blender build: one or more lightmap pages, chosen per
              // material by userData.crestionLightmapPage.
              const infos = extras?.crestionLightmaps ?? (info ? [{ ...info, page: 0 }] : []);
              Promise.all(
                infos.map(async (entry) => {
                  const texture = (await gltf.parser.getDependency("texture", entry.texture)) as THREE.Texture;
                  texture.channel = entry.texCoord ?? 1;
                  texture.colorSpace = THREE.SRGBColorSpace;
                  texture.flipY = false;
                  texture.needsUpdate = true;
                  return [entry.page ?? 0, { texture, intensity: entry.intensity }] as const;
                }),
              )
                .then((entries) => {
                  const pages = new Map(entries);
                  const first = pages.get(0) ?? entries[0]?.[1];
                  resolve({
                    model: gltf.scene,
                    lightmap: first ? { ...first, pages, creston } : null,
                  });
                })
                .catch(() => resolve({ model: gltf.scene, lightmap: null }));
              return;
            }
            if (!info || info.version !== 1) {
              resolve({ model: gltf.scene, lightmap: null });
              return;
            }
            gltf.parser
              .getDependency("texture", info.texture)
              .then((texture: THREE.Texture) => {
                texture.channel = info.texCoord ?? 1;
                texture.colorSpace = THREE.SRGBColorSpace;
                texture.needsUpdate = true;
                resolve({ model: gltf.scene, lightmap: { texture, intensity: info.intensity } });
              })
              .catch(() => resolve({ model: gltf.scene, lightmap: null }));
          },
          undefined,
          (error) => reject(error instanceof Error ? error : new Error(String(error))),
        );
      }),
      collisionUrl
        ? fetch(collisionUrl)
            .then(async (response): Promise<CollisionFile> =>
              response.ok ? ((await response.json()) as CollisionFile) : {},
            )
            .catch((): CollisionFile => ({}))
        : Promise.resolve<CollisionFile>({}),
    ])
      .then(([{ model, lightmap }, collision]) => {
        if (disposed) return;

        const wallHeight = collision.wall_height ?? 2.8;
        const addBox = (
          min: [number, number],
          max: [number, number],
          height: number,
          baseY = 0,
        ) =>
          colliders.push(
            new THREE.Box3(
              new THREE.Vector3(Math.min(min[0], max[0]), baseY, Math.min(min[1], max[1])),
              new THREE.Vector3(
                Math.max(min[0], max[0]),
                baseY + height,
                Math.max(min[1], max[1]),
              ),
            ),
          );
        for (const wall of collision.walls ?? []) {
          const base =
            typeof wall.min_y === "number" ? wall.min_y : (wall.floor ?? 0) * wallHeight;
          addBox(
            wall.min,
            wall.max,
            typeof wall.max_y === "number" ? wall.max_y - base : wallHeight,
            base,
          );
        }
        for (const item of collision.furniture ?? []) {
          const base = typeof item.min_y === "number" ? item.min_y : 0;
          addBox(item.min, item.max, item.height ?? 0.9, base);
        }
        roomAreas = collision.rooms ?? [];
        setRooms(roomAreas);
        floorInfo =
          collision.floors && collision.floors.length > 0
            ? collision.floors
            : [
                {
                  index: 0,
                  name: "Ground Floor",
                  elevation_m: 0,
                  height_m: wallHeight,
                  rooms: roomAreas.length,
                },
              ];
        setFloors(floorInfo);
        floorIndex = collision.spawn?.floor ?? 0;
        setActiveFloor(floorIndex);

        scene.add(model);
        const bounds = new THREE.Box3().setFromObject(model);
        const center = bounds.getCenter(new THREE.Vector3());
        const spanX = bounds.max.x - bounds.min.x;
        const spanZ = bounds.max.z - bounds.min.z;
        const spanY = bounds.max.y - bounds.min.y;
        orbitView.target.set(
          center.x,
          bounds.min.y + Math.max(1.5, spanY * 0.45),
          center.z,
        );
        // Frame the footprint so the cutaway fills the view.
        orbitView.radius = Math.max(9, Math.hypot(spanX, spanZ) * 0.8);
        orbitView.phi = 0.82;
        orbitView.target.set(center.x, bounds.min.y + 1.2, center.z);
        const orbitLift = orbitView.target.y - bounds.min.y;

        // In the dollhouse, everything above the selected storey is cut away so
        // that storey's rooms can be seen from above. Walking keeps the full
        // building, so the ceiling and the storey above stay in place.
        const storeyCut = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
        const applyStoreyCut = () => {
          const next = floorInfo.find((entry) => entry.index === floorIndex + 1);
          renderer.clippingPlanes = dollhouseOn && !exteriorOn && next ? [storeyCut] : [];
          if (next) storeyCut.constant = next.elevation_m - 0.08;
          const base = floorInfo.find((entry) => entry.index === floorIndex)?.elevation_m ?? 0;
          orbitView.target.y = Math.max(bounds.min.y, base) + orbitLift;
          updateLamps();
        };

        const skyUniforms = {
          topColor: { value: new THREE.Color(0x9abfe2) },
          bottomColor: { value: new THREE.Color(0xf0e6d4) },
          offset: { value: 24 },
          exponent: { value: 0.72 },
        };
        const skyMaterial = new THREE.ShaderMaterial({
          uniforms: skyUniforms,
          vertexShader: skyVertexShader,
          fragmentShader: skyFragmentShader,
          side: THREE.BackSide,
          depthWrite: false,
          fog: false,
        });
        const sky = new THREE.Mesh(new THREE.SphereGeometry(340, 32, 18), skyMaterial);
        sky.position.set(center.x, 0, center.z);
        sky.frustumCulled = false;
        sky.renderOrder = -10;
        scene.add(sky);

        const groundY = (floorInfo[0]?.elevation_m ?? bounds.min.y) - 0.06;
        const groundMat = new THREE.MeshStandardMaterial({ color: 0x6d7356, roughness: 0.97, metalness: 0, envMapIntensity: 0.35 });
        applyLawnShader(groundMat);
        const ground = new THREE.Mesh(new THREE.CircleGeometry(300, 64), groundMat);
        ground.rotation.x = -Math.PI / 2;
        ground.position.set(center.x, groundY, center.z);
        ground.receiveShadow = true;
        scene.add(ground);
        // A paved apron around the footprint, so the house sits on a site
        // rather than floating on a flat colour.
        const apron = new THREE.Mesh(
          new THREE.PlaneGeometry(spanX + 6, spanZ + 6),
          new THREE.MeshStandardMaterial({ color: 0xb9b2a4, roughness: 0.82, metalness: 0, envMapIntensity: 0.5 }),
        );
        apron.rotation.x = -Math.PI / 2;
        apron.position.set(center.x, groundY + 0.02, center.z);
        apron.receiveShadow = true;
        scene.add(apron);

        const hemi = new THREE.HemisphereLight(0xe9f1fb, 0xa79b87, 0.54);
        scene.add(hemi);
        const sun = new THREE.DirectionalLight(0xfff2df, 2.05);
        const halfSpan = Math.max(spanX, spanZ) * 0.8 + 4;
        sun.shadow.camera.left = -halfSpan;
        sun.shadow.camera.right = halfSpan;
        sun.shadow.camera.top = halfSpan;
        sun.shadow.camera.bottom = -halfSpan;
        sun.shadow.camera.near = 0.5;
        sun.shadow.camera.far = Math.max(spanX, spanZ) * 4 + 80;
        sun.shadow.bias = -0.0004;
        sun.shadow.normalBias = 0.03;
        sun.shadow.radius = 3;
        sun.target.position.set(center.x, 0, center.z);
        scene.add(sun);
        scene.add(sun.target);
        const fill = new THREE.DirectionalLight(0xdfe8f5, 0.3);
        fill.position.set(center.x + spanX, bounds.max.y + 4, center.z - spanZ);
        fill.target.position.set(center.x, 0, center.z);
        scene.add(fill);
        scene.add(fill.target);

        // One soft downlight per room. Only the selected storey's lights are
        // switched on, which keeps a multi-storey house inside the browser's
        // light budget while every room on screen is lit.
        const lamps: { light: THREE.SpotLight; floor: number; area: number }[] = [];
        for (const room of roomAreas) {
          const floor = room.floor ?? 0;
          const base = floorInfo.find((entry) => entry.index === floor)?.elevation_m ?? 0;
          const lamp = new THREE.SpotLight(0xffefd7, 10, Math.max(9, wallHeight * 3.6), Math.PI / 2.3, 1, 2);
          lamp.position.set(room.center[0], base + Math.max(2.1, wallHeight - 0.15), room.center[1]);
          lamp.target.position.set(room.center[0], base, room.center[1]);
          scene.add(lamp);
          scene.add(lamp.target);
          lamps.push({ light: lamp, floor, area: room.area_m2 ?? 12 });
        }
        let lampIntensity = 10;
        let bakedOn = false;
        let bakedWanted = true;
        const updateLamps = () => {
          // Performance keeps only the storey's four largest rooms lit.
          const limit = currentQuality === "low" ? 4 : Infinity;
          const onFloor = lamps
            .filter((lamp) => lamp.floor === floorIndex)
            .sort((a, b) => b.area - a.area)
            .slice(0, limit);
          for (const lamp of lamps) {
            // Baked worlds already carry the ceiling lights in the lightmap.
            lamp.light.visible = !bakedOn && onFloor.includes(lamp);
            // Larger rooms get a brighter fitting, small ones a softer one.
            lamp.light.intensity = lampIntensity * Math.min(1.8, Math.max(0.55, Math.sqrt(lamp.area / 14)));
          }
        };

        // Furniture arrives as low-poly meshes without normals; creased normals
        // keep box edges crisp while round pieces shade smoothly. Vertex
        // positions are untouched, so dimensions stay exactly as exported.
        const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        const refined = new Map<THREE.Material, THREE.Material>();
        // Creston Blender builds carry authored PBR materials; leave them as built.
        const crestonBuilt = Boolean(lightmap?.creston);
        const creased = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
        const ceilingMeshes = new Set<THREE.Object3D>();
        rootsMatching(model, (name) => /ceiling/i.test(name)).forEach((root) =>
          root.traverse((object) => ceilingMeshes.add(object)),
        );
        const wallMeshes: THREE.Mesh[] = [];
        model.traverse((object) => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (!mesh.geometry.getAttribute("normal")) {
            let next = creased.get(mesh.geometry);
            if (!next) {
              next = toCreasedNormals(mesh.geometry, Math.PI / 5);
              creased.set(mesh.geometry, next);
            }
            mesh.geometry = next;
          }
          const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const upgraded = list.map((material) => {
            let next = refined.get(material);
            if (!next) {
              next = crestonBuilt ? keepAuthored(material, anisotropy) : refineMaterial(material, anisotropy);
              refined.set(material, next);
            }
            return next;
          });
          mesh.material = Array.isArray(mesh.material) ? upgraded : upgraded[0];
          if (!ceilingMeshes.has(mesh) && upgraded.some((material) => /wall/i.test(material.name))) wallMeshes.push(mesh);
          const transparent = upgraded.some((material) => material.transparent);
          mesh.castShadow = !transparent && !ceilingMeshes.has(mesh);
          mesh.receiveShadow = !transparent;
        });
        creased.forEach((_, original) => original.dispose());
        refined.forEach((next, original) => {
          if (next !== original) original.dispose();
        });

        const applyShadowQuality = (level: Quality) => {
          const on = level !== "low";
          renderer.shadowMap.enabled = on;
          sun.castShadow = on;
          const size = level === "high" ? 4096 : 2048;
          if (sun.shadow.mapSize.x !== size) {
            sun.shadow.mapSize.set(size, size);
            sun.shadow.map?.dispose();
            sun.shadow.map = null;
          }
          renderer.shadowMap.needsUpdate = true;
        };
        applyShadowQuality(quality);

        // Contact shadows under each piece of furniture, so nothing floats
        // even on the Performance setting.
        const furnitureRoots = rootsMatching(model, (name) => /^(L\d+_)?Furniture_/.test(name));
        const ceilingRoots = rootsMatching(model, (name) => /ceiling/i.test(name));
        const shadowTexture = contactShadowTexture();
        disposables.push(shadowTexture);
        const shadowGeometry = new THREE.PlaneGeometry(1, 1);
        shadowGeometry.rotateX(-Math.PI / 2);
        const shadowMaterial = new THREE.MeshBasicMaterial({
          color: 0x000000,
          alphaMap: shadowTexture,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          toneMapped: false,
        });
        const contacts = new THREE.Group();
        contacts.name = "ContactShadows";
        for (const root of furnitureRoots) {
          const box = new THREE.Box3().setFromObject(root);
          if (box.isEmpty()) continue;
          const size = box.getSize(new THREE.Vector3());
          if (size.x < 0.18 || size.z < 0.18) continue;
          const blob = new THREE.Mesh(shadowGeometry, shadowMaterial);
          blob.position.set((box.min.x + box.max.x) / 2, box.min.y + 0.012, (box.min.z + box.max.z) / 2);
          blob.scale.set(size.x * 0.96, 1, size.z * 0.96);
          blob.renderOrder = 2;
          contacts.add(blob);
          // Hide the blob with its piece when furniture is switched off.
          blob.userData.root = root;
        }
        scene.add(contacts);
        const syncContacts = () =>
          contacts.children.forEach((blob) => {
            blob.visible = (blob.userData.root as THREE.Object3D).visible;
          });

        const wallCaps = new THREE.Group();
        wallCaps.name = "WallSectionCaps";
        const capMaterial = new THREE.MeshBasicMaterial({ color: 0xf2efe9, side: THREE.BackSide });
        disposables.push(capMaterial);
        for (const wall of wallMeshes) {
          const cap = new THREE.Mesh(wall.geometry, capMaterial);
          wall.updateWorldMatrix(true, false);
          cap.matrixAutoUpdate = false;
          cap.matrix.copy(wall.matrixWorld);
          cap.matrixWorld.copy(wall.matrixWorld);
          wallCaps.add(cap);
        }
        wallCaps.visible = false;
        scene.add(wallCaps);

        const bakedMaterials = lightmap
          ? [...new Set(refined.values())].filter(
              // Trim sits flush inside the walls, so its lightmap texels see
              // the inside of the wall; it keeps real-time light instead.
              // Creston builds unwrap trim into its own lightmap islands.
              (material) =>
                (material as THREE.MeshStandardMaterial).isMeshStandardMaterial &&
                !material.transparent &&
                (crestonBuilt || !/trim/i.test(material.name)),
            )
          : [];
        if (lightmap?.pages) lightmap.pages.forEach((page) => page.texture !== lightmap.texture && disposables.push(page.texture));
        if (lightmap) disposables.push(lightmap.texture);
        // The lightmap holds the Daylight bake. With it on, the real-time
        // sun, room lights and sky fill switch off (they're in the bake) and
        // the environment only adds reflections.
        const applyBaked = (on: boolean) => {
          bakedOn = on;
          for (const material of bakedMaterials) {
            const standard = material as THREE.MeshStandardMaterial;
            const had = standard.lightMap !== null;
            if (standard.userData.envBase === undefined) standard.userData.envBase = standard.envMapIntensity;
            if (crestonBuilt && lightmap) {
              // Baked light is the primary light at the build's calibrated
              // exposure; scene.environmentIntensity is already scaled to it.
              const page =
                lightmap.pages?.get(Number(standard.userData.crestionLightmapPage ?? 0)) ?? lightmap;
              standard.lightMap = on ? page.texture : null;
              standard.lightMapIntensity = page.intensity;
              standard.envMapIntensity = on ? 1 : (standard.userData.envBase as number);
            } else {
              standard.lightMap = on && lightmap ? lightmap.texture : null;
              standard.lightMapIntensity = (lightmap?.intensity ?? 1) * BAKED_GAIN;
              standard.envMapIntensity = (standard.userData.envBase as number) * (on ? 0.3 : 1);
            }
            if (had !== on) standard.needsUpdate = true;
          }
        };

        let preset: LightingPreset = lighting;
        const applyLighting = (next: LightingPreset) => {
          preset = next;
          const config = LIGHTING_PRESETS[next];
          renderer.toneMappingExposure = config.exposure;
          scene.environmentIntensity = config.envIntensity;
          scene.backgroundIntensity = config.backgroundIntensity;
          scene.backgroundBlurriness = 0.035;
          const direction = new THREE.Vector3(...config.sunDirection).normalize();
          const distance = Math.max(spanX, spanZ) * 1.6 + 20;
          sun.position.set(center.x + direction.x * distance, bounds.min.y + direction.y * distance, center.z + direction.z * distance);
          sun.color.setHex(config.sunColor);
          sun.intensity = config.sunIntensity;
          fill.color.setHex(config.fillColor);
          fill.intensity = config.fillIntensity;
          hemi.color.setHex(config.hemiSky);
          hemi.groundColor.setHex(config.hemiGround);
          hemi.intensity = config.hemiIntensity;
          lampIntensity = config.lampIntensity;
          for (const lamp of lamps) lamp.light.color.setHex(config.lampColor);
          const baked = Boolean(lightmap) && bakedWanted && next !== "evening";
          applyBaked(baked);
          // A Creston build is shown exactly as built while its bake is on.
          const crestonView = baked && lightmap?.creston ? lightmap.creston : null;
          renderer.toneMapping = crestonView
            ? CRESTON_TONE_MAPPING[crestonView.toneMapping ?? "ACESFilmic"] ?? THREE.ACESFilmicToneMapping
            : THREE.NeutralToneMapping;
          if (crestonView) {
            renderer.toneMappingExposure = crestonView.exposure ?? 1;
            scene.environmentIntensity = Math.max(0.25, crestonView.environmentIntensity ?? 1);
          }
          sun.visible = !baked;
          fill.visible = !baked;
          if (baked) hemi.intensity = config.hemiIntensity * 0.25;
          // The site and studio backdrop aren't in the bake; let them carry
          // their own light while the sun is off.
          for (const surface of [ground, apron]) {
            (surface.material as THREE.MeshStandardMaterial).emissiveIntensity = baked ? 0.55 : 0;
          }
          // Trim (skirting, door frames) is left out of the bake; a little
          // self-light keeps it from going grey beside the baked walls.
          for (const material of refined.values()) {
            const standard = material as THREE.MeshStandardMaterial;
            if (crestonBuilt || !standard.isMeshStandardMaterial || !/trim/i.test(standard.name)) continue;
            standard.emissive.copy(standard.color);
            standard.emissiveIntensity = baked ? 0.45 : 0;
          }
          updateLamps();
          (ground.material as THREE.MeshStandardMaterial).color.setHex(config.groundColor);
          applyBackdrop();
        };
        // Walking shows the HDRI sky through the windows; the dollhouse sits
        // on a plain studio backdrop like an architectural model.
        const applyBackdrop = () => {
          const config = LIGHTING_PRESETS[preset];
          const studio = dollhouseOn && !exteriorOn;
          if (studio) {
            scene.background = null;
            sky.visible = true;
            skyUniforms.topColor.value.setHex(STUDIO.skyTop);
            skyUniforms.bottomColor.value.setHex(STUDIO.skyHorizon);
            (ground.material as THREE.MeshStandardMaterial).color.setHex(STUDIO.ground);
            apron.visible = false;
          } else {
            skyUniforms.topColor.value.setHex(config.skyTop);
            skyUniforms.bottomColor.value.setHex(config.skyHorizon);
            (ground.material as THREE.MeshStandardMaterial).color.setHex(config.groundColor);
            apron.visible = true;
            void loadSky(config.hdri).then((loaded) => {
              if (disposed || (dollhouseOn && !exteriorOn) || !loaded) return;
              if (LIGHTING_PRESETS[preset].hdri === config.hdri) {
                scene.background = loaded.background;
                sky.visible = false;
              }
            });
          }
          // Where the storey cut opens a wall, its back faces show through.
          // Drawing them in one flat colour gives the solid section caps of an
          // architectural model. Ambient occlusion is off in the dollhouse
          // because it can't see those caps.
          wallCaps.visible = studio;
          aoPass.enabled = !studio;
          for (const surface of [ground, apron]) {
            const material = surface.material as THREE.MeshStandardMaterial;
            material.emissive.copy(material.color);
          }
        };

        // Client-placed furniture is drawn as a solid volume at the product's
        // real catalogue dimensions, so an arrangement reads correctly even
        // before the studio rebuilds the world with those pieces.
        const lives = new THREE.Group();
        lives.name = "LivePlacements";
        scene.add(lives);
        const renderPlacements = (items: LivePlacement[]) => {
          for (const child of [...lives.children]) {
            lives.remove(child);
            const mesh = child as THREE.Mesh;
            mesh.geometry?.dispose();
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            materials.forEach((material) => material?.dispose());
          }
          const baseFor = (floor: number) =>
            floorInfo.find((entry) => entry.index === floor)?.elevation_m ?? 0;
          for (const item of items) {
            const [width, height, depth] = item.size;
            const geometry = new THREE.BoxGeometry(
              Math.max(0.02, width),
              Math.max(0.02, height),
              Math.max(0.02, depth),
            );
            const color = new THREE.Color(item.color ?? "#b8a992");
            const material = new THREE.MeshPhysicalMaterial({
              color,
              sheen: 0.4,
              sheenRoughness: 0.8,
              roughness: 0.72,
              metalness: 0.04,
              emissive: item.selected ? new THREE.Color("#1f5e44") : new THREE.Color("#000000"),
              emissiveIntensity: item.selected ? 0.28 : 0,
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.position.set(item.x, baseFor(item.floor) + height / 2, item.z);
            mesh.rotation.y = (-item.rotationDeg * Math.PI) / 180;
            mesh.name = `Placed_${item.id}`;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            lives.add(mesh);
          }
        };

        if (collision.spawn?.position) {
          spawn = { position: collision.spawn.position, yaw: collision.spawn.yaw ?? 0 };
        }
        camera.position.set(
          spawn.position[0],
          floorElevation() + EYE_HEIGHT,
          spawn.position[2],
        );
        view.yaw = spawn.yaw;

        applyLighting(lighting);
        if (furnitureVisible === false) furnitureRoots.forEach((root) => (root.visible = false));
        syncContacts();
        let ceilingOn = ceilingVisible;
        if (ceilingVisible === false) ceilingRoots.forEach((root) => (root.visible = false));

        renderPlacements(placementsRef.current);

        runtimeRef.current = {
          setPlacements: renderPlacements,
          setLighting: applyLighting,
          setBaked: (on) => {
            bakedWanted = on;
            applyLighting(preset);
          },
          setFurnitureVisible: (visible) => {
            furnitureRoots.forEach((root) => (root.visible = visible));
            syncContacts();
          },
          setCeilingVisible: (visible) => {
            ceilingOn = visible;
            if (!dollhouseOn) ceilingRoots.forEach((root) => (root.visible = visible));
          },
          setQuality: (next) => {
            currentQuality = next;
            renderer.setPixelRatio(qualityPixelRatio(next));
            renderer.setSize(Math.max(1, mount.clientWidth), Math.max(1, mount.clientHeight), false);
            applyPostQuality(next);
            applyShadowQuality(next);
            updateLamps();
          },
          setExterior: (on) => {
            dollhouseOn = on;
            exteriorOn = on;
            if (on && document.pointerLockElement === canvas) document.exitPointerLock();
            // The whole house with its ceilings, from a low garden-level angle.
            ceilingRoots.forEach((root) => (root.visible = true));
            if (on) {
              orbitView.radius = Math.max(14, Math.hypot(spanX, spanZ) * 1.25);
              orbitView.phi = 1.18;
              orbitView.target.set(center.x, bounds.min.y + spanY * 0.4, center.z);
            } else {
              ceilingRoots.forEach((root) => (root.visible = ceilingOn));
            }
            renderer.clippingPlanes = [];
            applyBackdrop();
            setDollhouse(false);
            setExterior(on);
          },
          setDollhouse: (on) => {
            dollhouseOn = on;
            exteriorOn = false;
            orbitView.radius = Math.max(9, Math.hypot(spanX, spanZ) * 0.8);
            orbitView.phi = 0.82;
            if (on && document.pointerLockElement === canvas) document.exitPointerLock();
            // A dollhouse view is only useful with the ceilings cut away.
            ceilingRoots.forEach((root) => (root.visible = on ? false : ceilingOn));
            applyStoreyCut();
            applyBackdrop();
            setExterior(false);
            setDollhouse(on);
          },
          setFloor: (next) => {
            if (floorInfo.length === 0) return;
            const clamped = Math.max(0, Math.min(floorInfo.length - 1, next));
            floorIndex = clamped;
            setActiveFloor(clamped);
            applyStoreyCut();
            const base = floorInfo[clamped].elevation_m;
            const target = roomAreas
              .filter((room) => (room.floor ?? 0) === clamped)
              .sort((a, b) => (b.area_m2 ?? 0) - (a.area_m2 ?? 0))[0];
            if (!target) {
              camera.position.y = base + EYE_HEIGHT;
              return;
            }
            // Place the visitor in that storey's largest room, nudged outwards
            // until the spot is clear of walls and furniture.
            for (const radius of [0, 0.6, 1.2, 1.8]) {
              for (const angle of [0, 1, 2, 3, 4, 5]) {
                const probe = new THREE.Vector3(
                  target.center[0] + Math.cos(angle) * radius,
                  base + EYE_HEIGHT,
                  target.center[1] + Math.sin(angle) * radius,
                );
                if (!blocked(probe)) {
                  camera.position.copy(probe);
                  return;
                }
              }
            }
            camera.position.set(target.center[0], base + EYE_HEIGHT, target.center[1]);
          },
          teleportToRoom: (roomId) => {
            const room = roomAreas.find((entry) => entry.id === roomId);
            if (!room) return;
            if (dollhouseOn || exteriorOn) {
              dollhouseOn = false;
              exteriorOn = false;
              setDollhouse(false);
              setExterior(false);
              ceilingRoots.forEach((root) => (root.visible = ceilingOn));
              applyStoreyCut();
              applyBackdrop();
            }
            const roomFloor = room.floor ?? 0;
            if (roomFloor !== floorIndex) {
              floorIndex = roomFloor;
              setActiveFloor(roomFloor);
              applyStoreyCut();
            }
            const base = room.elevation_m ?? floorElevation();
            // The plan's second axis is the world's z; walk outward from the centre
            // until the spot isn't inside a wall.
            for (const radius of [0, 0.4, 0.8, 1.2]) {
              for (const angle of [0, 1, 2, 3, 4, 5]) {
                const probe = new THREE.Vector3(
                  room.center[0] + Math.cos(angle) * radius,
                  base + EYE_HEIGHT,
                  room.center[1] + Math.sin(angle) * radius,
                );
                if (!blocked(probe)) {
                  camera.position.copy(probe);
                  view.yaw = Math.atan2(center.x - probe.x, center.z - probe.z);
                  view.pitch = -0.05;
                  return;
                }
              }
            }
          },
          reset: () => {
            dollhouseOn = false;
            exteriorOn = false;
            setDollhouse(false);
            setExterior(false);
            ceilingRoots.forEach((root) => (root.visible = ceilingOn));
            applyBackdrop();
            floorIndex = collision.spawn?.floor ?? 0;
            setActiveFloor(floorIndex);
            applyStoreyCut();
            camera.position.set(
              spawn.position[0],
              floorElevation() + EYE_HEIGHT,
              spawn.position[2],
            );
            view.yaw = spawn.yaw;
            view.pitch = -0.05;
          },
        };

        setHasBaked(Boolean(lightmap));
        setStatus("ready");
        // Give the embedded textures a moment to decode before the still is taken.
        if (stillRef.current) stillAt = performance.now() + 2500;
        animate();
      })
      .catch((error) => {
        if (disposed) return;
        setStatus("failed");
        setMessage(error.message || "The finished world could not be opened.");
      });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("pointerlockchange", onLockChange);
      document.removeEventListener("mousemove", onMouseMove);
      canvas.removeEventListener("click", onClick);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      canvas.removeEventListener("wheel", onWheel);
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      runtimeRef.current = null;
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose();
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          materials.forEach((material) => material?.dispose());
        }
      });
      disposables.forEach((item) => item.dispose());
      composer.dispose();
      environment.dispose();
      skies.forEach((pending) =>
        void pending.then((loaded) => {
          loaded?.background.dispose();
        }),
      );
      renderer.dispose();
      // Release the GPU context now rather than at garbage collection, so
      // moving between World and Design never piles up live contexts.
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
    // Rebuilding on an option change would re-download the world; the runtime
    // setters apply them instead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glbUrl, collisionUrl, rebuild]);

  useEffect(() => {
    placementsRef.current = livePlacements ?? [];
    runtimeRef.current?.setPlacements(placementsRef.current);
  }, [livePlacements]);

  useEffect(() => {
    runtimeRef.current?.setLighting(lighting);
  }, [lighting]);

  useEffect(() => {
    runtimeRef.current?.setBaked(bakedLight);
  }, [bakedLight]);

  useEffect(() => {
    runtimeRef.current?.setFurnitureVisible(furnitureVisible);
  }, [furnitureVisible]);

  useEffect(() => {
    runtimeRef.current?.setCeilingVisible(ceilingVisible);
  }, [ceilingVisible]);

  useEffect(() => {
    runtimeRef.current?.setQuality(quality);
  }, [quality]);

  useEffect(() => {
    stillRef.current = onStill;
  }, [onStill]);

  useEffect(() => {
    // Phones and low-core laptops start on Performance; the frame-rate check
    // in the render loop catches the rest.
    if (!autoQualityRef.current) return;
    const frame = requestAnimationFrame(() => {
      const cores = navigator.hardwareConcurrency ?? 8;
      const coarse = window.matchMedia?.("(pointer: coarse)").matches;
      if (cores <= 4 || coarse) setQuality("low");
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);


  const toggleFullscreen = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void panel.requestFullscreen();
    }
  }, []);

  return (
    <div
      ref={panelRef}
      className={`relative overflow-hidden bg-[#1f5e44] ${className}`}
      data-testid="delivered-world"
    >
      <div ref={mountRef} className="absolute inset-0" />

      {status === "loading" && (
        <div className="absolute inset-0 z-10 flex items-center justify-center gap-2 font-body text-[11px] text-[#f0f1e6]/70">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#a8cebc]" aria-hidden="true" />
          Opening your world…
        </div>
      )}

      {status === "lost" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#111713] px-6 text-center">
          <p className="font-body text-[12px] text-[#f0f1e6]">The graphics card reset the 3D view.</p>
          <p className="max-w-[420px] font-body text-[10.5px] leading-5 text-[#f0f1e6]/55">
            It will reopen on the Performance setting. You can raise quality again from the settings menu.
          </p>
          <button
            type="button"
            className={hudPill}
            onClick={() => {
              setQuality("low");
              setStatus("loading");
              setRebuild((count) => count + 1);
            }}
          >
            Reopen the view
          </button>
        </div>
      )}

      {status === "failed" && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 px-6 text-center">
          <p className="font-body text-[12px] text-[#f0f1e6]">This world could not be opened.</p>
          <p className="max-w-[420px] font-body text-[10.5px] leading-5 text-[#f0f1e6]/55">{message}</p>
        </div>
      )}

      {status === "ready" && (
        <>
          <div className="absolute right-3 top-3 z-20 flex items-center gap-2">
            <button
              type="button"
              className={hudPill}
              aria-pressed={dollhouse}
              onClick={() => runtimeRef.current?.setDollhouse(!dollhouse)}
            >
              {dollhouse ? "Walk through" : "Dollhouse"}
            </button>
            <button
              type="button"
              className={hudPill}
              aria-pressed={exterior}
              onClick={() => runtimeRef.current?.setExterior(!exterior)}
            >
              {exterior ? "Walk through" : "Exterior"}
            </button>
            <button
              type="button"
              className={hudIcon}
              aria-label="Walkthrough settings"
              aria-pressed={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="2.6" stroke="currentColor" strokeWidth="1.3" />
                <path
                  d="M10 2.4v2.1M10 15.5v2.1M17.6 10h-2.1M4.5 10H2.4M15.4 4.6l-1.5 1.5M6.1 13.9l-1.5 1.5M15.4 15.4l-1.5-1.5M6.1 6.1 4.6 4.6"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className={hudIcon}
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              onClick={toggleFullscreen}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                {fullscreen ? (
                  <path
                    d="M3.4 7.6h4.2V3.4M16.6 7.6h-4.2V3.4M3.4 12.4h4.2v4.2M16.6 12.4h-4.2v4.2"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <path
                    d="M7.6 3.4H3.4v4.2M12.4 3.4h4.2v4.2M7.6 16.6H3.4v-4.2M12.4 16.6h4.2v-4.2"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}
              </svg>
            </button>
          </div>

          <div className="absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-2">
            {floors.length > 1 && (
              <div className="flex overflow-hidden rounded-full border border-white/12 bg-[#111713]/80 backdrop-blur">
                {floors.map((floor) => (
                  <button
                    key={floor.index}
                    type="button"
                    onClick={() => runtimeRef.current?.setFloor(floor.index)}
                    aria-pressed={activeFloor === floor.index}
                    className={`px-3 py-1.5 font-body text-[10.5px] transition-colors ${
                      activeFloor === floor.index
                        ? "bg-[#b3914e]/30 text-[#f0f1e6]"
                        : "text-[#f0f1e6]/55 hover:text-[#f0f1e6]/90"
                    }`}
                  >
                    {floor.name}
                  </button>
                ))}
              </div>
            )}
            {rooms.length > 0 && (
              <select
                value=""
                onChange={(event) => {
                  const id = Number(event.target.value);
                  if (Number.isFinite(id)) runtimeRef.current?.teleportToRoom(id);
                  event.currentTarget.selectedIndex = 0;
                }}
                aria-label="Go to room"
                className="max-w-[13rem] rounded-full border border-white/12 bg-[#111713]/80 px-3 py-1.5 font-body text-[11px] text-[#f0f1e6]/85 outline-none backdrop-blur transition hover:border-white/25"
              >
                <option value="">Go to room</option>
                {rooms
                  .filter((room) => (room.floor ?? 0) === activeFloor)
                  .map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name || `Room ${room.id + 1}`}
                      {room.area_m2 != null ? ` · ${Number(room.area_m2).toFixed(0)} m²` : ""}
                    </option>
                  ))}
              </select>
            )}
            <button type="button" className={hudIcon} aria-label="Reset view" onClick={() => runtimeRef.current?.reset()}>
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                <path d="M15.6 8.2A5.8 5.8 0 1 0 10 15.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                <path d="M16.2 4.2v4h-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>

          {menuOpen && (
            <div className="absolute right-3 top-14 z-20 w-[min(19rem,calc(100%-1.5rem))] rounded-[14px] border border-white/10 bg-[#111713]/94 p-3.5 backdrop-blur">
              <p className="px-1 pb-2.5 font-body text-[9px] uppercase tracking-[0.2em] text-[#f0f1e6]/35">Lighting</p>
              <div className="flex overflow-hidden rounded-full border border-white/12">
                {LIGHTING_OPTIONS.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setLighting(option.value)}
                    aria-pressed={lighting === option.value}
                    className={`flex-1 px-2 py-1.5 font-body text-[10.5px] transition-colors ${
                      lighting === option.value
                        ? "bg-[#b3914e]/25 text-[#f0f1e6]"
                        : "text-[#f0f1e6]/50 hover:text-[#f0f1e6]/85"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" className={hudPill} aria-pressed={furnitureVisible} onClick={() => setFurnitureVisible((v) => !v)}>
                  {furnitureVisible ? "Furniture on" : "Furniture off"}
                </button>
                <button type="button" className={hudPill} aria-pressed={ceilingVisible} onClick={() => setCeilingVisible((v) => !v)}>
                  {ceilingVisible ? "Ceiling on" : "Ceiling off"}
                </button>
                {hasBaked && (
                  <button
                    type="button"
                    className={`${hudPill} col-span-2`}
                    aria-pressed={bakedLight}
                    title="Studio-baked bounce light for Daylight and Neutral"
                    onClick={() => setBakedLight((v) => !v)}
                  >
                    {bakedLight ? "Baked light on" : "Baked light off"}
                  </button>
                )}
              </div>
              <label className="mt-3 flex items-center justify-between gap-2 rounded-full border border-white/12 bg-[#111713]/80 px-3.5 py-2 font-body text-[10.5px] text-[#f0f1e6]/50">
                <span>Quality</span>
                <select
                  value={quality}
                  onChange={(event) => setQuality(event.target.value as Quality)}
                  aria-label="Rendering quality"
                  className="bg-transparent font-body text-[10.5px] text-[#f0f1e6] outline-none"
                >
                  {QUALITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <p className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-[#111713]/75 px-3.5 py-1.5 font-body text-[10.5px] text-[#f0f1e6]/80">
            {locked
              ? "Move the mouse to look · WASD to walk · Esc to release"
              : "Click the scene to look around · WASD to walk"}
            {floors.length > 1 ? " · switch storey below" : ""}
          </p>
        </>
      )}
    </div>
  );
}

export default DeliveredWorld;
