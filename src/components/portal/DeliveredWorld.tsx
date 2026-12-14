"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { isStackableAsset, isSupportSurfaceAsset } from "@/lib/catalogue";
import {
  clampFloorMove,
  distanceToBoundary,
  pointInPolygon,
  type DoorZone,
  type RoomShape,
} from "@/lib/interiorValidation";
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { RectAreaLightUniformsLib } from "three/examples/jsm/lights/RectAreaLightUniformsLib.js";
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

interface StairRamp {
  floor_from: number;
  floor_to: number;
  bounds_m: [number, number, number, number];
  direction: string;
  start_elevation_m: number;
  end_elevation_m: number;
}

interface CollisionFile {
  walls?: Collider[];
  furniture?: Collider[];
  rooms?: RoomArea[];
  spawn?: { position: [number, number, number]; yaw?: number; floor?: number };
  wall_height?: number;
  floors?: FloorInfo[];
  vertical_circulation?: {
    mode?: string;
    reconstructed?: boolean;
    stairs_reconstructed?: boolean;
    ramps?: StairRamp[];
  };
}

/** A client-placed product, rendered at its real catalogue dimensions. */
export interface LivePlacement {
  id: string;
  assetId?: string;
  bakedId?: string | null;
  overrideBaked?: boolean;
  floor: number;
  roomId: number;
  label: string;
  x: number;
  y?: number;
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
interface CrestonWindowLight {
  id?: string;
  center: [number, number, number];
  inward: [number, number, number];
  width: number;
  height: number;
}

interface CrestonRender {
  version: number;
  toneMapping?: "ACESFilmic" | "Neutral" | "AgX";
  exposure?: number;
  environmentIntensity?: number;
  sunAzimuthDeg?: number;
  windows?: CrestonWindowLight[];
}

/** Overall brightness of baked light relative to the real-time presets. */
const BAKED_GAIN = 0.42;

interface Runtime {
  setPlacements: (items: LivePlacement[], hiddenIds?: string[]) => void;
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
  /** Baked item IDs hidden because the client removed or replaced them. */
  hiddenBakedIds?: string[];
  validationRooms?: RoomShape[];
  validationDoors?: Array<DoorZone & { floor?: number }>;
  onCurrentRoomChange?: (floor: number, roomId: number) => void;
  onSelectPlacement?: (id: string | null) => void;
  onMovePlacement?: (id: string, x: number, z: number, y?: number) => void;
  onRotatePlacement?: (id: string, deltaDeg: number) => void;
  onSetRotationPlacement?: (id: string, rotationDeg: number) => void;
  onSwapPlacement?: (id: string) => void;
  onRemovePlacement?: (id: string) => void;
  catalogOpen?: boolean;
  onToggleCatalog?: () => void;
  hasCatalog?: boolean;
  drawerContent?: React.ReactNode;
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
    sunColor: 0xfff5e4,
    sunIntensity: 3.1,
    sunDirection: [0.5, 0.78, 0.38],
    hemiSky: 0xf0f4f8,
    // A warm, bright ground colour stands in for light bouncing off the
    // floor onto ceilings, which a real-time renderer doesn't trace.
    hemiGround: 0xe3d9c9,
    hemiIntensity: 0.3,
    fillColor: 0xf4f6f8,
    fillIntensity: 0.26,
    lampColor: 0xffe2bd,
    lampIntensity: 16,
    envIntensity: 0.36,
    hdri: "park",
    backgroundIntensity: 0.88,
    skyTop: 0x9abfe2,
    skyHorizon: 0xf0e6d4,
    groundColor: 0x6d7356,
  },
  evening: {
    exposure: 0.72,
    sunColor: 0xffb878,
    sunIntensity: 0.55,
    sunDirection: [-0.62, 0.3, -0.42],
    hemiSky: 0x26324d,
    hemiGround: 0x3b2c1e,
    hemiIntensity: 0.16,
    fillColor: 0x5c6d8c,
    fillIntensity: 0.08,
    lampColor: 0xffb668,
    lampIntensity: 28,
    envIntensity: 0.14,
    hdri: "sunset",
    backgroundIntensity: 0.32,
    skyTop: 0x161d2e,
    skyHorizon: 0x9c6544,
    groundColor: 0x2b2820,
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

/** Creston-built materials are authored in Blender: sharpen textures and calibrate WebGL surface optics. */
function keepAuthored(material: THREE.Material, anisotropy: number): THREE.Material {
  const record = material as unknown as Record<string, unknown>;
  for (const key of TEXTURE_SLOTS) {
    const texture = record[key];
    if (texture instanceof THREE.Texture) {
      texture.anisotropy = anisotropy;
      texture.needsUpdate = true;
    }
  }
  const std = material as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial) return material;
  const name = (std.name || "").toLowerCase();
  if (name.includes("mirror")) {
    std.metalness = 0.85;
    std.roughness = 0.05;
    std.envMapIntensity = 1.85;
  } else if (name.includes("glass")) {
    std.roughness = 0.03;
    std.envMapIntensity = 2.4;
    std.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_begin>",
        THREE.ShaderChunk.lights_fragment_begin.replace("#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )", "#if 0"),
      );
    };
    std.customProgramCacheKey = () => "creston-glass";
  } else if (std.metalness > 0.65) {
    // Interior rooms have restrained IBL: cap metallic so hardware & appliances keep lightmap fill + crisp reflections.
    std.metalness = 0.65;
    std.envMapIntensity = 1.45;
  } else if (name.includes("metal")) {
    std.envMapIntensity = Math.max(std.envMapIntensity, 1.15);
  }
  if (/(fabric|boucle|linen|velvet|jute|sheer|drape|cushion|bedding|rug)/.test(name) && !std.transparent) {
    const cloth = toPhysical(std);
    cloth.sheen = 0.85;
    cloth.sheenRoughness = 0.76;
    cloth.sheenColor = std.color.clone().lerp(new THREE.Color(0xffffff), 0.35);
    cloth.needsUpdate = true;
    return cloth;
  }
  std.needsUpdate = true;
  return std;
}

/**
 * Give the engine's materials the finish their names describe. Colours and
 * textures are left as exported (they carry the client's chosen finishes);
 * only how light reflects off each surface changes.
 */
interface MicroSurfaceMaps {
  plasterNormal: THREE.CanvasTexture;
  plasterRoughness: THREE.CanvasTexture;
  woodNormal: THREE.CanvasTexture;
  woodRoughness: THREE.CanvasTexture;
  fabricNormal: THREE.CanvasTexture;
  fabricRoughness: THREE.CanvasTexture;
  stoneNormal: THREE.CanvasTexture;
  dispose: () => void;
}

function makeHeightCanvasTexture(
  size: number,
  repeat: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
): { normal: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const heightCanvas = document.createElement("canvas");
  heightCanvas.width = size;
  heightCanvas.height = size;
  const hCtx = heightCanvas.getContext("2d")!;
  draw(hCtx, size);
  const src = hCtx.getImageData(0, 0, size, size).data;

  const normalCanvas = document.createElement("canvas");
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext("2d")!;
  const nImg = nCtx.createImageData(size, size);

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext("2d")!;
  const rImg = rCtx.createImageData(size, size);

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return src[(wy * size + wx) * 4] / 255;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hU = sample(x, y - 1);
      const hD = sample(x, y + 1);
      const nx = (hL - hR) * 2.2;
      const ny = (hU - hD) * 2.2;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const idx = (y * size + x) * 4;
      nImg.data[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;

      const rVal = Math.round(175 + sample(x, y) * 70);
      rImg.data[idx] = rVal;
      rImg.data[idx + 1] = rVal;
      rImg.data[idx + 2] = rVal;
      rImg.data[idx + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const setup = (tex: THREE.CanvasTexture) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.needsUpdate = true;
    return tex;
  };
  return {
    normal: setup(new THREE.CanvasTexture(normalCanvas)),
    roughness: setup(new THREE.CanvasTexture(roughCanvas)),
  };
}

function createMicroSurfaceMaps(): MicroSurfaceMaps {
  const plaster = makeHeightCanvasTexture(128, 4, (ctx, s) => {
    const img = ctx.createImageData(s, s);
    for (let i = 0; i < img.data.length; i += 4) {
      const n = 118 + Math.floor(Math.random() * 24);
      img.data[i] = img.data[i + 1] = img.data[i + 2] = n;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  });
  const wood = makeHeightCanvasTexture(128, 3, (ctx, s) => {
    ctx.fillStyle = "#888888";
    ctx.fillRect(0, 0, s, s);
    for (let y = 0; y < s; y++) {
      const wave = Math.sin(y * 0.35) * 14 + (Math.random() - 0.5) * 16;
      const v = Math.max(40, Math.min(220, Math.round(128 + wave)));
      ctx.fillStyle = `rgb(${v},${v},${v})`;
      ctx.fillRect(0, y, s, 1);
    }
    // Subtle horizontal plank seams
    ctx.fillStyle = "rgb(55,55,55)";
    ctx.fillRect(0, 0, s, 2);
    ctx.fillRect(0, s / 2, s, 2);
  });
  const fabric = makeHeightCanvasTexture(128, 6, (ctx, s) => {
    const img = ctx.createImageData(s, s);
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const weave = ((x + y) % 4 < 2 ? 12 : -12) + (Math.random() - 0.5) * 18;
        const v = Math.max(40, Math.min(220, Math.round(128 + weave)));
        const idx = (y * s + x) * 4;
        img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = v;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  const stone = makeHeightCanvasTexture(128, 2, (ctx, s) => {
    const img = ctx.createImageData(s, s);
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const vein = Math.sin(x * 0.08 + Math.sin(y * 0.12) * 2) * 18 + (Math.random() - 0.5) * 14;
        const v = Math.max(40, Math.min(220, Math.round(132 + vein)));
        const idx = (y * s + x) * 4;
        img.data[idx] = img.data[idx + 1] = img.data[idx + 2] = v;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  return {
    plasterNormal: plaster.normal,
    plasterRoughness: plaster.roughness,
    woodNormal: wood.normal,
    woodRoughness: wood.roughness,
    fabricNormal: fabric.normal,
    fabricRoughness: fabric.roughness,
    stoneNormal: stone.normal,
    dispose: () => {
      plaster.normal.dispose();
      plaster.roughness.dispose();
      wood.normal.dispose();
      wood.roughness.dispose();
      fabric.normal.dispose();
      fabric.roughness.dispose();
      stone.normal.dispose();
      stone.roughness.dispose();
    },
  };
}

function refineMaterial(
  material: THREE.Material,
  anisotropy: number,
  microMaps?: MicroSurfaceMaps,
  hasUv = true,
): THREE.Material {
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
    if (hasUv && microMaps && !cloth.normalMap) {
      cloth.normalMap = microMaps.fabricNormal;
      cloth.normalScale.setScalar(0.28);
    }
    if (hasUv && microMaps && !cloth.roughnessMap) cloth.roughnessMap = microMaps.fabricRoughness;
    return cloth;
  }
  if (/(^|_)wood/.test(name) && !name.includes("floor")) {
    const wood = toPhysical(standard);
    wood.roughness = 0.55;
    wood.clearcoat = 0.3;
    wood.clearcoatRoughness = 0.35;
    wood.envMapIntensity = 0.7;
    if (hasUv && microMaps && !wood.normalMap) {
      wood.normalMap = microMaps.woodNormal;
      wood.normalScale.setScalar(0.32);
    }
    if (hasUv && microMaps && !wood.roughnessMap) wood.roughnessMap = microMaps.woodRoughness;
    return wood;
  }
  if (name.includes("wall")) {
    if (hasUv && microMaps && !standard.normalMap) standard.normalMap = microMaps.plasterNormal;
    if (hasUv && microMaps && !standard.roughnessMap) standard.roughnessMap = microMaps.plasterRoughness;
    standard.normalScale.setScalar(0.22);
    standard.roughness = 0.92;
    standard.envMapIntensity = 0.5;
  } else if (name.includes("ceiling")) {
    if (hasUv && microMaps && !standard.normalMap) standard.normalMap = microMaps.plasterNormal;
    standard.normalScale.setScalar(0.12);
    standard.roughness = 0.95;
    standard.envMapIntensity = 0.55;
  } else if (name.includes("floor_wood")) {
    if (hasUv && microMaps && !standard.normalMap) standard.normalMap = microMaps.woodNormal;
    if (hasUv && microMaps && !standard.roughnessMap) standard.roughnessMap = microMaps.woodRoughness;
    standard.normalScale.setScalar(0.45);
    standard.roughness = 0.44;
    standard.envMapIntensity = 0.95;
  } else if (name.includes("floor_tile") || name.includes("stone")) {
    if (hasUv && microMaps && !standard.normalMap) standard.normalMap = microMaps.stoneNormal;
    standard.normalScale.setScalar(0.24);
    standard.roughness = 0.28;
    standard.envMapIntensity = 1.0;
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
  hiddenBakedIds,
  validationRooms,
  validationDoors,
  onCurrentRoomChange,
  onSelectPlacement,
  onMovePlacement,
  onRotatePlacement,
  onSetRotationPlacement,
  onSwapPlacement,
  onRemovePlacement,
  catalogOpen = false,
  onToggleCatalog,
  hasCatalog = false,
  drawerContent,
  autoQuality = true,
}: DeliveredWorldProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const quickBarRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<Runtime | null>(null);
  const stillRef = useRef<DeliveredWorldProps["onStill"]>(onStill);
  const placementsRef = useRef<LivePlacement[]>(livePlacements ?? []);
  const hiddenBakedRef = useRef<string[]>(hiddenBakedIds ?? []);
  const validationRoomsRef = useRef(validationRooms ?? []);
  const validationDoorsRef = useRef(validationDoors ?? []);
  const onCurrentRoomChangeRef = useRef(onCurrentRoomChange);
  const onSelectRef = useRef(onSelectPlacement);
  const onMoveRef = useRef(onMovePlacement);
  const onRotateRef = useRef(onRotatePlacement);
  const onSetRotationRef = useRef(onSetRotationPlacement);
  validationRoomsRef.current = validationRooms ?? [];
  validationDoorsRef.current = validationDoors ?? [];
  onCurrentRoomChangeRef.current = onCurrentRoomChange;
  onSelectRef.current = onSelectPlacement;
  onMoveRef.current = onMovePlacement;
  onRotateRef.current = onRotatePlacement;
  onSetRotationRef.current = onSetRotationPlacement;
  const [hoverTag, setHoverTag] = useState<{ label: string; x: number; y: number } | null>(null);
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
    renderer.shadowMap.autoUpdate = false;
    renderer.shadowMap.needsUpdate = true;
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
    const microMaps = createMicroSurfaceMaps();
    disposables.push(microMaps);
    const skies = new Map<string, Promise<{ background: THREE.Texture } | null>>();
    const catalogModelCache = new Map<string, Promise<THREE.Group | null>>();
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
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }),
    );
    composer.addPass(new RenderPass(scene, camera));
    const aoPass = new GTAOPass(scene, camera, Math.max(1, mount.clientWidth), Math.max(1, mount.clientHeight));
    aoPass.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.2, thickness: 1.1, scale: 1.1, samples: 8 });
    aoPass.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 8 });
    aoPass.blendIntensity = 0.85;
    composer.addPass(aoPass);
    const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.16, 0.55, 0.95);
    composer.addPass(bloomPass);
    // SMAAPass operates in linear space and must run before OutputPass.
    const smaaPass = new SMAAPass();
    composer.addPass(smaaPass);
    composer.addPass(new OutputPass());
    const finishPass = new ShaderPass(PORTAL_FINISH_GRADE);
    composer.addPass(finishPass);
    let bakedOn = false;
    // Orbit mode covers both the dollhouse cutaway and the exterior view.
    let dollhouseOn = false;
    let exteriorOn = false;
    const applyPostQuality = (level: Quality) => {
      const w = Math.max(1, mount.clientWidth);
      const h = Math.max(1, mount.clientHeight);
      const pr = qualityPixelRatio(level);
      aoPass.enabled = !dollhouseOn && !bakedOn && level === "high";
      bloomPass.enabled = level !== "low";
      bloomPass.strength = level === "high" ? 0.08 : 0.05;
      bloomPass.threshold = 0.98;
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
    let furnitureRoots: THREE.Object3D[] = [];
    const windowAreaLights: THREE.RectAreaLight[] = [];
    const keys = new Set<string>();
    const view = { yaw: 0, pitch: -0.05 };
    let spawn: { position: [number, number, number]; yaw: number } = { position: [0, EYE_HEIGHT, 0], yaw: 0 };
    let roomAreas: RoomArea[] = [];
    let floorInfo: FloorInfo[] = [];
    let stairRamps: StairRamp[] = [];
    let applyStoreyCutFn: (() => void) | null = null;
    let floorIndex = 0;
    const floorElevation = () => floorInfo[floorIndex]?.elevation_m ?? 0;
    let dragging = false;
    let lastPointer: { x: number; y: number } | null = null;
    let walkRestore = { x: 0, z: 0, yaw: 0, pitch: -0.05, saved: false };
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
    let suppressNextClick = false;
    let lastHoverAt = 0;
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    let dragPlacement: {
      id: string;
      mode: "move" | "rotate";
      bakedId?: string | null;
      plane: THREE.Plane;
      offset: THREE.Vector3;
      lastX: number;
      lastY: number;
      lastZ: number;
      lastRot: number;
      startX: number;
      startY: number;
      startZ: number;
      startRot: number;
      moved: boolean;
    } | null = null;
    const interactiveTargets: THREE.Object3D[] = [];
    const placementByObject = new WeakMap<THREE.Object3D, { id: string; floor: number }>();

    // Floor selection footprint outline + front rotation arc handle (no green mesh wash).
    const selectionGroup = new THREE.Group();
    selectionGroup.name = "SelectionFootprint";
    selectionGroup.visible = false;
    const selLineMat = new THREE.LineBasicMaterial({ color: 0x10b981, transparent: true, opacity: 0.95 });
    const selDotMat = new THREE.MeshBasicMaterial({ color: 0x10b981 });
    const selOutlineGeom = new THREE.BufferGeometry();
    const selOutline = new THREE.LineLoop(selOutlineGeom, selLineMat);
    selOutline.position.y = 0.016;
    selectionGroup.add(selOutline);
    const cornerDots: THREE.Mesh[] = [];
    const dotGeom = new THREE.SphereGeometry(0.032, 10, 10);
    for (let i = 0; i < 4; i++) {
      const dot = new THREE.Mesh(dotGeom, selDotMat);
      dot.position.y = 0.022;
      selectionGroup.add(dot);
      cornerDots.push(dot);
    }
    const rotHandleGeom = new THREE.TorusGeometry(0.11, 0.016, 8, 20, Math.PI * 0.85);
    rotHandleGeom.rotateX(Math.PI / 2);
    rotHandleGeom.rotateY(-Math.PI * 0.425);
    const rotHandleMesh = new THREE.Mesh(rotHandleGeom, selDotMat);
    rotHandleMesh.position.set(0, 0.024, 0.6);
    rotHandleMesh.userData.rotateHandle = true;
    selectionGroup.add(rotHandleMesh);
    const rotHitGeom = new THREE.SphereGeometry(0.18, 8, 8);
    const rotHitMat = new THREE.MeshBasicMaterial({ visible: false });
    const rotHitMesh = new THREE.Mesh(rotHitGeom, rotHitMat);
    rotHitMesh.position.set(0, 0.03, 0.6);
    rotHitMesh.userData.rotateHandle = true;
    selectionGroup.add(rotHitMesh);
    scene.add(selectionGroup);
    disposables.push(selLineMat, selDotMat, selOutlineGeom, dotGeom, rotHandleGeom, rotHitGeom, rotHitMat);

    const syncSelectionRing = (
      item: LivePlacement | undefined,
      overrideX?: number,
      overrideZ?: number,
      overrideRot?: number,
      overrideY?: number,
    ) => {
      if (!item) {
        selectionGroup.visible = false;
        return;
      }
      const [w, , d] = item.size;
      const hw = Math.max(0.12, w / 2 + 0.04);
      const hd = Math.max(0.12, d / 2 + 0.04);
      selOutlineGeom.setFromPoints([
        new THREE.Vector3(-hw, 0, -hd),
        new THREE.Vector3(hw, 0, -hd),
        new THREE.Vector3(hw, 0, hd),
        new THREE.Vector3(-hw, 0, hd),
      ]);
      const corners: [number, number][] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
      corners.forEach(([cx, cz], idx) => cornerDots[idx].position.set(cx, 0.022, cz));
      rotHandleMesh.position.set(0, 0.024, hd + 0.16);
      rotHitMesh.position.set(0, 0.03, hd + 0.16);
      const baseY = floorInfo.find((entry) => entry.index === item.floor)?.elevation_m ?? 0;
      selectionGroup.position.set(overrideX ?? item.x, baseY + (overrideY ?? item.y ?? 0), overrideZ ?? item.z);
      selectionGroup.rotation.y = (-(overrideRot ?? item.rotationDeg) * Math.PI) / 180;
      selectionGroup.visible = true;
    };

    const updateNdc = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointerNdc.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      pointerNdc.y = -((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
    };

    const resolvePlacementId = (hitObj: THREE.Object3D): string | null => {
      let cur: THREE.Object3D | null = hitObj;
      while (cur) {
        if (typeof cur.userData?.placementId === "string") return cur.userData.placementId;
        const tagged = placementByObject.get(cur);
        if (tagged) return tagged.id;
        cur = cur.parent;
      }
      return null;
    };

    const pickForegroundHit = (hits: THREE.Intersection[]) => {
      const candidates: Array<{ pid: string; item: LivePlacement }> = [];
      for (const h of hits) {
        if (!h.object.visible) continue;
        const pid = resolvePlacementId(h.object);
        if (!pid) continue;
        const item = placementsRef.current.find((entry) => entry.id === pid);
        if (item && !candidates.some((c) => c.pid === pid)) {
          candidates.push({ pid, item });
        }
      }
      if (candidates.length === 0) return null;
      return candidates.find((c) => !(c.item.assetId ?? "").includes("rug")) ?? candidates[0];
    };

    const onPointerMove = (event: PointerEvent) => {
      if (dragPlacement) {
        updateNdc(event);
        raycaster.setFromCamera(pointerNdc, camera);
        const hit = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(dragPlacement.plane, hit)) {
          if (dragPlacement.mode === "rotate") {
            const dx = hit.x - dragPlacement.startX;
            const dz = hit.z - dragPlacement.startZ;
            if (Math.hypot(dx, dz) > 0.04) {
              let deg = (((Math.atan2(-dx, dz) * 180) / Math.PI) + 360) % 360;
              if (!event.shiftKey) {
                for (const snap of [0, 90, 180, 270, 360]) {
                  if (Math.abs(deg - snap) < 5) {
                    deg = snap % 360;
                    break;
                  }
                }
              }
              const item = placementsRef.current.find((entry) => entry.id === dragPlacement?.id);
              const nextRot = Math.round(deg);
              dragPlacement.lastRot = nextRot;
              dragPlacement.moved = true;
              const group = scene.getObjectByName(`Placed_${dragPlacement.id}`);
              if (group) group.rotation.y = (-dragPlacement.lastRot * Math.PI) / 180;
              syncSelectionRing(item, dragPlacement.lastX, dragPlacement.lastZ, dragPlacement.lastRot, dragPlacement.lastY);
            }
            return;
          }
          const rawX = hit.x + dragPlacement.offset.x;
          const rawZ = hit.z + dragPlacement.offset.z;
          const item = placementsRef.current.find((entry) => entry.id === dragPlacement?.id);
          let nextX = rawX;
          let nextZ = rawZ;
          let nextY = dragPlacement.lastY;
          if (item) {
            // Snap stackable items (TVs, lamps, decor) onto tables/consoles when dragged over them.
            if (isStackableAsset(item.assetId ?? "")) {
              let foundTopY = 0;
              for (const other of placementsRef.current) {
                if (other.id === item.id || other.floor !== item.floor || !isSupportSurfaceAsset(other.assetId ?? "")) continue;
                const halfW = other.size[0] / 2;
                const halfD = other.size[2] / 2;
                if (Math.abs(rawX - other.x) <= halfW && Math.abs(rawZ - other.z) <= halfD) {
                  foundTopY = Math.max(foundTopY, (other.y ?? 0) + other.size[1]);
                }
              }
              nextY = foundTopY;
            }
            if (validationRoomsRef.current.some((r) => r.floor === item.floor)) {
              const others = placementsRef.current
                .filter((o) => o.id !== item.id && o.floor === item.floor)
                .map((o) => ({ id: o.id, x: o.x, y: o.y ?? 0, z: o.z, rotationDeg: o.rotationDeg, size: o.size }));
              const clamped = clampFloorMove(
                { id: item.id, x: dragPlacement.lastX, y: dragPlacement.lastY, z: dragPlacement.lastZ, rotationDeg: dragPlacement.lastRot, size: item.size },
                rawX,
                rawZ,
                nextY,
                item.floor,
                validationRoomsRef.current,
                others,
              );
              nextX = clamped.x;
              nextY = clamped.y;
              nextZ = clamped.z;
            }
          }
          dragPlacement.lastX = nextX;
          dragPlacement.lastY = nextY;
          dragPlacement.lastZ = nextZ;
          if (
            Math.hypot(nextX - dragPlacement.startX, nextZ - dragPlacement.startZ) > 0.015 ||
            Math.abs(nextY - dragPlacement.startY) > 0.01
          ) {
            dragPlacement.moved = true;
          }
          const baseY = item ? (floorInfo.find((entry) => entry.index === item.floor)?.elevation_m ?? 0) : 0;
          const group = scene.getObjectByName(`Placed_${dragPlacement.id}`);
          if (group) {
            group.position.set(nextX, baseY + nextY, nextZ);
          } else if (dragPlacement.bakedId) {
            for (const root of furnitureRoots) {
              const bid = root.name.replace(/^(L\d+_)?(Furniture|Item)_/, "").split("__")[0];
              if (bid === dragPlacement.bakedId) {
                root.position.x = nextX;
                root.position.z = nextZ;
              }
            }
          }
          syncSelectionRing(item, nextX, nextZ, dragPlacement.lastRot, nextY);
        }
        return;
      }
      if (!dragging && !locked && (onSelectRef.current || onMoveRef.current) && interactiveTargets.length > 0) {
        const now = performance.now();
        if (now - lastHoverAt >= 32) {
          lastHoverAt = now;
          updateNdc(event);
          raycaster.setFromCamera(pointerNdc, camera);
          const rHits = selectionGroup.visible ? raycaster.intersectObject(rotHitMesh, false) : [];
          if (rHits.length > 0) {
            canvas.style.cursor = "ew-resize";
            setHoverTag(null);
          } else {
            const hits = raycaster.intersectObjects(interactiveTargets, true);
            const picked = pickForegroundHit(hits);
            if (picked) {
              const rect = canvas.getBoundingClientRect();
              canvas.style.cursor = "grab";
              setHoverTag({
                label: picked.item.label,
                x: event.clientX - rect.left + 12,
                y: event.clientY - rect.top - 10,
              });
            } else {
              canvas.style.cursor = "";
              setHoverTag(null);
            }
          }
        }
      }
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
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      // A drag is a look gesture, not a request to capture the mouse.
      if (dragDistance > 6 || dollhouseOn || document.pointerLockElement === canvas) return;
      try {
        const request = canvas.requestPointerLock?.() as unknown;
        if (request instanceof Promise) request.catch(() => undefined);
      } catch {
        // Pointer lock unavailable (sandboxed embed): dragging still looks around.
      }
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button === 2) {
        event.preventDefault();
        if (document.pointerLockElement === canvas) {
          document.exitPointerLock();
        }
        return;
      }
      if (
        (onSelectRef.current || onMoveRef.current) &&
        document.pointerLockElement !== canvas &&
        event.button === 0
      ) {
        updateNdc(event);
        raycaster.setFromCamera(pointerNdc, camera);
        // Check rotation handle on currently selected item first.
        if (selectionGroup.visible && onSetRotationRef.current) {
          const rotHits = raycaster.intersectObject(rotHitMesh, false);
          if (rotHits.length > 0) {
            const selected = placementsRef.current.find((entry) => entry.selected);
            if (selected) {
              suppressNextClick = true;
              const baseY = floorInfo.find((entry) => entry.index === selected.floor)?.elevation_m ?? 0;
              dragPlacement = {
                id: selected.id,
                mode: "rotate",
                bakedId: selected.bakedId,
                plane: new THREE.Plane(new THREE.Vector3(0, 1, 0), -(baseY + (selected.y ?? 0))),
                offset: new THREE.Vector3(),
                lastX: selected.x,
                lastY: selected.y ?? 0,
                lastZ: selected.z,
                lastRot: selected.rotationDeg,
                startX: selected.x,
                startY: selected.y ?? 0,
                startZ: selected.z,
                startRot: selected.rotationDeg,
                moved: false,
              };
              canvas.style.cursor = "ew-resize";
              try {
                canvas.setPointerCapture?.(event.pointerId);
              } catch {
                // Pointer may no longer be active (rapid tap, synthetic click, or focus transition).
              }
              return;
            }
          }
        }
        if (interactiveTargets.length > 0) {
          const hits = raycaster.intersectObjects(interactiveTargets, true);
          const picked = pickForegroundHit(hits);
          if (picked) {
            suppressNextClick = true;
            setHoverTag(null);
            onSelectRef.current?.(picked.pid);
            if (onMoveRef.current) {
              const item = picked.item;
              const baseY = floorInfo.find((entry) => entry.index === item.floor)?.elevation_m ?? 0;
              const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(baseY + (item.y ?? 0)));
              const hit = new THREE.Vector3();
              raycaster.ray.intersectPlane(plane, hit);
              dragPlacement = {
                id: picked.pid,
                mode: "move",
                bakedId: item.bakedId,
                plane,
                offset: new THREE.Vector3(item.x - hit.x, 0, item.z - hit.z),
                lastX: item.x,
                lastY: item.y ?? 0,
                lastZ: item.z,
                lastRot: item.rotationDeg,
                startX: item.x,
                startY: item.y ?? 0,
                startZ: item.z,
                startRot: item.rotationDeg,
                moved: false,
              };
              canvas.style.cursor = "grabbing";
            }
            try {
              canvas.setPointerCapture?.(event.pointerId);
            } catch {
              // Pointer may no longer be active (rapid tap, synthetic click, or focus transition).
            }
            return;
          }
        }
      }
      dragging = true;
      dragDistance = 0;
      lastPointer = { x: event.clientX, y: event.clientY };
      try {
        canvas.setPointerCapture?.(event.pointerId);
      } catch {
        // Pointer may no longer be active (rapid tap, synthetic click, or focus transition).
      }
    };
    const onPointerUp = () => {
      if (dragPlacement) {
        const activeDrag = dragPlacement;
        dragPlacement = null;
        canvas.style.cursor = "";
        if (activeDrag.moved) {
          renderer.shadowMap.needsUpdate = true;
          if (activeDrag.mode === "rotate") {
            onSetRotationRef.current?.(activeDrag.id, activeDrag.lastRot);
          } else {
            onMoveRef.current?.(
              activeDrag.id,
              Number(activeDrag.lastX.toFixed(3)),
              Number(activeDrag.lastZ.toFixed(3)),
              Number(activeDrag.lastY.toFixed(3)),
            );
          }
        }
      }
      dragging = false;
      lastPointer = null;
    };
    const typing = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const onKeyDown = (event: KeyboardEvent) => {
      // Typing in the Design Studio's fields must not walk the camera.
      if (typing(event.target)) return;
      if (event.code === "Escape") onSelectRef.current?.(null);
      keys.add(event.code);
    };
    const onKeyUp = (event: KeyboardEvent) => keys.delete(event.code);
    // A key released while the window was unfocused never fires keyup, which
    // left the visitor walking on their own.
    const onBlur = () => keys.clear();

    document.addEventListener("pointerlockchange", onLockChange);
    document.addEventListener("mousemove", onMouseMove);
    canvas.addEventListener("click", onClick);
    canvas.addEventListener("contextmenu", onContextMenu);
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
    let lastNotifiedRoomId: number | null = null;
    let lastNotifiedRoomFloor: number | null = null;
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
      // Smoothly elevate along reconstructed stairs when walking onto a stair ramp.
      let onRampY: number | null = null;
      for (const ramp of stairRamps) {
        if (floorIndex !== ramp.floor_from && floorIndex !== ramp.floor_to) continue;
        const [rx0, rz0, rx1, rz1] = ramp.bounds_m;
        if (
          camera.position.x >= rx0 - 0.12 &&
          camera.position.x <= rx1 + 0.12 &&
          camera.position.z >= rz0 - 0.12 &&
          camera.position.z <= rz1 + 0.12
        ) {
          const span = Math.max(0.1, rz1 - rz0);
          const t = Math.max(0, Math.min(1, (camera.position.z - rz0) / span));
          onRampY = ramp.start_elevation_m + t * (ramp.end_elevation_m - ramp.start_elevation_m);
          if (t >= 0.85 && floorIndex !== ramp.floor_to) {
            floorIndex = ramp.floor_to;
            setActiveFloor(floorIndex);
            applyStoreyCutFn?.();
          } else if (t <= 0.15 && floorIndex !== ramp.floor_from) {
            floorIndex = ramp.floor_from;
            setActiveFloor(floorIndex);
            applyStoreyCutFn?.();
          }
          break;
        }
      }
      camera.position.y = (onRampY !== null ? onRampY : floorElevation()) + EYE_HEIGHT;
      camera.rotation.y = view.yaw;
      camera.rotation.x = view.pitch;
      if (onCurrentRoomChangeRef.current && validationRoomsRef.current.length > 0) {
        const floorRooms = validationRoomsRef.current.filter((r) => r.floor === floorIndex);
        const pt: [number, number] = [camera.position.x, camera.position.z];
        const inside = floorRooms
          .filter((r) => pointInPolygon(pt, r.polygon))
          .sort((a, b) => (a.areaM2 || 9999) - (b.areaM2 || 9999));
        let hitRoom = inside[0] ?? null;
        if (!hitRoom && floorRooms.length > 0) {
          let bestDist = 0.65;
          for (const r of floorRooms) {
            const d = distanceToBoundary(pt, r.polygon);
            if (d < bestDist) {
              bestDist = d;
              hitRoom = r;
            }
          }
        }
        if (hitRoom && (hitRoom.id !== lastNotifiedRoomId || floorIndex !== lastNotifiedRoomFloor)) {
          lastNotifiedRoomId = hitRoom.id;
          lastNotifiedRoomFloor = floorIndex;
          onCurrentRoomChangeRef.current(floorIndex, hitRoom.id);
        }
      }
      renderFrame();
      // Project selected item's top-center to screen space for the floating pill without React re-renders.
      const qb = quickBarRef.current;
      if (qb) {
        const sel = placementsRef.current.find((entry) => entry.selected);
        if (sel && document.pointerLockElement !== canvas) {
          const sx = dragPlacement && dragPlacement.id === sel.id ? dragPlacement.lastX : sel.x;
          const sy = dragPlacement && dragPlacement.id === sel.id ? dragPlacement.lastY : (sel.y ?? 0);
          const sz = dragPlacement && dragPlacement.id === sel.id ? dragPlacement.lastZ : sel.z;
          const baseY = floorInfo.find((entry) => entry.index === sel.floor)?.elevation_m ?? 0;
          const proj = new THREE.Vector3(sx, baseY + sy + sel.size[1] + 0.16, sz).project(camera);
          if (proj.z >= -1 && proj.z <= 1) {
            const px = (proj.x * 0.5 + 0.5) * mount.clientWidth;
            const py = (-proj.y * 0.5 + 0.5) * mount.clientHeight;
            qb.style.display = "flex";
            qb.style.transform = `translate3d(${Math.round(px)}px, ${Math.round(py)}px, 0) translate(-50%, -100%)`;
          } else {
            qb.style.display = "none";
          }
        } else {
          qb.style.display = "none";
        }
      }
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
        stairRamps = Array.isArray(collision.vertical_circulation?.ramps)
          ? collision.vertical_circulation.ramps
          : [];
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
        applyStoreyCutFn = applyStoreyCut;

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

        // Exterior compound boundary wall, entrance walkway & organic trees (outside the house, hidden in Dollhouse mode).
        const exteriorSite = new THREE.Group();
        exteriorSite.name = "ExteriorCompound";
        const siteMargin = 4.4;
        const wallH = 1.55;
        const wallT = 0.24;
        const lotW = spanX + siteMargin * 2;
        const lotD = spanZ + siteMargin * 2;
        const compMat = new THREE.MeshStandardMaterial({ color: 0xded9cf, roughness: 0.88, metalness: 0 });
        const copingMat = new THREE.MeshStandardMaterial({ color: 0x8f8c85, roughness: 0.65, metalness: 0 });
        const pathMat = new THREE.MeshStandardMaterial({ color: 0xb7b0a2, roughness: 0.82, metalness: 0 });
        const barkMat = new THREE.MeshStandardMaterial({ color: 0x5c4332, roughness: 0.9, metalness: 0 });
        const foliageMat = new THREE.MeshStandardMaterial({ color: 0x3b613e, roughness: 0.78, metalness: 0 });
        const foliageHiMat = new THREE.MeshStandardMaterial({ color: 0x4b7447, roughness: 0.74, metalness: 0 });
        disposables.push(compMat, copingMat, pathMat, barkMat, foliageMat, foliageHiMat);

        const addBoundarySegment = (sx: number, sy: number, sz: number, px: number, py: number, pz: number, mat: THREE.Material) => {
          const g = new THREE.BoxGeometry(sx, sy, sz);
          const m = new THREE.Mesh(g, mat);
          m.position.set(px, py, pz);
          m.castShadow = true;
          m.receiveShadow = true;
          exteriorSite.add(m);
        };
        // Back wall (-Z), Left wall (-X), Right wall (+X)
        addBoundarySegment(lotW + wallT, wallH, wallT, center.x, groundY + wallH / 2, center.z - lotD / 2, compMat);
        addBoundarySegment(lotW + wallT + 0.08, 0.08, wallT + 0.08, center.x, groundY + wallH + 0.04, center.z - lotD / 2, copingMat);
        for (const side of [-1, 1]) {
          addBoundarySegment(wallT, wallH, lotD, center.x + side * (lotW / 2), groundY + wallH / 2, center.z, compMat);
          addBoundarySegment(wallT + 0.08, 0.08, lotD + 0.08, center.x + side * (lotW / 2), groundY + wallH + 0.04, center.z, copingMat);
        }
        // Front wall (+Z) with 2.8m entrance gateway + stone piers
        const gateW = Math.min(2.8, lotW * 0.28);
        const wingW = Math.max(0.5, (lotW - gateW) / 2);
        for (const side of [-1, 1]) {
          const wx = center.x + side * (gateW / 2 + wingW / 2);
          addBoundarySegment(wingW, wallH, wallT, wx, groundY + wallH / 2, center.z + lotD / 2, compMat);
          addBoundarySegment(wingW + 0.04, 0.08, wallT + 0.08, wx, groundY + wallH + 0.04, center.z + lotD / 2, copingMat);
          const px = center.x + side * (gateW / 2 + 0.18);
          addBoundarySegment(0.42, wallH + 0.25, 0.42, px, groundY + (wallH + 0.25) / 2, center.z + lotD / 2, copingMat);
        }
        // Paved stone walkway from apron through gate
        addBoundarySegment(2.2, 0.035, siteMargin + 1.8, center.x, groundY + 0.025, center.z + spanZ / 2 + (siteMargin + 1.8) / 2, pathMat);

        // 8 procedural compound trees around perimeter corners & landscaped yard (strictly outside apron)
        const treeCoords: [number, number, number][] = [
          [center.x - lotW / 2 + 1.4, center.z - lotD / 2 + 1.4, 1.05],
          [center.x + lotW / 2 - 1.5, center.z - lotD / 2 + 1.6, 0.95],
          [center.x - lotW / 2 + 1.6, center.z + lotD / 2 - 1.6, 1.0],
          [center.x + lotW / 2 - 1.4, center.z + lotD / 2 - 1.5, 1.1],
          [center.x - lotW / 2 + 1.3, center.z - lotD * 0.08, 0.85],
          [center.x + lotW / 2 - 1.3, center.z + lotD * 0.12, 0.9],
          [center.x - lotW * 0.22, center.z - lotD / 2 + 1.5, 0.82],
          [center.x + lotW * 0.26, center.z - lotD / 2 + 1.5, 0.88],
        ];
        treeCoords.forEach(([tx, tz, sc], idx) => {
          const tree = new THREE.Group();
          const h = 2.6 * sc;
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.08 * sc, 0.13 * sc, h * 0.65, 8), barkMat);
          trunk.position.set(0, h * 0.325, 0);
          trunk.castShadow = true;
          tree.add(trunk);
          const crownOffsets: [number, number, number, number, boolean][] = [
            [0, h * 0.78, 0, 0.95 * sc, true],
            [-0.42 * sc, h * 0.66, 0.28 * sc, 0.68 * sc, false],
            [0.44 * sc, h * 0.70, -0.24 * sc, 0.65 * sc, true],
            [0.12 * sc, h * 0.95, 0.18 * sc, 0.58 * sc, idx % 2 === 0],
          ];
          for (const [cx, cy, cz, r, hi] of crownOffsets) {
            const leaf = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), hi ? foliageHiMat : foliageMat);
            leaf.scale.set(1.15, 0.78, 1.1);
            leaf.position.set(cx, cy, cz);
            leaf.rotation.set(0.15 * idx, idx * 0.9, 0.1);
            leaf.castShadow = true;
            leaf.receiveShadow = true;
            tree.add(leaf);
          }
          tree.position.set(tx, groundY, tz);
          exteriorSite.add(tree);
        });
        scene.add(exteriorSite);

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

        // Window RectAreaLights cast realistic rectangular specular reflections (capped for 60 FPS).
        const windowSpecs = [...(lightmap?.creston?.windows ?? [])]
          .sort((a, b) => b.width * b.height - a.width * a.height)
          .slice(0, 4);
        if (windowSpecs.length > 0) {
          RectAreaLightUniformsLib.init();
          for (const w of windowSpecs) {
            const area = new THREE.RectAreaLight(0xeef4ff, 2.2, Math.max(0.3, w.width), Math.max(0.3, w.height));
            area.position.set(w.center[0], w.center[1], w.center[2]);
            area.lookAt(w.center[0] + w.inward[0], w.center[1] + w.inward[1], w.center[2] + w.inward[2]);
            scene.add(area);
            windowAreaLights.push(area);
          }
        }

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
              const hasUv = Boolean(mesh.geometry?.attributes?.uv);
              next = crestonBuilt
                ? keepAuthored(material, anisotropy)
                : refineMaterial(material, anisotropy, microMaps, hasUv);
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
        furnitureRoots = rootsMatching(model, (name) => /^(L\d+_)?(Furniture|Item)_/.test(name));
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
              standard.envMapIntensity = on ? Math.max(1, Number(standard.userData.envBase ?? 1)) : Number(standard.userData.envBase ?? 1);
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
          const direction =
            next === "daylight" && typeof lightmap?.creston?.sunAzimuthDeg === "number"
              ? (() => {
                  const az = (lightmap.creston.sunAzimuthDeg * Math.PI) / 180;
                  const el = (32 * Math.PI) / 180;
                  return new THREE.Vector3(
                    Math.cos(el) * Math.sin(az),
                    Math.sin(el),
                    Math.cos(el) * Math.cos(az),
                  ).normalize();
                })()
              : new THREE.Vector3(...config.sunDirection).normalize();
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
          const windowGain = next === "evening" ? 0.35 : next === "neutral" ? 1.5 : 2.2;
          for (const area of windowAreaLights) {
            area.intensity = windowGain;
            area.color.setHex(next === "evening" ? 0x6b7fa8 : 0xeef4ff);
          }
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
          sun.visible = !baked || next === "daylight";
          if (baked && next === "daylight") sun.intensity = 0.35;
          fill.visible = !baked;
          if (baked) hemi.intensity = config.hemiIntensity * 0.25;
          windowAreaLights.forEach((area, idx) => {
            area.visible =
              windowSpecs.length > 0 &&
              (currentQuality === "high" ? idx < 4 : currentQuality === "medium" ? idx < 2 : false);
            area.color.setHex(next === "evening" ? 0xffc88c : next === "neutral" ? 0xffffff : 0xeef5ff);
            area.intensity = next === "evening" ? 0.85 : next === "neutral" ? 1.8 : 2.3;
          });
          renderer.shadowMap.needsUpdate = true;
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
            exteriorSite.visible = false;
          } else {
            skyUniforms.topColor.value.setHex(config.skyTop);
            skyUniforms.bottomColor.value.setHex(config.skyHorizon);
            (ground.material as THREE.MeshStandardMaterial).color.setHex(config.groundColor);
            apron.visible = true;
            exteriorSite.visible = true;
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
          aoPass.enabled = !studio && !bakedOn && currentQuality === "high";
          renderer.shadowMap.needsUpdate = true;
          for (const surface of [ground, apron]) {
            const material = surface.material as THREE.MeshStandardMaterial;
            material.emissive.copy(material.color);
          }
        };

        // Client-placed and interactively edited furniture loads 1:1 metre
        // catalogue GLB models; untouched baked pieces keep their lightmaps.
        const lives = new THREE.Group();
        lives.name = "LivePlacements";
        scene.add(lives);
        const catalogLoader = new GLTFLoader();
        catalogLoader.setMeshoptDecoder(MeshoptDecoder);
        const loadCatalogModel = (assetId: string) => {
          let pending = catalogModelCache.get(assetId);
          if (!pending) {
            pending = new Promise<THREE.Group | null>((res) => {
              catalogLoader.load(
                `/catalogue/models/${encodeURIComponent(assetId)}.glb`,
                (gltf) => {
                  if (disposed) {
                    res(null);
                    return;
                  }
                  const grp = gltf.scene;
                  grp.traverse((child) => {
                    const m = child as THREE.Mesh;
                    if (!m.isMesh) return;
                    m.castShadow = true;
                    m.receiveShadow = true;
                    const hasUv = Boolean(m.geometry?.attributes?.uv);
                    if (Array.isArray(m.material)) {
                      m.material = m.material.map((mat) => refineMaterial(mat, anisotropy, microMaps, hasUv));
                    } else if (m.material) {
                      m.material = refineMaterial(m.material, anisotropy, microMaps, hasUv);
                    }
                  });
                  res(grp);
                },
                undefined,
                () => res(null),
              );
            });
            catalogModelCache.set(assetId, pending);
          }
          return pending;
        };
        let renderSeq = 0;
        let showBakedFurniture = furnitureVisible !== false;
        const syncInteractiveTargets = (items: LivePlacement[], hiddenSet: Set<string>) => {
          interactiveTargets.length = 0;
          for (const child of lives.children) interactiveTargets.push(child);
          for (const root of furnitureRoots) {
            const bid = root.name.replace(/^(L\d+_)?(Furniture|Item)_/, "").split("__")[0];
            if (hiddenSet.has(bid)) {
              root.visible = false;
              continue;
            }
            root.visible = showBakedFurniture;
            const linked = items.find((entry) => entry.bakedId === bid);
            if (linked && root.visible) {
              placementByObject.set(root, { id: linked.id, floor: linked.floor });
              interactiveTargets.push(root);
            }
          }
          syncContacts();
        };

        const placedGroups = new Map<string, { holder: THREE.Group; assetId?: string }>();
        const disposeGroup = (group: THREE.Object3D) => {
          group.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.geometry?.dispose();
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            materials.forEach((material) => material?.dispose());
          });
        };

        const renderPlacements = (items: LivePlacement[], hiddenIds: string[] = hiddenBakedRef.current) => {
          renderSeq += 1;
          const seq = renderSeq;
          const hiddenSet = new Set<string>(hiddenIds);
          const baseFor = (floor: number) =>
            floorInfo.find((entry) => entry.index === floor)?.elevation_m ?? 0;

          const activeLiveIds = new Set<string>();
          for (const item of items) {
            if (!item.bakedId || item.overrideBaked || item.selected) {
              activeLiveIds.add(item.id);
              if (item.bakedId) hiddenSet.add(item.bakedId);
            }
          }

          for (const [id, entry] of [...placedGroups.entries()]) {
            const item = items.find((i) => i.id === id);
            if (!activeLiveIds.has(id) || (item && entry.assetId !== item.assetId)) {
              lives.remove(entry.holder);
              disposeGroup(entry.holder);
              placedGroups.delete(id);
            }
          }

          for (const item of items) {
            if (!activeLiveIds.has(item.id)) continue;
            const px = dragPlacement && dragPlacement.id === item.id ? dragPlacement.lastX : item.x;
            const py = dragPlacement && dragPlacement.id === item.id ? dragPlacement.lastY : (item.y ?? 0);
            const pz = dragPlacement && dragPlacement.id === item.id ? dragPlacement.lastZ : item.z;
            const rot = dragPlacement && dragPlacement.id === item.id ? dragPlacement.lastRot : item.rotationDeg;

            const existing = placedGroups.get(item.id);
            if (existing) {
              existing.holder.position.set(px, baseFor(item.floor) + py, pz);
              existing.holder.rotation.y = (-rot * Math.PI) / 180;
              continue;
            }

            const holder = new THREE.Group();
            holder.name = `Placed_${item.id}`;
            holder.userData.placementId = item.id;
            holder.position.set(px, baseFor(item.floor) + py, pz);
            holder.rotation.y = (-rot * Math.PI) / 180;
            if (py < 0.05 && item.size[0] >= 0.18 && item.size[2] >= 0.18) {
              const contactBlob = new THREE.Mesh(shadowGeometry, shadowMaterial);
              contactBlob.position.set(0, 0.012, 0);
              contactBlob.scale.set(item.size[0] * 0.96, 1, item.size[2] * 0.96);
              contactBlob.renderOrder = 2;
              holder.add(contactBlob);
            }
            lives.add(holder);
            placedGroups.set(item.id, { holder, assetId: item.assetId });

            const addFallbackBox = () => {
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
              });
              const mesh = new THREE.Mesh(geometry, material);
              mesh.position.y = height / 2;
              mesh.castShadow = true;
              mesh.receiveShadow = true;
              mesh.userData.placementId = item.id;
              holder.add(mesh);
            };

            if (!item.assetId) {
              addFallbackBox();
              continue;
            }
            void loadCatalogModel(item.assetId).then((template) => {
              if (disposed || seq !== renderSeq || !holder.parent) return;
              if (!template) {
                addFallbackBox();
                return;
              }
              const instance = template.clone(true);
              instance.traverse((obj) => {
                const m = obj as THREE.Mesh;
                if (!m.isMesh) return;
                m.userData.placementId = item.id;
                const cloneMat = (mat: THREE.Material) => keepAuthored(mat.clone(), anisotropy);
                m.material = Array.isArray(m.material) ? m.material.map(cloneMat) : cloneMat(m.material);
              });
              holder.add(instance);
              renderer.shadowMap.needsUpdate = true;
            });
          }

          const selected = items.find((entry) => entry.selected);
          if (dragPlacement && selected && dragPlacement.id === selected.id) {
            syncSelectionRing(selected, dragPlacement.lastX, dragPlacement.lastZ, dragPlacement.lastRot, dragPlacement.lastY);
          } else {
            syncSelectionRing(selected);
          }
          syncInteractiveTargets(items, hiddenSet);
          renderer.shadowMap.needsUpdate = true;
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

        renderPlacements(placementsRef.current, hiddenBakedRef.current);

        runtimeRef.current = {
          setPlacements: renderPlacements,
          setLighting: applyLighting,
          setBaked: (on) => {
            bakedWanted = on;
            applyLighting(preset);
          },
          setFurnitureVisible: (visible) => {
            showBakedFurniture = visible;
            lives.visible = visible;
            if (!visible) {
              selectionGroup.visible = false;
            } else {
              const sel = placementsRef.current.find((entry) => entry.selected);
              if (sel) syncSelectionRing(sel, sel.x, sel.z, sel.rotationDeg, sel.y ?? 0);
            }
            const hiddenSet = new Set<string>(hiddenBakedRef.current);
            for (const item of placementsRef.current) {
              if (item.bakedId && (item.overrideBaked || item.selected)) hiddenSet.add(item.bakedId);
            }
            furnitureRoots.forEach((root) => {
              const bid = root.name.replace(/^(L\d+_)?(Furniture|Item)_/, "").split("__")[0];
              root.visible = visible && !hiddenSet.has(bid);
            });
            syncContacts();
            renderer.shadowMap.needsUpdate = true;
          },
          setCeilingVisible: (visible) => {
            ceilingOn = visible;
            if (!dollhouseOn) ceilingRoots.forEach((root) => (root.visible = visible));
            renderer.shadowMap.needsUpdate = true;
          },
          setQuality: (next) => {
            currentQuality = next;
            renderer.setPixelRatio(qualityPixelRatio(next));
            renderer.setSize(Math.max(1, mount.clientWidth), Math.max(1, mount.clientHeight), false);
            applyPostQuality(next);
            applyShadowQuality(next);
            updateLamps();
            windowAreaLights.forEach((area, idx) => {
              area.visible =
                windowSpecs.length > 0 &&
                (next === "high" ? idx < 4 : next === "medium" ? idx < 2 : false);
            });
            renderer.shadowMap.needsUpdate = true;
          },
          setExterior: (on) => {
            const wasOrbit = dollhouseOn;
            if (on && !wasOrbit) {
              walkRestore = { x: camera.position.x, z: camera.position.z, yaw: view.yaw, pitch: view.pitch, saved: true };
            }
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
              if (wasOrbit) {
                camera.position.set(
                  walkRestore.saved ? walkRestore.x : spawn.position[0],
                  floorElevation() + EYE_HEIGHT,
                  walkRestore.saved ? walkRestore.z : spawn.position[2],
                );
                view.yaw = walkRestore.saved ? walkRestore.yaw : spawn.yaw;
                view.pitch = walkRestore.saved ? walkRestore.pitch : -0.05;
              }
            }
            renderer.clippingPlanes = [];
            applyBackdrop();
            setDollhouse(false);
            setExterior(on);
          },
          setDollhouse: (on) => {
            const wasOrbit = dollhouseOn;
            if (on && !wasOrbit) {
              walkRestore = { x: camera.position.x, z: camera.position.z, yaw: view.yaw, pitch: view.pitch, saved: true };
            }
            dollhouseOn = on;
            exteriorOn = false;
            orbitView.radius = Math.max(9, Math.hypot(spanX, spanZ) * 0.8);
            orbitView.phi = 0.82;
            if (on && document.pointerLockElement === canvas) document.exitPointerLock();
            // A dollhouse view is only useful with the ceilings cut away.
            ceilingRoots.forEach((root) => (root.visible = on ? false : ceilingOn));
            if (!on && wasOrbit) {
              camera.position.set(
                walkRestore.saved ? walkRestore.x : spawn.position[0],
                floorElevation() + EYE_HEIGHT,
                walkRestore.saved ? walkRestore.z : spawn.position[2],
              );
              view.yaw = walkRestore.saved ? walkRestore.yaw : spawn.yaw;
              view.pitch = walkRestore.saved ? walkRestore.pitch : -0.05;
            }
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
      canvas.removeEventListener("contextmenu", onContextMenu);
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
      windowAreaLights.forEach((area) => area.dispose());
      composer.dispose();
      environment.dispose();
      skies.forEach((pending) =>
        void pending.then((loaded) => {
          loaded?.background.dispose();
        }),
      );
      catalogModelCache.forEach((pending) =>
        void pending.then((grp) => {
          grp?.traverse((obj) => {
            const mesh = obj as THREE.Mesh;
            if (!mesh.isMesh) return;
            mesh.geometry?.dispose();
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            mats.forEach((m) => m?.dispose());
          });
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
    hiddenBakedRef.current = hiddenBakedIds ?? [];
    runtimeRef.current?.setPlacements(placementsRef.current, hiddenBakedRef.current);
  }, [livePlacements, hiddenBakedIds]);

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
          <div className="absolute left-3 top-3 z-20 flex flex-wrap items-center gap-2">
            {floors.length > 1 && (
              <div
                style={{ backgroundColor: "rgba(17, 23, 19, 0.84)" }}
                className="flex h-9 overflow-hidden rounded-full border border-white/15 backdrop-blur-md"
              >
                {floors.map((floor) => (
                  <button
                    key={floor.index}
                    type="button"
                    onClick={() => runtimeRef.current?.setFloor(floor.index)}
                    aria-pressed={activeFloor === floor.index}
                    className={`px-3 font-body text-[10.5px] transition-colors ${
                      activeFloor === floor.index
                        ? "bg-[#b3914e]/35 text-[#f0f1e6]"
                        : "text-[#f0f1e6]/70 hover:text-[#f0f1e6]"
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
                style={{ backgroundColor: "rgba(17, 23, 19, 0.84)", color: "#f0f1e6" }}
                className="h-9 max-w-[12.5rem] rounded-full border border-white/15 px-3.5 font-body text-[11px] shadow-lg outline-none backdrop-blur-md transition hover:border-white/35"
              >
                <option value="" className="bg-[#111713] text-[#f0f1e6]">Go to room</option>
                {rooms.map((room) => (
                  <option key={`${room.floor ?? 0}:${room.id}`} value={room.id} className="bg-[#111713] text-[#f0f1e6]">
                    {floors.length > 1 ? `F${(room.floor ?? 0) + 1} · ` : ""}
                    {room.name || `Room ${room.id + 1}`}
                    {room.area_m2 != null ? ` · ${Number(room.area_m2).toFixed(0)} m²` : ""}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              style={{ backgroundColor: "rgba(17, 23, 19, 0.84)" }}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 text-[#f0f1e6] shadow-lg backdrop-blur-md transition hover:border-white/35"
              aria-label="Reset view"
              title="Reset view"
              onClick={() => runtimeRef.current?.reset()}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                <path d="M15.6 8.2A5.8 5.8 0 1 0 10 15.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                <path d="M16.2 4.2v4h-4" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>

          <div
            style={{ backgroundColor: "rgba(17, 23, 19, 0.84)" }}
            className="absolute right-3 top-3 z-20 flex h-9 items-center gap-0.5 rounded-full border border-white/15 p-1 shadow-lg backdrop-blur-md"
          >
            <button
              type="button"
              className={`rounded-full px-3 py-1 font-body text-[10.5px] transition-colors ${
                dollhouse ? "bg-white/15 text-white" : "text-[#f0f1e6]/80 hover:text-white"
              }`}
              aria-pressed={dollhouse}
              onClick={() => runtimeRef.current?.setDollhouse(!dollhouse)}
            >
              {dollhouse ? "Walk through" : "Dollhouse"}
            </button>
            <button
              type="button"
              className={`rounded-full px-3 py-1 font-body text-[10.5px] transition-colors ${
                exterior ? "bg-white/15 text-white" : "text-[#f0f1e6]/80 hover:text-white"
              }`}
              aria-pressed={exterior}
              onClick={() => runtimeRef.current?.setExterior(!exterior)}
            >
              {exterior ? "Walk through" : "Exterior"}
            </button>
            <button
              type="button"
              className={`rounded-full px-3 py-1 font-body text-[10.5px] transition-colors ${
                furnitureVisible ? "bg-white/15 text-white" : "text-[#f0f1e6]/60 hover:text-white"
              }`}
              aria-pressed={furnitureVisible}
              title={furnitureVisible ? "Hide all furniture" : "Show all furniture"}
              onClick={() => setFurnitureVisible((v) => !v)}
            >
              {furnitureVisible ? "Furniture: On" : "Furniture: Off"}
            </button>
            {hasCatalog && onToggleCatalog && (
              <button
                type="button"
                className={`rounded-full px-3 py-1 font-body text-[10.5px] font-medium transition-colors ${
                  catalogOpen
                    ? "bg-[#10b981] text-white"
                    : "text-[#f0f1e6]/85 hover:bg-white/10 hover:text-white"
                }`}
                aria-pressed={catalogOpen}
                onClick={() => {
                  if (!catalogOpen && document.pointerLockElement) document.exitPointerLock();
                  onToggleCatalog();
                }}
              >
                Catalog
              </button>
            )}
            <button
              type="button"
              className="flex h-7 w-7 items-center justify-center rounded-full text-[#f0f1e6]/80 transition hover:bg-white/10 hover:text-white"
              aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
              onClick={toggleFullscreen}
            >
              <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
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
            <button
              type="button"
              className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                menuOpen ? "bg-white/15 text-white" : "text-[#f0f1e6]/80 hover:bg-white/10 hover:text-white"
              }`}
              aria-label="Walkthrough settings"
              aria-pressed={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="2.6" stroke="currentColor" strokeWidth="1.3" />
                <path
                  d="M10 2.4v2.1M10 15.5v2.1M17.6 10h-2.1M4.5 10H2.4M15.4 4.6l-1.5 1.5M6.1 13.9l-1.5 1.5M15.4 15.4l-1.5-1.5M6.1 6.1 4.6 4.6"
                  stroke="currentColor"
                  strokeWidth="1.3"
                  strokeLinecap="round"
                />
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
              ? "Move mouse to look · WASD to walk · Right-click for cursor"
              : "Left-click to walk · Right-click for cursor · Click furniture to edit"}
          </p>

          {hoverTag && !locked && (
            <div
              className="pointer-events-none absolute z-30 rounded-full border border-white/15 bg-[#111713]/90 px-2.5 py-1 font-body text-[10.5px] text-[#f0f1e6] shadow-md backdrop-blur"
              style={{ left: hoverTag.x, top: hoverTag.y }}
            >
              {hoverTag.label}
            </div>
          )}

          {(() => {
            const selected = (livePlacements ?? []).find((entry) => entry.selected);
            if (!selected || (!onRotatePlacement && !onSwapPlacement && !onRemovePlacement)) return null;
            return (
              <div
                ref={quickBarRef}
                style={{ display: "none", left: 0, top: 0 }}
                className="absolute z-30 items-center gap-1 rounded-full border border-white/15 bg-[#111713]/92 px-2 py-1 text-[#f0f1e6] shadow-lg backdrop-blur"
                onPointerDown={(e) => e.stopPropagation()}
              >
                {onRotatePlacement && (
                  <>
                    <button
                      type="button"
                      onClick={() => onRotatePlacement(selected.id, -15)}
                      className="rounded-full px-2 py-1 font-body text-[10.5px] transition hover:bg-white/10"
                      title="Rotate -15°"
                    >
                      -15°
                    </button>
                    <button
                      type="button"
                      onClick={() => onRotatePlacement(selected.id, 15)}
                      className="rounded-full px-2 py-1 font-body text-[10.5px] transition hover:bg-white/10"
                      title="Rotate +15°"
                    >
                      +15°
                    </button>
                  </>
                )}
                {onSwapPlacement && (
                  <button
                    type="button"
                    onClick={() => onSwapPlacement(selected.id)}
                    className="rounded-full px-2.5 py-1 font-body text-[10.5px] text-[#a8cebc] transition hover:bg-white/10"
                  >
                    Swap
                  </button>
                )}
                {onRemovePlacement && (
                  <button
                    type="button"
                    onClick={() => onRemovePlacement(selected.id)}
                    className="rounded-full px-2 py-1 font-body text-[10.5px] text-red-300 transition hover:bg-red-500/20"
                    aria-label="Remove item"
                    title="Remove item"
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })()}

          {hasCatalog && !catalogOpen && onToggleCatalog && (
            <button
              type="button"
              onClick={() => {
                if (document.pointerLockElement) document.exitPointerLock();
                onToggleCatalog();
              }}
              aria-label="Open catalog"
              title="Open catalog"
              style={{
                backgroundColor: "rgba(255, 255, 255, 0.72)",
                backdropFilter: "blur(20px) saturate(160%)",
                WebkitBackdropFilter: "blur(20px) saturate(160%)",
                border: "1px solid rgba(255, 255, 255, 0.55)",
                borderRight: "none",
              }}
              className="absolute right-0 top-1/2 z-20 flex h-12 w-6 -translate-y-1/2 items-center justify-center rounded-l-xl text-[#111827] shadow-lg transition hover:bg-white/90"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" aria-hidden="true">
                <path d="M12.5 5l-5 5 5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}

          {hasCatalog && drawerContent && (
            <div
              style={{
                width: "min(296px, 86vw)",
                backgroundColor: "rgba(255, 255, 255, 0.72)",
                backdropFilter: "blur(20px) saturate(160%)",
                WebkitBackdropFilter: "blur(20px) saturate(160%)",
                color: "#111827",
                borderRadius: 16,
                border: "1px solid rgba(255, 255, 255, 0.55)",
                boxShadow: "0 18px 45px rgba(0, 0, 0, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.65)",
                transform: catalogOpen ? "translateX(0)" : "translateX(calc(100% + 24px))",
                opacity: catalogOpen ? 1 : 0,
                pointerEvents: catalogOpen ? "auto" : "none",
              }}
              className="absolute bottom-3 right-3 top-14 z-30 transition-all duration-200 ease-out"
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              {catalogOpen && onToggleCatalog && (
                <button
                  type="button"
                  onClick={onToggleCatalog}
                  aria-label="Fold catalog"
                  title="Fold catalog"
                  style={{
                    backgroundColor: "rgba(255, 255, 255, 0.72)",
                    backdropFilter: "blur(20px) saturate(160%)",
                    WebkitBackdropFilter: "blur(20px) saturate(160%)",
                    border: "1px solid rgba(255, 255, 255, 0.55)",
                    borderRight: "none",
                  }}
                  className="absolute -left-6 top-1/2 flex h-12 w-6 -translate-y-1/2 items-center justify-center rounded-l-xl text-[#111827] shadow-md transition hover:bg-white/90"
                >
                  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" aria-hidden="true">
                    <path d="M7.5 5l5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
              {drawerContent}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default DeliveredWorld;
