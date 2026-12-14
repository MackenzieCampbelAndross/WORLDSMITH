// Procedural PBR library for the world: tileable data textures (colour, normal, roughness) built from
// seeded value noise, and the shared material palette. Built as a generator so the async world
// build can yield between textures.
import * as THREE from "three";
import { rng } from "./shapes";

type RGB = [number, number, number];

/** Tileable 2D value noise with cx × cy lattice cells (anisotropic when they differ), smoothstep-interpolated. */
function* valueNoise(size: number, cx: number, cy: number, rand: () => number, out: Float32Array, weight: number): Gen<void> {
  const lat = new Float32Array(cx * cy);
  for (let i = 0; i < lat.length; i++) lat[i] = rand();
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cy;
    const y0 = Math.floor(fy);
    let ty = fy - y0;
    ty = ty * ty * (3 - 2 * ty);
    const r0 = (y0 % cy) * cx;
    const r1 = ((y0 + 1) % cy) * cx;
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cx;
      const x0 = Math.floor(fx);
      let tx = fx - x0;
      tx = tx * tx * (3 - 2 * tx);
      const c0 = x0 % cx;
      const c1 = (x0 + 1) % cx;
      const a = lat[r0 + c0] + (lat[r0 + c1] - lat[r0 + c0]) * tx;
      const b = lat[r1 + c0] + (lat[r1 + c1] - lat[r1 + c0]) * tx;
      out[y * size + x] += (a + (b - a) * ty) * weight;
    }
    if ((y & 63) === 63) yield;
  }
}

/** Fractal noise in ~[0, 1]; `cy` defaults to `cx` (isotropic). */
function* fbm(size: number, cx: number, octaves: number, rand: () => number, cy = cx): Gen<Float32Array> {
  const out = new Float32Array(size * size);
  let w = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    yield* valueNoise(size, cx << o, cy << o, rand, out, w);
    total += w;
    w *= 0.5;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

type Gen<T> = Generator<void, T>;

const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

function dataTex(size: number, data: Uint8Array, srgb: boolean, aniso = 4): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

/** Colour map: per-pixel tint (0..1 floats per channel). */
function* colorTex(size: number, f: (i: number, x: number, y: number) => RGB, aniso = 4): Gen<THREE.DataTexture> {
  const d = new Uint8Array(size * size * 4);
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i++) {
      const [r, g, b] = f(i, x, y);
      d[i * 4] = clamp255(r * 255);
      d[i * 4 + 1] = clamp255(g * 255);
      d[i * 4 + 2] = clamp255(b * 255);
      d[i * 4 + 3] = 255;
      if (x === size - 1 && (y & 31) === 31) yield;
    }
  return dataTex(size, d, true, aniso);
}

/** Tangent-space normal map from a tileable height field. */
function* normalTex(size: number, h: Float32Array, strength: number): Gen<THREE.DataTexture> {
  const d = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yu = ((y + 1) % size) * size;
    const yd = ((y - 1 + size) % size) * size;
    for (let x = 0; x < size; x++) {
      const xr = (x + 1) % size;
      const xl = (x - 1 + size) % size;
      const dx = (h[y * size + xr] - h[y * size + xl]) * strength;
      const dy = (h[yu + x] - h[yd + x]) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * size + x) * 4;
      d[i] = (-dx * inv * 0.5 + 0.5) * 255;
      d[i + 1] = (-dy * inv * 0.5 + 0.5) * 255;
      d[i + 2] = (inv * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
    if ((y & 63) === 63) yield;
  }
  return dataTex(size, d, false);
}

/** Roughness map (green channel). */
function roughTex(size: number, f: (i: number) => number) {
  const d = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = clamp255(f(i) * 255);
    d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v;
    d[i * 4 + 3] = 255;
  }
  return dataTex(size, d, false);
}

function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  draw(cv.getContext("2d")!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

// ---------------------------------------------------------------------------------------------

export type Materials = ReturnType<typeof palette>;

/**
 * Finishes the clay hand-off keeps (userData.clayKeep): the brick layer draws its frames, glass, slabs and timber in
 * colour through the flatten, so the clay world shows these in colour too and the openings never blink empty.
 */
const FINISH_KEPT = ["frameDark", "glass", "glassClear", "floorStone", "floorWood", "floorTile", "travertine", "oak", "walnut", "cedar", "fascia"] as const;

function palette(lite: boolean, T: Record<string, THREE.Texture>, own: (m: THREE.Material) => void) {
  const std = (o: THREE.MeshStandardMaterialParameters) => {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, ...o });
    own(m);
    return m;
  };
  // Glass skips point lights: at roughness 0.03 the tour's fixtureless fill light glints in every pane like a second sun.
  const unlitByPoints = <M extends THREE.Material>(m: M): M => {
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_begin>",
        THREE.ShaderChunk.lights_fragment_begin.replace("#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )", "#if 0"),
      );
    };
    m.customProgramCacheKey = () => "glass";
    return m;
  };
  // Upholstery: a velvet-like sheen on desktop; lite keeps the cheaper standard shader.
  const cloth = (color: number, sheen: number, rough = 0.92, side: THREE.Side = THREE.FrontSide) => {
    const base = { color, map: T.weave, normalMap: T.weaveN, normalScale: new THREE.Vector2(0.45, 0.45), roughness: rough, side };
    if (lite) return std(base);
    const m = new THREE.MeshPhysicalMaterial({ ...base, metalness: 0, sheen: 1, sheenRoughness: 0.75, sheenColor: new THREE.Color(sheen) });
    own(m);
    return m;
  };
  const wood = (color: number, rough: number) =>
    std({ color, map: T.grain, normalMap: T.grainN, normalScale: new THREE.Vector2(0.35, 0.35), roughness: rough });

  return {
    // ---- architecture
    plasterExt: std({ color: 0xece5d8, map: T.plaster, normalMap: T.plasterN, normalScale: new THREE.Vector2(0.25, 0.25), roughness: 0.94 }),
    wallInt: std({ color: 0xf1ece2, map: T.plaster, normalMap: T.plasterN, normalScale: new THREE.Vector2(0.06, 0.06), roughness: 0.95 }),
    paint: std({ color: 0xf3efe6, roughness: 0.55 }), // satin trim: skirting, architraves, wall caps
    ceiling: std({ color: 0xf6f3ec, map: T.plaster, roughness: 0.97 }),
    plasterGrey: std({ color: 0xd8d6cf, map: T.plaster, normalMap: T.plasterN, normalScale: new THREE.Vector2(0.5, 0.5), roughness: 0.92 }),
    travertine: std({ color: 0xffffff, map: T.trav, normalMap: T.travN, normalScale: new THREE.Vector2(0.55, 0.55), roughness: 0.62 }),
    floorStone: std({ color: 0xffffff, map: T.trav, normalMap: T.travN, normalScale: new THREE.Vector2(0.4, 0.4), roughnessMap: T.travR, roughness: 1, envMapIntensity: 1.2 }),
    floorWood: std({ color: 0xffffff, map: T.oak, normalMap: T.oakN, normalScale: new THREE.Vector2(0.5, 0.5), roughnessMap: T.oakR, roughness: 1 }),
    floorTile: std({ color: 0xffffff, map: T.tile, normalMap: T.tileN, normalScale: new THREE.Vector2(0.5, 0.5), roughnessMap: T.tileR, roughness: 1 }),
    stone: std({ color: 0x55534e, map: T.clad, normalMap: T.cladN, normalScale: new THREE.Vector2(1, 1), roughness: 0.88 }),
    roof: std({ color: 0xe8e3d8, map: T.plaster, roughness: 0.9 }),
    fascia: std({ color: 0xf1ede4, map: T.plaster, roughness: 0.7 }),
    kerb: std({ color: 0xb2aea4, map: T.plaster, normalMap: T.plasterN, roughness: 0.95 }),
    paving: std({ color: 0xffffff, map: T.pave, normalMap: T.paveN, roughness: 0.88 }),
    asphalt: std({ color: 0xffffff, map: T.asphalt, roughness: 0.94 }),
    lawn: std({ color: 0xffffff, map: T.lawn, roughness: 1 }),
    // ---- joinery and metals (interiors have little environment light: metals stay half-metallic)
    oak: wood(0xbd9a74, 0.55),
    walnut: wood(0x6e4c35, 0.5),
    cedar: wood(0xb47e55, 0.7),
    painted: std({ color: 0x5b7564, roughness: 0.5 }), // sage joinery
    frameDark: std({ color: 0x2a2b2a, roughness: 0.42, metalness: 0.45 }),
    metal: std({ color: 0xb9bcb8, roughness: 0.35, metalness: 0.55 }),
    steel: std({ color: 0xb4b9b3, roughness: 0.45, metalness: 0.15 }),
    brass: std({ color: 0xd2ad6c, roughness: 0.3, metalness: 0.65 }),
    black: std({ color: 0x1d1e1d, roughness: 0.55 }),
    glass: unlitByPoints(std({ color: 0xa9c6d2, roughness: 0.03, metalness: 0.3, transparent: true, opacity: 0.22, envMapIntensity: 2.4, depthWrite: false })),
    glassClear: unlitByPoints(std({ color: 0xdbeef0, roughness: 0.03, metalness: 0.1, transparent: true, opacity: 0.16, envMapIntensity: 2.6, depthWrite: false })),
    mirror: std({ color: 0xcfd6d6, roughness: 0.05, metalness: 0.85, envMapIntensity: 1.6 }),
    // ---- soft furnishings
    sofa: cloth(0x8d9180, 0xc9cbb8),
    oatmeal: cloth(0xd7cdb9, 0xf2ead8),
    linen: cloth(0xeeeae1, 0xffffff, 0.95),
    sand: cloth(0xc8b597, 0xe8d8ba),
    rust: cloth(0xa46548, 0xd8a080),
    clay: cloth(0xb6805f, 0xe0b090),
    sage: cloth(0x79856d, 0xb8c4a8),
    drape: cloth(0xe6dccb, 0xfff6e6, 0.95, THREE.DoubleSide),
    leather: std({ color: 0x8a5634, roughness: 0.5, normalMap: T.weaveN, normalScale: new THREE.Vector2(0.15, 0.15) }),
    rug: std({ color: 0xffffff, map: T.rug, roughness: 1 }),
    // ---- ceramics and stone surfaces
    porcelain: std({ color: 0xf6f4ee, roughness: 0.12, envMapIntensity: 1.6 }),
    ceramic: std({ color: 0xe9e2d5, roughness: 0.4 }),
    clayPot: std({ color: 0xb4805e, roughness: 0.85, map: T.plaster }),
    stonePot: std({ color: 0x8d8a82, roughness: 0.9, map: T.plaster, normalMap: T.plasterN }),
    counter: std({ color: 0xffffff, map: T.quartz, roughness: 0.22, envMapIntensity: 1.4 }),
    // ---- vegetation (vertex-coloured; wind added in plants.ts)
    bark: std({ color: 0x6b5a48, map: T.bark, normalMap: T.barkN, normalScale: new THREE.Vector2(1.2, 1.2), roughness: 1 }),
    leafCore: std({ vertexColors: true, roughness: 0.9 }),
    leaves: std({ vertexColors: true, map: T.leaf, alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.82 }),
    fronds: std({ vertexColors: true, map: T.frond, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.8 }),
    plantLeaf: std({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.55 }),
    soil: std({ color: 0x3a2e24, roughness: 1 }),
    // ---- light and accents
    lampWarm: std({ color: 0xfff1d0, emissive: 0xffd99e, emissiveIntensity: 2.4, roughness: 1 }),
    shade: std({ color: 0xf4ead6, emissive: 0xffd8a0, emissiveIntensity: 0.55, roughness: 0.9, side: THREE.DoubleSide }),
    art1: std({ color: 0x87a596, roughness: 0.9 }),
    art2: std({ color: 0xc08a5c, roughness: 0.9 }),
    art3: std({ color: 0x2e4638, roughness: 0.9 }),
    paper: std({ color: 0xe9e3d6, roughness: 0.9 }),
    // ---- street
    carBlack: std({ color: 0x14181c, roughness: 0.08, metalness: 0.9, envMapIntensity: 2.6 }),
    carWhite: std({ color: 0xeae8e1, roughness: 0.1, metalness: 0.85, envMapIntensity: 2.6 }),
    carSilver: std({ color: 0x9aa2a6, roughness: 0.12, metalness: 0.92, envMapIntensity: 2.4 }),
    tire: std({ color: 0x101010, roughness: 0.95 }),
    rim: std({ color: 0xcdd2d2, roughness: 0.15, metalness: 0.95 }),
    headlight: std({ color: 0xffffff, emissive: 0xfff6da, emissiveIntensity: 1.4 }),
    taillight: std({ color: 0x5a0f0f, emissive: 0xff2a1a, emissiveIntensity: 1.2 }),
  };
}

/**
 * Builds every texture (yielding after each) and the palette. Textures are half size on lite.
 * The caller owns disposal through the returned lists.
 */
export function* materialSteps(lite: boolean): Generator<void, { M: Materials; textures: THREE.Texture[]; materials: THREE.Material[] }> {
  const rand = rng(918273);
  const S = (n: number) => (lite ? n >> 1 : n);
  const T: Record<string, THREE.Texture> = {};

  // Plaster: soft mottling with a fine trowel grain. Tile ≈ 2.5 m (uv 0.4).
  {
    const s = S(256);
    const lo = yield* fbm(s, 4, 4, rand);
    const hi = yield* fbm(s, 32, 3, rand);
    T.plaster = yield* colorTex(s, (i) => {
      const v = 0.93 + 0.05 * lo[i] + 0.025 * hi[i];
      return [v, v, v * 0.995];
    });
    const h = new Float32Array(s * s);
    for (let i = 0; i < h.length; i++) h[i] = hi[i]; // fine trowel grain only: broad lumps read as bad plastering
    T.plasterN = yield* normalTex(s, h, 1.6);
  }
  yield;

  // Travertine: 1.2 × 0.6 m slabs (2 × 4 per 2.4 m tile), banded vein, pores, per-slab tone, 2 mm joints.
  {
    const s = S(512);
    const band = yield* fbm(s, 2, 5, rand, 12); // stretched along the slab length (x)
    const fine = yield* fbm(s, 64, 2, rand);
    const tone = Array.from({ length: 8 }, () => 0.94 + rand() * 0.08);
    const h = new Float32Array(s * s);
    const rough = new Float32Array(s * s);
    const joint = Math.max(1, Math.round(s / 512));
    T.trav = yield* colorTex(s, (i, x, y) => {
      const col = Math.floor((x / s) * 2);
      const row = Math.floor((y / s) * 4);
      const inJoint = x % (s / 2) < joint || y % (s / 4) < joint;
      const v = band[i];
      const vein = Math.abs(Math.sin(v * 18 + y * 0.02));
      const pore = fine[i] > 0.8 ? 0.95 : 1;
      const t = tone[row * 2 + col] * (0.95 + 0.07 * vein) * pore;
      h[i] = inJoint ? 0 : 0.6 + 0.4 * (pore < 1 ? 0.3 : 1);
      rough[i] = inJoint ? 0.95 : 0.34 + 0.12 * fine[i] + (pore < 1 ? 0.3 : 0);
      if (inJoint) return [0.7, 0.67, 0.62];
      return [0.89 * t, 0.84 * t, 0.75 * t];
    }, 8);
    T.travN = yield* normalTex(s, h, 3);
    T.travR = roughTex(s, (i) => rough[i]);
  }
  yield;

  // Oak planks: 0.2 m wide boards of random length across a 2 m tile, grain along the board.
  {
    const s = S(1024);
    const grain = yield* fbm(s, 2, 5, rand, 48); // long grain along x
    const fleck = yield* fbm(s, 128, 1, rand);
    const boards = 10;
    const bw = s / boards;
    const ends: number[][] = [];
    const tones: number[][] = [];
    const shift: number[] = [];
    for (let b = 0; b < boards; b++) {
      shift.push(rand());
      const cuts = [0];
      let at = rand() * 0.5;
      while (at < 1) {
        cuts.push(at);
        at += 0.4 + rand() * 0.55;
      }
      ends.push(cuts);
      tones.push(cuts.map(() => 0.86 + rand() * 0.2));
    }
    const h = new Float32Array(s * s);
    const rough = new Float32Array(s * s);
    T.oak = yield* colorTex(s, (i, x, y) => {
      const b = Math.floor(y / bw);
      const u = (x / s + shift[b]) % 1; // per-board shift: butt joints never line up, the tile wraps cleanly
      const cuts = ends[b];
      let k = 0;
      while (k + 1 < cuts.length && u >= cuts[k + 1]) k++;
      const seamY = y % bw < 1.2;
      const seamX = cuts.some((cx) => Math.abs(u - cx) * s < 1);
      const lines = 0.5 + 0.5 * Math.sin(grain[i] * 40 + b * 2.3);
      const t = tones[b][k] * (0.88 + 0.12 * lines) * (0.97 + 0.06 * fleck[i]);
      const seam = seamY || seamX;
      h[i] = seam ? 0 : 0.8 + 0.2 * lines;
      rough[i] = seam ? 0.9 : 0.42 + 0.14 * lines + 0.08 * fleck[i];
      if (seam) return [0.3, 0.22, 0.15];
      return [0.74 * t, 0.56 * t, 0.39 * t];
    }, 8);
    T.oakN = yield* normalTex(s, h, 2.4);
    T.oakR = roughTex(s, (i) => rough[i]);
  }
  yield;

  // Porcelain: 0.6 m warm-grey tiles, faint cement cloud, 2 mm joints. Tile = 1.2 m.
  {
    const s = S(512);
    const cloud = yield* fbm(s, 6, 5, rand);
    const tone = Array.from({ length: 4 }, () => 0.96 + rand() * 0.06);
    const h = new Float32Array(s * s);
    const rough = new Float32Array(s * s);
    T.tile = yield* colorTex(s, (i, x, y) => {
      const j = x % (s / 2) < 2 || y % (s / 2) < 2;
      const t = tone[Math.floor((y / s) * 2) * 2 + Math.floor((x / s) * 2)] * (0.93 + 0.1 * cloud[i]);
      h[i] = j ? 0 : 1;
      rough[i] = j ? 0.95 : 0.42 + 0.12 * cloud[i];
      if (j) return [0.62, 0.6, 0.57];
      return [0.76 * t, 0.74 * t, 0.7 * t];
    }, 8);
    T.tileN = yield* normalTex(s, h, 3);
    T.tileR = roughTex(s, (i) => rough[i]);
  }
  yield;

  // Furniture grain (luminance, tinted by material colour). Tile = 1 m.
  {
    const s = S(512);
    const g = yield* fbm(s, 2, 5, rand, 40);
    const h = new Float32Array(s * s);
    T.grain = yield* colorTex(s, (i) => {
      const l = 0.5 + 0.5 * Math.sin(g[i] * 26);
      h[i] = l;
      const v = 0.9 + 0.1 * l;
      return [v, v, v];
    });
    T.grainN = yield* normalTex(s, h, 0.8);
  }
  yield;

  // Woven fabric: a fine basket weave (normal) and heathered tone. Tile = 0.25 m.
  {
    const s = S(256);
    const n = yield* fbm(s, 16, 3, rand);
    const h = new Float32Array(s * s);
    const p = s / 32;
    T.weave = yield* colorTex(s, (i, x, y) => {
      const cx = Math.floor(x / p);
      const cy = Math.floor(y / p);
      const warp = (cx + cy) % 2 === 0;
      const fx = (x % p) / p;
      const fy = (y % p) / p;
      h[i] = warp ? Math.sin(fy * Math.PI) : Math.sin(fx * Math.PI);
      const v = 0.86 + 0.1 * n[i] + 0.05 * h[i];
      return [v, v, v];
    });
    T.weaveN = yield* normalTex(s, h, 1.6);
  }
  yield;

  // Bark: vertical furrows.
  {
    const s = S(256);
    const n = yield* fbm(s, 3, 4, rand, 24); // furrows run along u (the tube length)
    const h = new Float32Array(s * s);
    T.bark = yield* colorTex(s, (i) => {
      const v = Math.abs(Math.sin(n[i] * 26));
      h[i] = v;
      const l = 0.6 + 0.4 * v;
      return [l, l * 0.96, l * 0.9];
    });
    T.barkN = yield* normalTex(s, h, 5);
  }
  yield;

  // Dark split-face stone for the gate piers and entrance panels.
  {
    const s = S(256);
    const n = yield* fbm(s, 8, 4, rand);
    const rows = 6;
    const tone: number[] = [];
    for (let k = 0; k < 64; k++) tone.push(0.75 + rand() * 0.4);
    const h = new Float32Array(s * s);
    T.clad = yield* colorTex(s, (i, x, y) => {
      const r = Math.floor((y / s) * rows);
      const off = (r * 0.37 * s) % s;
      const bx = Math.floor((((x + off) % s) / s) * 3);
      const j = y % (s / rows) < 2 || ((x + off) % (s / 3)) < 2;
      h[i] = j ? 0 : 0.5 + 0.5 * n[i];
      const t = tone[r * 3 + bx] * (0.85 + 0.3 * n[i]);
      return j ? [0.3, 0.3, 0.3] : [t, t, t * 0.97];
    });
    T.cladN = yield* normalTex(s, h, 3);
  }
  yield;

  // Sandstone pavers: 0.6 m squares. Tile = 1.2 m.
  {
    const s = S(256);
    const n = yield* fbm(s, 8, 4, rand);
    const tone = Array.from({ length: 4 }, () => 0.92 + rand() * 0.1);
    const h = new Float32Array(s * s);
    T.pave = yield* colorTex(s, (i, x, y) => {
      const j = x % (s / 2) < 3 || y % (s / 2) < 3;
      h[i] = j ? 0 : 0.7 + 0.3 * n[i];
      const t = tone[Math.floor((y / s) * 2) * 2 + Math.floor((x / s) * 2)] * (0.9 + 0.14 * n[i]);
      return j ? [0.42, 0.4, 0.36] : [0.76 * t, 0.71 * t, 0.62 * t];
    });
    T.paveN = yield* normalTex(s, h, 3);
  }
  yield;

  // Asphalt and lawn ground.
  {
    const s = S(256);
    const n = yield* fbm(s, 16, 4, rand);
    T.asphalt = yield* colorTex(s, (i) => {
      const v = 0.2 + 0.07 * n[i] + (rand() < 0.04 ? 0.08 : 0);
      return [v, v, v * 1.04];
    });
    const l = S(512);
    const big = yield* fbm(l, 4, 4, rand);
    const fine = yield* fbm(l, 96, 2, rand);
    // Golden-hour lawn: olive-green, desaturated, with dry straw flecks.
    T.lawn = yield* colorTex(l, (i) => {
      const k = 0.82 + 0.2 * big[i] + 0.16 * (fine[i] - 0.5);
      const dry = fine[i] > 0.72 ? 0.08 : 0;
      return [(0.4 + dry) * k, (0.46 + dry * 0.5) * k, 0.25 * k];
    });
  }
  yield;

  // Quartz worktop and rug.
  {
    const s = S(256);
    const n = yield* fbm(s, 4, 5, rand);
    T.quartz = yield* colorTex(s, (i) => {
      const vein = Math.pow(1 - Math.abs(Math.sin(n[i] * 22)), 12) * 0.12;
      const v = 0.88 - vein;
      return [v, v * 0.985, v * 0.96];
    });
    const r = S(256);
    const rn = yield* fbm(r, 64, 2, rand);
    T.rug = yield* colorTex(r, (i, x, y) => {
      const u = x / r;
      const w = y / r;
      const edge = Math.min(u, w, 1 - u, 1 - w);
      const border = edge < 0.06 ? 0.82 : edge < 0.075 ? 0.95 : 1;
      const stripe = edge > 0.12 && Math.floor(w * 18) % 3 === 0 ? 0.95 : 1;
      const v = (0.9 + 0.08 * rn[i]) * border * stripe;
      return [0.8 * v, 0.74 * v, 0.64 * v];
    });
    T.rug.wrapS = T.rug.wrapT = THREE.ClampToEdgeWrapping;
  }
  yield;

  // Leaf cards: a cluster of small leaves with alpha. White-ish so vertex colour sets the hue.
  {
    const s = S(256);
    const lr = rng(4411);
    T.leaf = canvasTex(s, s, (c) => {
      c.clearRect(0, 0, s, s);
      for (let k = 0; k < 70; k++) {
        const a = lr() * Math.PI * 2;
        const d = Math.sqrt(lr()) * s * 0.36;
        const x = s / 2 + Math.cos(a) * d;
        const y = s / 2 + Math.sin(a) * d;
        const len = s * (0.07 + lr() * 0.05);
        const v = 150 + lr() * 105;
        c.fillStyle = `rgb(${v * 0.92},${v},${v * 0.82})`;
        c.save();
        c.translate(x, y);
        c.rotate(a + (lr() - 0.5) * 1.4);
        c.beginPath();
        c.ellipse(0, 0, len, len * 0.42, 0, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = "rgba(60,70,40,0.25)";
        c.fillRect(-len, -0.6, len * 2, 1.2);
        c.restore();
      }
    });
    T.leaf.generateMipmaps = true;
    // Palm frond strip: a rib with paired leaflets, tip at the top.
    const fw = S(128);
    const fh = S(512);
    T.frond = canvasTex(fw, fh, (c) => {
      c.clearRect(0, 0, fw, fh);
      c.strokeStyle = "rgb(200,205,170)";
      c.lineWidth = fw * 0.04;
      c.beginPath();
      c.moveTo(fw / 2, fh);
      c.lineTo(fw / 2, 0);
      c.stroke();
      for (let y = fh * 0.04; y < fh * 0.97; y += fh * 0.022) {
        const t = y / fh;
        const len = fw * 0.48 * Math.sin(Math.min(1, (1 - t) * 1.15) * Math.PI * 0.95 + 0.1);
        for (const side of [-1, 1]) {
          const v = 190 + lr() * 60;
          c.strokeStyle = `rgb(${v * 0.9},${v},${v * 0.78})`;
          c.lineWidth = fw * 0.05;
          c.beginPath();
          c.moveTo(fw / 2, y);
          c.quadraticCurveTo(fw / 2 + side * len * 0.6, y - fh * 0.01, fw / 2 + side * len, y - fh * 0.045);
          c.stroke();
        }
      }
    });
  }
  yield;

  const textures = Object.values(T);
  const materials: THREE.Material[] = [];
  const M = palette(lite, T, (m) => materials.push(m));
  for (const k of FINISH_KEPT) M[k].userData.clayKeep = true;
  return { M, textures, materials };
}
