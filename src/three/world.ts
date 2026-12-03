import * as THREE from "three";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { createKit, type Kit } from "./kit";
import { materialSteps, type Materials } from "./materials";
import { createFurniture, FLOOR, WALL_H } from "./furniture";
import { furnish } from "./interior";
import { bladeGeometry, createPlants, SPECIES, windify, type Wind } from "./plants";
import { lathe, rbox, rng, spline } from "./shapes";

export interface RoomDef {
  id: string;
  label: string;
  anchor: [number, number];
  view: { pos: [number, number, number]; target: [number, number, number] };
}

export interface World {
  root: THREE.Group;
  roofGroup: THREE.Group;
  colliders: THREE.Box3[];
  rooms: RoomDef[];
  avatar: { group: THREE.Group; setWalk: (v: number) => void };
  floorAt: (x: number, z: number) => number;
  update: (dt: number) => void;
  dispose: () => void;
}

export interface BuildOptions {
  /** Mobile: no lawn blades, clouds or traffic; fewer leaf cards and segments; standard cloth. */
  lite?: boolean;
}

const T_EXT = 0.28;
const T_INT = 0.16;

export const ROOMS: RoomDef[] = [
  { id: "living", label: "Living Room", anchor: [-3.6, -5.6], view: { pos: [-2.4, 2.6, -3.0], target: [-4.8, 1.2, -6.4] } },
  { id: "dining", label: "Dining Area", anchor: [-3.2, 2.6], view: { pos: [-2.6, 2.5, 0.4], target: [-4.9, 1.2, 2.9] } },
  { id: "kitchen", label: "Kitchen", anchor: [-3.2, 5.6], view: { pos: [-2.4, 2.4, 4.4], target: [-3.9, 1.2, 7.6] } },
  { id: "utility", label: "Utility", anchor: [-5.4, 6.6], view: { pos: [-4.5, 2.2, 5.6], target: [-5.9, 1.2, 8.0] } },
  { id: "foyer", label: "Foyer", anchor: [0, -7.0], view: { pos: [0, 2.6, -9.6], target: [0, 1.4, -6.4] } },
  { id: "hall", label: "Hall", anchor: [0, -3.4], view: { pos: [-1.2, 2.8, -6.0], target: [0.8, 1.3, -2.2] } },
  { id: "passage", label: "Passage", anchor: [0, 4.6], view: { pos: [-1.2, 2.4, 1.8], target: [0.4, 1.3, 6.6] } },
  { id: "master", label: "Master Bedroom", anchor: [3.0, -5.0], view: { pos: [2.6, 2.6, -3.6], target: [5.0, 1.2, -6.4] } },
  { id: "masterbath", label: "Master Bathroom", anchor: [4.2, -1.4], view: { pos: [2.4, 2.3, -3.3], target: [4.8, 1.1, -1.0] } },
  { id: "bed3", label: "Bedroom 3", anchor: [3.2, 1.0], view: { pos: [2.4, 2.3, -0.9], target: [5.2, 1.2, 2.0] } },
  { id: "bed2", label: "Bedroom 2", anchor: [3.4, 5.2], view: { pos: [2.6, 2.3, 3.7], target: [5.2, 1.2, 6.8] } },
  { id: "porch", label: "Front Porch", anchor: [0, -10.0], view: { pos: [0, 3.0, -14.2], target: [0, 1.5, -9.4] } },
];

export const DEFAULT_VIEWS = {
  overview: { pos: new THREE.Vector3(26, 16, -30), target: new THREE.Vector3(0, 2.0, -1.0) },
  dollhouse: { pos: new THREE.Vector3(10.5, 19, -13.5), target: new THREE.Vector3(0, 0.8, 0.5) },
};

export const SPAWN: [number, number] = [0, -10.2];
export const SUN_DIRECTION = new THREE.Vector3().setFromSpherical(
  new THREE.Spherical(1, THREE.MathUtils.degToRad(90 - 11), THREE.MathUtils.degToRad(138))
);

type Opening = { a: number; b: number; sill?: number; head?: number };

/** Lawn shader: large-scale tonal drift and faint mowing stripes inside the plot, from world position. */
function lawnShader(mat: THREE.Material) {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = "varying vec3 vLawnW;\n" + shader.vertexShader.replace(
      "#include <worldpos_vertex>",
      "#include <worldpos_vertex>\nvLawnW = (modelMatrix * vec4(transformed, 1.0)).xyz;",
    );
    shader.fragmentShader = `varying vec3 vLawnW;
      float lawnHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float lawnNoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(lawnHash(i), lawnHash(i + vec2(1, 0)), f.x), mix(lawnHash(i + vec2(0, 1)), lawnHash(i + vec2(1, 1)), f.x), f.y);
      }\n` + shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      {
        float n = lawnNoise(vLawnW.xz * 0.07) * 0.6 + lawnNoise(vLawnW.xz * 0.29 + 7.0) * 0.4;
        diffuseColor.rgb *= mix(0.86, 1.1, n);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.14, 1.05, 0.8), smoothstep(0.6, 0.95, n) * 0.5);
        float plot = step(abs(vLawnW.x), 11.0) * step(-13.9, vLawnW.z) * step(vLawnW.z, 12.3);
        diffuseColor.rgb *= 1.0 + plot * 0.035 * sign(sin(vLawnW.x * 2.6));
      }`,
    );
  };
  mat.customProgramCacheKey = () => "lawn";
}

/**
 * The whole world as a generator: it yields between chunks (a number = progress 0..1), so the sync
 * build runs it straight through and the async build spreads it over idle tasks. If it is abandoned
 * part-way (gen.return()), everything created so far is disposed.
 */
function* worldSteps(lite: boolean): Generator<number | void, World> {
  const root = new THREE.Group();
  const roofGroup = new THREE.Group();
  const house = new THREE.Group();
  root.add(roofGroup, house);
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const own = (x: THREE.Material | THREE.Texture) => ((x as THREE.Texture).isTexture ? textures.push(x as THREE.Texture) : materials.push(x as THREE.Material));
  let finished = false;
  let kit: Kit | null = null;

  try {
    // ---------------------------------------------------------------- materials
    const lib = yield* materialSteps(lite);
    const M: Materials = lib.M;
    textures.push(...lib.textures);
    materials.push(...lib.materials);
    yield 0.3;

    const WIND_DIR = new THREE.Vector2(0.82, 0.57).normalize();
    const wind: Wind = { uTime: { value: 0 }, uWindDir: { value: WIND_DIR } };
    windify(M.leaves, wind, 0.07);
    windify(M.leafCore, wind, 0.05);
    windify(M.fronds, wind, 0.12);
    lawnShader(M.lawn);

    const k = (kit = createKit({ lite, house, outside: root, roof: roofGroup }));
    const { put } = k;
    const F = createFurniture(k, M);
    const P = createPlants(k, M);

    /** Non-merged mesh (moving parts: cars, avatar). */
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D) => {
      geometries.push(g);
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      o.receiveShadow = true;
      parent.add(o);
      return o;
    };

    // ============================================================ SHELL
    const PLASTER_UV = 0.4;
    /** Axis-aligned wall run: plaster segments, a rounded coping, skirting, framed and silled openings. */
    const wall = function* (horizontal: boolean, fixed: number, from: number, to: number, openings: Opening[], material: THREE.Material, t = T_EXT) {
      const ext = t === T_EXT;
      const out = Math.sign(fixed) || 1; // exterior side of a perimeter wall
      const place = (along: number, across: number, y: number): [number, number, number] => (horizontal ? [along, y, fixed + across] : [fixed + across, y, along]);
      const dims = (len: number, h: number, depth: number): [number, number, number] => (horizontal ? [len, h, depth] : [depth, h, len]);
      const block = (len: number, h: number, depth: number, r: number, mat: THREE.Material, along: number, across: number, y: number, o: { uv?: number; cast?: boolean } = {}) => {
        const [w, hh, d] = dims(len, h, depth);
        put(r > 0 ? rbox(w, hh, d, r, 2) : new THREE.BoxGeometry(w, hh, d), mat, place(along, across, y), o);
      };
      const skirt = (a: number, b: number) => {
        for (const side of ext ? [-out] : [-1, 1]) block(b - a, 0.09, 0.014, 0.005, M.paint, (a + b) / 2, side * (t / 2 + 0.007), FLOOR + 0.045, { cast: false });
      };
      const seg = (a: number, b: number, sy: number, sh: number) => {
        if (b - a < 0.02 || sh < 0.02) return;
        block(b - a, sh, t, 0, material, (a + b) / 2, 0, sy + sh / 2, { uv: PLASTER_UV });
        const [w, hh, d] = dims(b - a, sh, t);
        k.collide(w, hh, d, ...place((a + b) / 2, 0, sy + sh / 2));
        if (sy < 0.02 && sh > FLOOR + 0.1) skirt(a, b);
      };
      // coping along the run's head
      block(to - from + (ext ? t : 0), 0.03, t + 0.016, 0.012, M.paint, (from + to) / 2, 0, WALL_H + 0.005, { cast: false });

      let cursor = from;
      for (const o of [...openings].sort((p, q) => p.a - q.a)) {
        seg(cursor, o.a, 0, WALL_H);
        const sill = o.sill ?? 0;
        const head = o.head ?? WALL_H;
        if (sill > 0.02) seg(o.a, o.b, 0, sill);
        if (head < WALL_H - 0.02) seg(o.a, o.b, head, WALL_H - head);
        const gw = o.b - o.a;
        const gh = head - sill;
        const mid = (o.a + o.b) / 2;
        if (sill < 0.02) {
          // Doorway. Perimeter: dark metal lining. Interior: oak lining, painted architraves, stone threshold.
          if (ext) {
            for (const j of [o.a + 0.03, o.b - 0.03]) block(0.06, head, t + 0.02, 0.006, M.frameDark, j, 0, head / 2);
            block(gw, 0.06, t + 0.02, 0.006, M.frameDark, mid, 0, head - 0.03);
          } else {
            for (const j of [o.a + 0.015, o.b - 0.015]) block(0.03, head - FLOOR, t + 0.01, 0.004, M.oak, j, 0, FLOOR + (head - FLOOR) / 2, { uv: 1 });
            block(gw, 0.03, t + 0.01, 0.004, M.oak, mid, 0, head - 0.015, { uv: 1 });
            for (const side of [-1, 1]) {
              for (const j of [o.a - 0.035, o.b + 0.035]) block(0.07, head - FLOOR + 0.035, 0.018, 0.006, M.paint, j, side * (t / 2 + 0.009), FLOOR + (head - FLOOR + 0.035) / 2, { cast: false });
              block(gw + 0.14, 0.07, 0.018, 0.006, M.paint, mid, side * (t / 2 + 0.009), head + 0.035, { cast: false });
            }
            block(gw, 0.02, t, 0.004, M.travertine, mid, 0, FLOOR - 0.01, { uv: 1, cast: false });
          }
        } else if (gh > 0.2) {
          // Window: frame set toward the outside face (deep inner reveal), mullions, transom on tall glazing, sills.
          const fw = 0.055;
          const fd = 0.09;
          const fz = out * (t / 2 - fd / 2 - 0.025);
          for (const y of [sill + fw / 2, head - fw / 2]) block(gw, fw, fd, 0.006, M.frameDark, mid, fz, y);
          for (const j of [o.a + fw / 2, o.b - fw / 2]) block(fw, gh, fd, 0.006, M.frameDark, j, fz, sill + gh / 2);
          const n = Math.max(1, Math.round(gw / 1.35));
          for (let i = 1; i < n; i++) block(0.045, gh - fw * 2, 0.07, 0.005, M.frameDark, o.a + (gw * i) / n, fz, sill + gh / 2);
          if (gh > 2.6) block(gw - fw * 2, 0.045, 0.07, 0.005, M.frameDark, mid, fz, Math.max(FLOOR + 2.35, head - 0.75));
          block(gw - fw * 2, gh - fw * 2, 0.012, 0, M.glass, mid, fz, sill + gh / 2, { cast: false });
          if (sill > FLOOR + 0.1) {
            block(gw + 0.1, 0.04, 0.16, 0.008, M.travertine, mid, out * (t / 2 + 0.02 - 0.08 + 0.04), sill - 0.02, { uv: 1 });
            block(gw + 0.06, 0.03, 0.15, 0.006, M.travertine, mid, -out * (t / 2 - 0.055), sill + 0.015, { uv: 1, cast: false });
          }
        }
        cursor = o.b;
        yield;
      }
      seg(cursor, to, 0, WALL_H);
    };

    // plinth and floors (stone halls, oak bedrooms, porcelain wet rooms)
    put(rbox(13.9, 0.2, 17.9, 0.03, 2), M.travertine, [0, 0.1, 0], { uv: 0.42 });
    put(new THREE.BoxGeometry(13.5, 0.06, 17.5), M.plasterGrey, [0, 0.22, 0], { cast: false });
    const floor = (m: THREE.Material, uv: number, w: number, d: number, x: number, z: number) =>
      put(new THREE.BoxGeometry(w, 0.04, d), m, [x, 0.25, z], { uv, cast: false });
    const STONE = 1 / 2.4;
    const OAK = 1 / 2.0;
    const TILE = 1 / 1.2;
    floor(M.floorStone, STONE, 4.58, 6.78, -4.17, -5.07);
    floor(M.floorStone, STONE, 4.58, 5.44, -4.17, 1.2);
    floor(M.floorTile, TILE, 2.54, 4.38, -3.15, 6.27);
    floor(M.floorTile, TILE, 1.88, 4.38, -5.52, 6.27);
    floor(M.floorStone, STONE, 3.44, 6.78, 0, -5.07);
    floor(M.floorStone, STONE, 3.44, 2.64, 0, -0.2);
    floor(M.floorStone, STONE, 3.44, 7.18, 0, 4.87);
    floor(M.floorWood, OAK, 4.58, 5.58, 4.17, -5.67);
    floor(M.floorTile, TILE, 4.58, 2.44, 4.17, -1.5);
    floor(M.floorWood, OAK, 4.58, 3.54, 4.17, 1.65);
    floor(M.floorWood, OAK, 4.58, 4.88, 4.17, 6.02);

    // perimeter
    yield* wall(true, -8.6, -6.6, 6.6, [
      { a: -5.9, b: -2.4, sill: 0.15, head: 3.6 },
      { a: -0.6, b: 0.6, head: 3.3 },
      { a: 2.4, b: 5.8, sill: 1.0, head: 3.5 },
    ], M.plasterExt);
    yield;
    yield* wall(true, 8.6, -6.6, 6.6, [
      { a: -6.0, b: -4.9, sill: 1.3, head: 3.4 },
      { a: -4.2, b: -2.3, sill: 1.3, head: 3.4 },
      { a: 0.2, b: 1.2, head: 3.2 },
      { a: 2.8, b: 5.9, sill: 0.95, head: 3.5 },
    ], M.plasterExt);
    yield;
    yield* wall(false, -6.6, -8.6, 8.6, [
      { a: -7.7, b: -4.3, sill: 0.15, head: 3.6 },
      { a: -3.1, b: -0.1, sill: 0.9, head: 3.4 }, // centre mullion at z = −1.6, where the living/dining wall meets it
      { a: 5.0, b: 7.4, sill: 1.3, head: 3.4 },
    ], M.plasterExt);
    yield;
    yield* wall(false, 6.6, -8.6, 8.6, [
      { a: -7.2, b: -4.6, sill: 1.0, head: 3.5 },
      { a: -2.3, b: -0.9, sill: 2.1, head: 3.4 },
      { a: 0.6, b: 2.8, sill: 0.95, head: 3.4 },
      { a: 4.6, b: 6.8, sill: 0.95, head: 3.4 },
    ], M.plasterExt);
    yield;
    yield;

    // internal walls
    const IW = M.wallInt;
    yield* wall(false, -1.8, -8.6, 8.6, [{ a: -6.4, b: -5.0, head: 3.4 }, { a: 6.5, b: 7.7, head: 3.2 }], IW, T_INT);
    yield* wall(false, 1.8, -8.6, 8.6, [{ a: -5.2, b: -4.0, head: 3.2 }, { a: 1.4, b: 2.5, head: 3.2 }, { a: 4.8, b: 5.9, head: 3.2 }], IW, T_INT);
    yield* wall(true, -1.6, -6.6, -1.8, [{ a: -4.9, b: -2.4, head: 3.4 }], IW, T_INT);
    yield* wall(true, 4.0, -6.6, -1.8, [{ a: -4.1, b: -2.4, head: 3.4 }], IW, T_INT);
    yield* wall(false, -4.5, 4.0, 8.6, [{ a: 6.5, b: 7.5, head: 3.2 }], IW, T_INT);
    yield* wall(true, -2.8, 1.8, 6.6, [{ a: 2.7, b: 3.8, head: 3.2 }], IW, T_INT);
    yield* wall(true, -0.2, 1.8, 6.6, [], IW, T_INT);
    yield* wall(true, 3.5, 1.8, 6.6, [], IW, T_INT);
    yield;

    // entrance door, swung open: walnut slab with routed grooves, long brass pull, vision strip
    put(rbox(0.06, 3.05, 1.14, 0.01, 2), M.walnut, [0.62, 1.8, -8.02], { uv: 1 });
    for (const dz of [-0.3, 0, 0.3]) put(rbox(0.064, 2.7, 0.008, 0.002, 1), M.black, [0.62, 1.8, -8.02 + dz], { cast: false });
    for (const dx of [-0.045, 0.045]) put(rbox(0.02, 0.9, 0.03, 0.01, 2), M.brass, [0.62 + dx, 1.45, -8.5]);
    put(new THREE.BoxGeometry(0.02, 1.2, 0.12), M.glass, [0.59, 2.45, -7.6], { cast: false });

    // exterior character: travertine piers either side of the entry, cedar slat screen, fascia
    put(rbox(1.3, 4.0, 0.08, 0.012, 2), M.travertine, [1.55, 2.0, -8.75], { uv: 0.42 });
    put(rbox(1.3, 4.0, 0.08, 0.012, 2), M.travertine, [-1.65, 2.0, -8.75], { uv: 0.42 });
    put(rbox(0.08, 4.0, 1.7, 0.012, 2), M.travertine, [6.75, 2.0, -3.35], { uv: 0.42 });
    for (let i = 0; i < 9; i++) put(k.tpl("slat", () => rbox(0.05, 3.9, 0.07, 0.008, 2)), M.cedar, [-2.95 + i * 0.13, 2.05, -8.79], { uv: 1 });
    put(rbox(2.7, 0.36, 0.16, 0.02, 2), M.fascia, [-1.75, 3.95, -8.82], { uv: PLASTER_UV });
    // entry canopy and sconces
    put(rbox(2.5, 0.12, 1.5, 0.01, 2), M.cedar, [0, 3.45, -9.3], { roof: true, uv: 1 });
    put(rbox(2.7, 0.22, 1.65, 0.03, 2), M.fascia, [0, 3.6, -9.3], { roof: true, uv: PLASTER_UV });
    for (const lx of [-1.35, 1.35]) {
      put(rbox(0.12, 0.4, 0.1, 0.02, 2), M.frameDark, [lx, 2.7, -8.81]);
      put(rbox(0.08, 0.3, 0.02, 0.006, 2), M.lampWarm, [lx, 2.7, -8.87], { cast: false });
    }

    // ceiling and roof (roof group: hidden for the dollhouse)
    put(new THREE.BoxGeometry(13.1, 0.1, 17.1), M.ceiling, [0, WALL_H + 0.05, 0], { roof: true, uv: PLASTER_UV });
    for (const [w, d, x, z] of [
      [4.4, 6.6, -4.17, -5.07], [4.4, 5.3, -4.17, 1.2], [4.4, 5.4, 4.17, -5.67],
      [3.3, 6.6, 0, -5.07], [4.4, 3.4, 4.17, 1.65], [4.4, 4.7, 4.17, 6.02],
    ] as const) {
      put(rbox(w, 0.06, d, 0.02, 2), M.ceiling, [x, WALL_H - 0.02, z], { roof: true, uv: PLASTER_UV, cast: false });
    }
    put(rbox(14.6, 0.28, 18.6, 0.04, 2), M.roof, [0, WALL_H + 0.24, 0], { roof: true, uv: PLASTER_UV });
    put(rbox(14.74, 0.42, 0.14, 0.03, 2), M.fascia, [0, WALL_H + 0.32, -9.36], { roof: true, uv: PLASTER_UV });
    put(rbox(14.74, 0.42, 0.14, 0.03, 2), M.fascia, [0, WALL_H + 0.32, 9.36], { roof: true, uv: PLASTER_UV });
    put(rbox(0.14, 0.42, 18.86, 0.03, 2), M.fascia, [-7.36, WALL_H + 0.32, 0], { roof: true, uv: PLASTER_UV });
    put(rbox(0.14, 0.42, 18.86, 0.03, 2), M.fascia, [7.36, WALL_H + 0.32, 0], { roof: true, uv: PLASTER_UV });
    put(rbox(5.2, 0.8, 6.0, 0.03, 2), M.plasterExt, [4.17, WALL_H + 0.72, -5.67], { roof: true, uv: PLASTER_UV });
    put(rbox(5.7, 0.2, 6.5, 0.04, 2), M.roof, [4.17, WALL_H + 1.2, -5.67], { roof: true, uv: PLASTER_UV });
    for (let i = 0; i < 34; i++) put(k.tpl("rslat", () => rbox(0.05, 0.8, 0.06, 0.008, 2)), M.cedar, [1.64 + i * 0.153, WALL_H + 0.72, -8.71], { roof: true, uv: 1 });

    // covered porch: travertine deck, turned columns, cedar soffit, steps
    put(rbox(6.8, 0.1, 2.7, 0.02, 2), M.travertine, [0, 0.24, -9.95], { uv: 0.42 });
    const column = k.tpl("column", () => lathe(spline([[0.2, 0], [0.2, 0.14], [0.15, 0.2], [0.14, 0.4], [0.125, 3.3], [0.15, 3.42], [0.19, 3.5], [0.19, 3.6]], 24), k.seg(32)));
    for (const px of [-2.9, 2.9]) {
      put(rbox(0.46, 0.14, 0.46, 0.02, 2), M.travertine, [px, 0.36, -10.9], { uv: 1 });
      put(column, M.plasterGrey, [px, 0.43, -10.9]);
      k.collide(0.4, 4, 0.4, px, 2, -10.9);
    }
    put(rbox(7.4, 0.26, 3.0, 0.03, 2), M.fascia, [0, WALL_H + 0.05, -9.95], { roof: true, uv: PLASTER_UV });
    put(rbox(7.0, 0.06, 2.8, 0.01, 2), M.cedar, [0, WALL_H - 0.11, -9.95], { roof: true, uv: 1, cast: false });
    for (let i = 0; i < 6; i++) F.downlight(-2.5 + i * 1.0, -9.95);
    put(rbox(6.4, 0.14, 0.5, 0.015, 2), M.travertine, [0, 0.12, -11.55], { uv: 0.42 });
    put(rbox(6.0, 0.1, 0.4, 0.015, 2), M.travertine, [0, 0.05, -11.95], { uv: 0.42 });
    yield 0.4;

    // ============================================================ INTERIOR
    yield* furnish(k, M, F, P, own);
    yield 0.55;

    // ============================================================ SITE
    const groundG = new THREE.PlaneGeometry(420, 420);
    groundG.rotateX(-Math.PI / 2);
    const gUV = groundG.attributes.uv;
    for (let i = 0; i < gUV.count; i++) gUV.setXY(i, gUV.getX(i) * 105, gUV.getY(i) * 105); // 4 m lawn tile
    const ground = mesh(groundG, M.lawn, 0, -0.02, 0, root);
    ground.castShadow = false;

    // walks and drive
    put(rbox(2.4, 0.06, 2.9, 0.01, 2), M.paving, [0, 0.07, -12.75], { uv: 1 / 1.2 });
    put(new THREE.BoxGeometry(2.8, 0.07, 5.2), M.asphalt, [4.85, 0.08, -11.55], { uv: 0.25, cast: false });
    put(new THREE.BoxGeometry(2.9, 0.07, 0.9), M.asphalt, [4.85, 0.08, -9.1], { uv: 0.25, cast: false });

    // boundary walls with rounded copings
    const boundary = (w: number, d: number, x: number, z: number) => {
      put(new THREE.BoxGeometry(w, 1.7, d), M.plasterGrey, [x, 0.85, z], { uv: PLASTER_UV });
      put(rbox(w + 0.06, 0.1, d + 0.06, 0.03, 2), M.travertine, [x, 1.75, z], { uv: 0.42 });
      k.collide(w, 1.7, d, x, 0.85, z);
    };
    boundary(10.0, 0.3, -6.2, -14);
    boundary(2.4, 0.3, 2.0, -14);
    boundary(4.8, 0.3, 8.8, -14);
    boundary(0.3, 26.4, -11.2, -0.8);
    boundary(0.3, 26.4, 11.2, -0.8);
    boundary(22.4, 0.3, 0, 12.4);
    for (let x = -10.4; x <= 10.6; x += 1.1) {
      if (x > -1.4 && x < 0.9) continue;
      if (x > 3.1 && x < 6.5) continue;
      put(k.tpl("post", () => new THREE.CylinderGeometry(0.018, 0.018, 0.55, 10)), M.frameDark, [x, 2.07, -14]);
    }
    for (const gx of [-1.35, 0.85, 3.15, 6.55]) {
      put(rbox(0.5, 2.35, 0.5, 0.02, 2), M.stone, [gx, 1.17, -14], { uv: 0.8 });
      put(rbox(0.58, 0.1, 0.58, 0.02, 2), M.travertine, [gx, 2.4, -14], { uv: 1 });
      put(lathe([[0, 0], [0.09, 0], [0.1, 0.02], [0.08, 0.2], [0.05, 0.22], [0, 0.22]], k.seg(20)), M.frameDark, [gx, 2.45, -14]);
      put(new THREE.CylinderGeometry(0.075, 0.085, 0.14, k.seg(20)), M.lampWarm, [gx, 2.54, -14], { cast: false });
      k.collide(0.5, 2.35, 0.5, gx, 1.17, -14);
    }
    // gates: leaves opened inward, hinged on the piers
    const gate = (x: number, len: number, height: number, bars: number) => {
      const z0 = -13.82;
      const cz = z0 + len / 2;
      put(rbox(0.06, 0.07, len, 0.01, 2), M.frameDark, [x, height - 0.04, cz]);
      put(rbox(0.055, 0.05, len, 0.01, 2), M.frameDark, [x, height * 0.55, cz]);
      put(rbox(0.055, 0.05, len, 0.01, 2), M.frameDark, [x, 0.24, cz]);
      put(rbox(0.07, height, 0.07, 0.01, 2), M.frameDark, [x, height / 2, z0]);
      put(rbox(0.07, height, 0.07, 0.01, 2), M.frameDark, [x, height / 2, z0 + len]);
      for (let i = 1; i < bars; i++) put(new THREE.CylinderGeometry(0.016, 0.016, height - 0.16, 8), M.frameDark, [x, (height - 0.16) / 2 + 0.06, z0 + (len * i) / bars]);
    };
    gate(-1.07, 1.62, 1.65, 9);
    gate(3.42, 1.42, 1.8, 7);
    gate(6.28, 1.42, 1.8, 7);

    // planting beds: cedar edging, ornamental grass, flowering shrubs
    put(rbox(3.0, 0.16, 1.0, 0.02, 2), M.cedar, [-5.1, 0.08, -9.4], { uv: 1 });
    put(new THREE.BoxGeometry(2.9, 0.02, 0.9), M.soil, [-5.1, 0.165, -9.4], { cast: false });
    put(rbox(1.8, 0.16, 1.0, 0.02, 2), M.cedar, [8.7, 0.08, -13.0], { uv: 1 });
    put(new THREE.BoxGeometry(1.7, 0.02, 0.9), M.soil, [8.7, 0.165, -13.0], { cast: false });
    const r = rng(77);
    for (let i = 0; i < 6; i++) P.tuft(-6.3 + i * 0.48 + r() * 0.1, -9.4 + (r() - 0.5) * 0.4, 0.9 + r() * 0.3, 100 + i);
    for (let i = 0; i < 3; i++) P.tuft(8.1 + i * 0.55, -13.0 + (r() - 0.5) * 0.3, 0.9, 120 + i);
    P.bush(-3.0, -13.2, 0.8, 1.1, SPECIES.hedge, true);
    P.bush(1.6, -13.2, 0.8, 1.2, SPECIES.hedge, true);

    // bollards and mailbox
    for (const [lx, lz] of [[-1.5, -12.2], [1.5, -12.2], [-1.5, -13.3], [1.5, -13.3]] as const) {
      put(k.tpl("bollard", () => lathe([[0, 0], [0.06, 0], [0.06, 0.52], [0.065, 0.54], [0.065, 0.62], [0, 0.63]], k.seg(20))), M.frameDark, [lx, 0, lz]);
      put(k.tpl("bollardLens", () => new THREE.CylinderGeometry(0.055, 0.055, 0.06, k.seg(20))), M.lampWarm, [lx, 0.57, lz], { cast: false });
    }
    put(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 12), M.walnut, [2.35, 0.55, -13.7]);
    put(rbox(0.3, 0.24, 0.44, 0.04, 3), M.frameDark, [2.35, 1.2, -13.7]);
    put(rbox(0.02, 0.03, 0.2, 0.008, 2), M.brass, [2.35, 1.2, -13.47]);
    yield 0.6;

    // ============================================================ VEGETATION
    const trees: Array<[number, number, number, number, number?]> = [
      [-9.8, -6.0, 0.95, 1.3], [9.9, -4.6, 0.88, 2.7, SPECIES.olive], [-9.9, 5.0, 0.92, 4.1], [9.9, 8.2, 0.82, 5.5, SPECIES.lime],
      [-8.2, -12.4, 0.68, 0.7, SPECIES.olive], [8.6, -12.6, 0.62, 3.3, SPECIES.olive], [-9.8, 10.4, 0.8, 2.2, SPECIES.lime], [9.8, 10.8, 0.75, 4.8],
      [-16, -7, 1.05, 1.9], [17, -5, 0.98, 3.8, SPECIES.lime], [-17, 7, 1.1, 5.1], [18, 9.5, 1.0, 0.9, SPECIES.olive],
      [-22, -21, 1.15, 2.9], [23, -22, 1.1, 4.4], [-9, 19, 1.05, 1.1, SPECIES.lime], [9, 20, 1.0, 3.5],
      [20, 17, 1.0, 5.8], [-25, 13, 1.15, 0.4, SPECIES.olive], [27, -12, 1.1, 2.4],
      [-9, -24.5, 0.9, 3.1], [2, -25.2, 0.85, 4.6, SPECIES.lime], [13, -24.8, 0.9, 1.6],
    ];
    for (const [x, z, s, seed, sp] of trees) {
      P.tree(x, z, s, seed, sp);
      yield;
    }
    for (const [x, z, s, seed] of [[-14, -12, 0.95, 1], [14.5, -12.5, 0.9, 2], [-15.5, 2, 0.92, 3], [15, 1.5, 0.88, 4], [-12, 20, 0.95, 5], [13, 21, 0.9, 6]] as const)
    {
      P.palm(x, z, s, seed);
      yield;
    }
    for (const [i, [bx, bz, bs]] of ([
      [-7.6, -7.6, 1.0], [-7.5, -2.0, 0.9], [7.7, -0.4, 0.95], [7.8, 3.0, 1.0],
      [7.7, 8.2, 0.9], [-7.6, 8.4, 1.0], [-10.2, -10.0, 1.1], [10.4, -9.4, 1.05],
    ] as const).entries()) {
      P.bush(bx, bz, bs, 10 + i, i % 3 === 0 ? SPECIES.olive : SPECIES.hedge, i % 4 === 1);
      yield;
    }
    // clipped hedges: along the front wall, outside the kitchen and along the east glazing
    P.hedge(-6.7, -13.35, -2.1, -13.35, 0.7, 0.7, 501);
    P.hedge(-4.6, 9.65, -1.6, 9.65, 1.1, 0.8, 502);
    yield;
    P.hedge(7.5, 0.2, 7.5, 2.6, 1.15, 0.8, 503);
    P.hedge(7.55, 4.5, 7.55, 7.7, 1.2, 0.85, 504);
    P.hedge(-9.6, -13.3, -7.4, -13.3, 0.6, 0.6, 505);
    yield 0.75;

    // ============================================================ STREET
    for (const x of [-18, 0, 18]) {
      put(lathe([[0, 0], [0.16, 0], [0.16, 0.3], [0.09, 0.4], [0.07, 5.8], [0, 5.8]], k.seg(20)), M.metal, [x, 0, -23.7]);
      put(rbox(1.0, 0.08, 0.12, 0.03, 2), M.metal, [x + 0.47, 5.75, -23.7]);
      put(rbox(0.46, 0.12, 0.26, 0.04, 2), M.lampWarm, [x + 0.9, 5.7, -23.7], { cast: false });
    }
    yield;
    // neighbour
    k.at(2, 27, Math.PI, () => {
      const w = 11, d = 8;
      put(new THREE.BoxGeometry(w, 3.4, d), M.plasterExt, [0, 1.75, 0], { uv: PLASTER_UV });
      put(rbox(w + 0.9, 0.28, d + 0.9, 0.04, 2), M.roof, [0, 3.6, 0], { uv: PLASTER_UV });
      put(new THREE.BoxGeometry(w * 0.55, 1.5, 0.06), M.glass, [0, 1.8, -(d / 2 + 0.05)], { cast: false });
      put(rbox(w * 0.28, 3.4, 0.08, 0.012, 2), M.travertine, [w * 0.32, 1.75, -(d / 2 + 0.04)], { uv: 0.42 });
      for (let i = 0; i < 4; i++) put(new THREE.CylinderGeometry(0.025, 0.025, 1.4, 8), M.frameDark, [-w / 2 + 0.6 + i * (w / 4), 1.7, -(d / 2 + 0.06)]);
    });
    yield;
    put(new THREE.BoxGeometry(160, 0.1, 6.9), M.asphalt, [0, 0.05, -19.15], { uv: 0.25, cast: false });
    put(rbox(160, 0.22, 0.36, 0.03, 2), M.kerb, [0, 0.11, -15.5], { uv: PLASTER_UV, cast: false });
    put(rbox(160, 0.22, 0.36, 0.03, 2), M.kerb, [0, 0.11, -22.85], { uv: PLASTER_UV, cast: false });
    put(new THREE.BoxGeometry(160, 0.07, 1.6), M.paving, [0, 0.12, -14.55], { uv: 1 / 1.2, cast: false });
    for (let i = -18; i <= 18; i++) put(k.tpl("line", () => new THREE.BoxGeometry(2.2, 0.02, 0.15)), M.paint, [i * 4.6, 0.11, -19.15], { cast: false });
    put(new THREE.BoxGeometry(160, 0.02, 2.2), M.lawn, [0, 0.052, -25.3], { uv: 0.25, cast: false });

    // ============================================================ MERGE
    const merged = yield* k.flush();
    geometries.push(...merged);
    yield 0.85;

    // ============================================================ LAWN BLADES (instanced, wind-reactive)
    const grassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide });
    materials.push(grassMat);
    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = wind.uTime;
      shader.uniforms.uWindDir = wind.uWindDir;
      shader.vertexShader = "uniform float uTime;\nuniform vec2 uWindDir;\n" + shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 grassOrigin = instanceMatrix[3].xyz;
          vec3 instX = normalize(instanceMatrix[0].xyz + vec3(0.0001));
          vec3 instZ = normalize(instanceMatrix[2].xyz + vec3(0.0001));
        #else
          vec3 grassOrigin = vec3(0.0);
          vec3 instX = vec3(1.0, 0.0, 0.0);
          vec3 instZ = vec3(0.0, 0.0, 1.0);
        #endif
        float bladeH = max(transformed.y, 0.0);
        float phase = grassOrigin.x * 0.31 + grassOrigin.z * 0.23;
        float travel = (grassOrigin.x * uWindDir.x + grassOrigin.z * uWindDir.y) * 0.19;
        float wave = sin(uTime * 1.05 - travel + phase * 0.35);
        float ripple = sin(uTime * 1.9 - travel * 1.7 + phase * 1.3);
        float amp = 0.12 * (0.75 + 0.25 * sin(phase * 2.1));
        vec2 off = uWindDir * ((wave * 0.75 + ripple * 0.25) * amp * bladeH * bladeH);
        transformed.x += dot(off, instX.xz);
        transformed.z += dot(off, instZ.xz);`,
      );
      // blades are double-sided cards with sky-bent normals: keep them facing up on both sides
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <normal_fragment_begin>",
        THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", ""),
      );
    };
    grassMat.customProgramCacheKey = () => "grass";
    const bladeGeo = bladeGeometry();
    geometries.push(bladeGeo);

    let gseed = 20261022;
    const grad = () => {
      gseed = (gseed * 1664525 + 1013904223) >>> 0;
      return gseed / 4294967296;
    };
    const grassBlocked = (x: number, z: number) => {
      if (z > -23.6 && z < -13.55) return true;
      if (x > -7.35 && x < 7.35 && z > -11.9 && z < 9.4) return true;
      if (x > 3.1 && x < 6.7 && z > -14 && z < -8.7) return true;
      if (x > -1.5 && x < 1.5 && z > -14 && z < -11.0) return true;
      if (x > -6.7 && x < -3.5 && z > -10.0 && z < -8.8) return true;
      if (x > 7.7 && x < 9.7 && z > -13.6 && z < -12.4) return true;
      if (x > -3.8 && x < 7.8 && z > 22.6 && z < 31.4) return true;
      return false;
    };
    const dummy = new THREE.Object3D();
    const gc = new THREE.Color();
    const bladeColor = () => {
      // HSL in sRGB so the blades sit in the same tonal range as the sRGB lawn texture beneath them
      if (grad() < 0.035) gc.setHSL(0.12 + grad() * 0.03, 0.28 + grad() * 0.1, 0.4 + grad() * 0.08, THREE.SRGBColorSpace); // dry straw
      else gc.setHSL(0.2 + grad() * 0.055, 0.27 + grad() * 0.15, 0.32 + grad() * 0.1, THREE.SRGBColorSpace);
      return gc;
    };
    const fillGrass = function* (count: number, sample: () => [number, number] | null, height: () => number, width: () => number) {
      const im = new THREE.InstancedMesh(bladeGeo, grassMat, count);
      im.receiveShadow = true;
      im.frustumCulled = false;
      let placed = 0;
      for (let attempt = 0; attempt < count * 6 && placed < count; attempt++) {
        const p = sample();
        if (!p) continue;
        dummy.position.set(p[0], 0.0, p[1]);
        dummy.rotation.set(0, grad() * Math.PI * 2, 0);
        dummy.scale.set(width(), height(), 1);
        dummy.updateMatrix();
        im.setMatrixAt(placed, dummy.matrix);
        im.setColorAt(placed, bladeColor());
        placed++;
        if ((placed & 4095) === 0) yield;
      }
      im.count = placed;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      root.add(im);
      return im;
    };
    const lawns: THREE.InstancedMesh[] = [];
    if (!lite) {
      lawns.push(yield* fillGrass(52000, () => {
        const x = -48 + grad() * 96;
        const z = -25 + grad() * 71;
        if (grassBlocked(x, z)) return null;
        const density = 0.5 + 0.5 * Math.sin(x * 0.23 + 1.3) * Math.cos(z * 0.19 - 0.7);
        return grad() > 0.4 + 0.6 * density ? null : [x, z];
      }, () => 0.2 + grad() * 0.28 + (grad() < 0.04 ? 0.2 : 0), () => 0.7 + grad() * 0.5));
      lawns.push(yield* fillGrass(26000, () => {
        const x = -115 + grad() * 230;
        const z = -65 + grad() * 185;
        if (x > -40 && x < 40 && z > -20 && z < 40) return null;
        if (z > -23.6 && z < -13.55 && x > -80 && x < 80) return null;
        return [x, z];
      }, () => 0.45 + grad() * 0.6, () => 1.1 + grad() * 0.9));
    }
    yield 0.92;

    // ============================================================ TRAFFIC
    const buildCar = (body: THREE.Material) => {
      const g = new THREE.Group();
      const shape = new THREE.Shape();
      shape.moveTo(-2.1, 0.35);
      shape.lineTo(-2.05, 0.62);
      shape.quadraticCurveTo(-1.6, 0.8, -1.05, 0.82);
      shape.lineTo(-0.55, 1.3);
      shape.quadraticCurveTo(0.15, 1.45, 0.85, 1.3);
      shape.lineTo(1.35, 0.84);
      shape.quadraticCurveTo(1.95, 0.78, 2.12, 0.6);
      shape.lineTo(2.1, 0.32);
      shape.quadraticCurveTo(1.4, 0.22, 0.7, 0.24);
      shape.lineTo(-0.7, 0.24);
      shape.quadraticCurveTo(-1.5, 0.22, -2.1, 0.35);
      const eg = new THREE.ExtrudeGeometry(shape, { depth: 1.74, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.06, bevelSegments: 3, curveSegments: 10 });
      eg.translate(0, 0, -0.87);
      mesh(eg, body, 0, 0, 0, g).rotation.y = -Math.PI / 2;
      mesh(rbox(1.48, 0.4, 1.5, 0.08, 2), M.glassClear, 0, 1.16, 0.1, g).castShadow = false;
      for (const sx of [0.55, -0.55]) {
        mesh(rbox(0.32, 0.13, 0.06, 0.02, 2), M.headlight, sx, 0.62, 2.1, g);
        mesh(rbox(0.32, 0.13, 0.06, 0.02, 2), M.taillight, sx, 0.66, -2.08, g);
      }
      mesh(rbox(0.9, 0.18, 0.05, 0.02, 2), M.frameDark, 0, 0.46, 2.1, g);
      const wg = new THREE.CylinderGeometry(0.33, 0.33, 0.24, 24);
      const rg = new THREE.CylinderGeometry(0.19, 0.19, 0.26, 18);
      geometries.push(wg, rg);
      const wheels: THREE.Group[] = [];
      for (const [wx, wz] of [[0.86, 1.35], [-0.86, 1.35], [0.86, -1.35], [-0.86, -1.35]] as const) {
        const pivot = new THREE.Group();
        pivot.position.set(wx, 0.33, wz);
        const tire = new THREE.Mesh(wg, M.tire);
        tire.rotation.z = Math.PI / 2;
        tire.castShadow = true;
        const rim = new THREE.Mesh(rg, M.rim);
        rim.rotation.z = Math.PI / 2;
        rim.position.x = wx > 0 ? 0.02 : -0.02;
        pivot.add(tire, rim);
        g.add(pivot);
        wheels.push(pivot);
      }
      return { group: g, wheels };
    };
    interface Car { obj: THREE.Group; wheels: THREE.Group[]; dir: 1 | -1; x: number; speed: number }
    const cars: Car[] = [];
    const carRand = rng(99);
    const carMats = [M.carBlack, M.carWhite, M.carSilver];
    for (let i = 0; i < (lite ? 0 : 3); i++) {
      const { group, wheels } = buildCar(carMats[i]);
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const lane = dir === 1 ? -17.9 : -20.4;
      group.position.set((i - 1) * 52, 0.1, lane);
      group.rotation.y = dir === 1 ? Math.PI / 2 : -Math.PI / 2;
      root.add(group);
      cars.push({ obj: group, wheels, dir, x: (i - 1) * 52 + carRand() * 10, speed: 7 + carRand() * 3 });
    }

    // ============================================================ AVATAR
    const avatarGroup = new THREE.Group();
    const legL = new THREE.Group();
    const legR = new THREE.Group();
    const armL = new THREE.Group();
    const armR = new THREE.Group();
    {
      mesh(rbox(0.34, 0.34, 0.2, 0.06, 2), M.pants, 0, 0.86, 0, avatarGroup);
      mesh(rbox(0.42, 0.52, 0.24, 0.08, 2), M.shirt, 0, 1.28, 0, avatarGroup);
      mesh(new THREE.SphereGeometry(0.24, 16, 12), M.shirt, 0, 1.5, 0, avatarGroup).scale.set(1, 0.5, 0.6);
      mesh(new THREE.SphereGeometry(0.13, 16, 12), M.skin, 0, 1.68, 0, avatarGroup);
      mesh(new THREE.SphereGeometry(0.135, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), M.hair, 0, 1.69, -0.01, avatarGroup);
      for (const [grp, sx] of [[legL, -0.09], [legR, 0.09]] as const) {
        grp.position.set(sx, 0.72, 0);
        mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.68, 12), M.pants, 0, -0.36, 0, grp);
        mesh(rbox(0.15, 0.07, 0.26, 0.03, 2), M.shoes, 0, -0.69, 0.05, grp);
        avatarGroup.add(grp);
      }
      for (const [grp, sx] of [[armL, -0.27], [armR, 0.27]] as const) {
        grp.position.set(sx, 1.5, 0);
        mesh(new THREE.CylinderGeometry(0.055, 0.05, 0.42, 12), M.shirt, 0, -0.22, 0, grp);
        mesh(new THREE.CylinderGeometry(0.045, 0.04, 0.26, 12), M.skin, 0, -0.55, 0, grp);
        avatarGroup.add(grp);
      }
    }
    avatarGroup.visible = false;
    root.add(avatarGroup);
    let walkPhase = 0;
    let walkAmp = 0;
    const avatar = { group: avatarGroup, setWalk: (v: number) => { walkAmp = v; } };

    // ============================================================ SKY, CLOUDS, INTERIOR LIGHT
    const sky = new Sky();
    sky.scale.setScalar(2000);
    const su = sky.material.uniforms;
    su["turbidity"].value = 7.0;
    su["rayleigh"].value = 2.8;
    su["mieCoefficient"].value = 0.006;
    su["mieDirectionalG"].value = 0.88;
    su["sunPosition"].value.copy(SUN_DIRECTION);
    root.add(sky);
    geometries.push(sky.geometry);
    materials.push(sky.material as THREE.Material);

    const cloudCanvas = document.createElement("canvas");
    cloudCanvas.width = 1024;
    cloudCanvas.height = 512;
    {
      const c = cloudCanvas.getContext("2d")!;
      const cr = rng(4242);
      for (let i = 0; i < 150; i++) {
        const x = cr() * 1024;
        const y = 30 + cr() * 300;
        const rad = 16 + cr() * 80;
        const a = 0.06 + cr() * 0.26;
        const g = c.createRadialGradient(x, y, 0, x, y, rad);
        g.addColorStop(0, `rgba(255,255,255,${a})`);
        g.addColorStop(0.55, `rgba(250,252,255,${a * 0.5})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        c.fillStyle = g;
        c.beginPath();
        c.arc(x, y, rad, 0, Math.PI * 2);
        c.fill();
      }
      const fade = c.createLinearGradient(0, 330, 0, 512);
      fade.addColorStop(0, "rgba(0,0,0,0)");
      fade.addColorStop(0.7, "rgba(0,0,0,0.65)");
      fade.addColorStop(1, "rgba(0,0,0,1)");
      c.globalCompositeOperation = "destination-out";
      c.fillStyle = fade;
      c.fillRect(0, 0, 1024, 512);
      c.globalCompositeOperation = "source-over";
    }
    const cloudTex = new THREE.CanvasTexture(cloudCanvas);
    cloudTex.wrapS = cloudTex.wrapT = THREE.RepeatWrapping;
    cloudTex.repeat.set(2.2, 1);
    cloudTex.colorSpace = THREE.SRGBColorSpace;
    textures.push(cloudTex);
    const cloudMat = new THREE.MeshBasicMaterial({ map: cloudTex, color: 0xffd9b8, transparent: true, opacity: 0.65, depthWrite: false, side: THREE.BackSide, fog: false });
    materials.push(cloudMat);
    const cloudDome = mesh(new THREE.SphereGeometry(900, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.53), cloudMat, 0, -30, 0, root);
    cloudDome.castShadow = cloudDome.receiveShadow = false;
    cloudDome.visible = !lite;

    for (const [color, power, dist, x, z] of [
      [0xffe0b0, 46, 16, -4.2, -5.2], [0xffe0b0, 38, 15, 4.2, -5.6], [0xfff0d8, 30, 14, 0, -3.0],
      [0xffe8c8, 28, 13, -3.2, 4.8], [0xfff0d8, 24, 12, 4.2, 5.6], [0xffe8c8, 18, 10, 4.2, -1.5],
    ] as const) {
      const l = new THREE.PointLight(color, power, dist, 2);
      l.position.set(x, 3.3, z);
      root.add(l);
    }
    const porchLight = new THREE.PointLight(0xffd9a0, 24, 9, 2);
    porchLight.position.set(0, 3.0, -9.8);
    root.add(porchLight);

    // ============================================================ RUNTIME
    const floorAt = (x: number, z: number) => {
      if (x > -6.7 && x < 6.7 && z > -8.7 && z < 8.7) return 0.27;
      if (x > -3.5 && x < 3.5 && z > -11.45 && z < -8.6) return 0.29;
      return 0.03;
    };

    let elapsed = 0;
    const update = (dt: number) => {
      elapsed += dt;
      wind.uTime.value = elapsed;
      cloudDome.rotation.y += dt * 0.0035;
      cloudTex.offset.x = elapsed * 0.0018;
      for (const c of cars) {
        c.x += c.dir * c.speed * dt;
        if (c.x > 74) { c.x = -74 - carRand() * 40; c.speed = 7 + carRand() * 3; }
        if (c.x < -74) { c.x = 74 + carRand() * 40; c.speed = 7 + carRand() * 3; }
        c.obj.position.x = c.x;
        const spin = (c.speed * dt) / 0.33;
        for (const w of c.wheels) w.rotation.x += c.dir * spin;
      }
      walkPhase += dt * (2 + walkAmp * 10);
      const s = Math.sin(walkPhase * 3) * 0.55 * walkAmp;
      legL.rotation.x = s;
      legR.rotation.x = -s;
      armL.rotation.x = -s * 0.8;
      armR.rotation.x = s * 0.8;
    };

    const dispose = () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
      lawns.forEach((l) => l.dispose());
    };

    finished = true;
    yield 1;
    return { root, roofGroup, colliders: k.colliders, rooms: ROOMS, avatar, floorAt, update, dispose };
  } finally {
    if (!finished) {
      // Abandoned mid-build: free whatever exists so far (queued pieces are dropped with the kit).
      kit?.discard();
      root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((t) => t.dispose());
    }
  }
}

/** Synchronous build (the free-roam viewer). `lite` (mobile) skips grass, clouds and traffic. */
export function buildWorld({ lite = false }: BuildOptions = {}): World {
  const steps = worldSteps(lite);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

const SLICE_MS = 6;

/**
 * Gives the main thread back until the next frame has been produced: one slice per frame. scheduler.yield() kept
 * the build's priority above rendering, so its back-to-back slices held frames for ~100 ms each (Chrome's
 * rendering-starvation limit) while the world assembled mid-scroll. Hidden tabs fire no rAF: a timeout stands in.
 */
function yieldToMain(): Promise<void> {
  return new Promise((r) => {
    if (document.hidden) return void setTimeout(r, 0);
    requestAnimationFrame(() => setTimeout(r, 0));
  });
}

/**
 * Same world as buildWorld, built in slices of ~6 ms of work with the main thread yielded between
 * them, so no task blocks input or animation. Rejects with an AbortError when `signal` aborts (all
 * partial GPU-side objects are disposed). `onProgress` gets 0..1.
 */
export async function buildWorldAsync({ lite = false, signal, onProgress }: BuildOptions & { signal?: AbortSignal; onProgress?: (p: number) => void } = {}): Promise<World> {
  const abort = () => new DOMException("World build aborted", "AbortError");
  if (signal?.aborted) throw abort();
  const steps = worldSteps(lite);
  let t0 = performance.now();
  try {
    for (;;) {
      const r = steps.next();
      if (r.done) {
        onProgress?.(1);
        return r.value;
      }
      if (typeof r.value === "number") onProgress?.(r.value);
      if (performance.now() - t0 > SLICE_MS) {
        await yieldToMain();
        if (signal?.aborted) throw abort();
        t0 = performance.now();
      }
    }
  } catch (err) {
    steps.return(undefined as unknown as World); // runs the generator's cleanup
    throw err;
  }
}
