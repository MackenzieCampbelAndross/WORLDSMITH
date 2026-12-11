// Placement kit for the procedural world: a local-frame stack for furniture, colliders, and a static
// merger that batches every placed piece into one mesh per material and zone (draw-call budget).
import * as THREE from "three";
import { boxUV, type V3 } from "./shapes";

export interface PutOpts {
  /** Euler rotation (rad), applied before the current frame. */
  r?: V3;
  s?: V3 | number;
  cast?: boolean;
  receive?: boolean;
  /** Goes under the roof group (hidden in the dollhouse views). */
  roof?: boolean;
  /** Box-projected world UVs at this many tiles per metre. */
  uv?: number;
}

export interface Kit {
  lite: boolean;
  colliders: THREE.Box3[];
  /** Radial / curve segment count, reduced on lite. */
  seg: (n: number) => number;
  /** Queue a geometry for merging at a local transform. Templates (from tpl) are cloned; others are consumed. */
  put: (geo: THREE.BufferGeometry, mat: THREE.Material, p: V3, o?: PutOpts) => void;
  /** Run fn in a local frame translated to (x, y, z) and turned ry about y. Frames nest. */
  at: (x: number, z: number, ry: number, fn: () => void, y?: number) => void;
  /** Axis-aligned collider around a local box (centre x, y, z). */
  collide: (w: number, h: number, d: number, x: number, y: number, z: number) => void;
  /** Shared template geometry, built once per key and disposed after the merge. */
  tpl: (key: string, make: () => THREE.BufferGeometry) => THREE.BufferGeometry;
  /** Merge everything queued into meshes; yields between buckets. Returns the merged geometries. */
  flush: () => Generator<void, THREE.BufferGeometry[]>;
  /** Drop and dispose everything still queued (an abandoned build). */
  discard: () => void;
  /**
   * What the pieces put from now on are, for the tour's reveal (aAnchor.w): 0 fixed, PIECE.drop furniture that drops
   * in, PIECE.grow garden that grows from its base. Each piece is anchored at its outermost frame's origin.
   */
  piece: (kind: number) => void;
}

/** aAnchor.w values (see Kit.piece). */
export const PIECE = { fixed: 0, drop: 1, grow: 2 } as const;

// Clay mode (tour.ts) shows the house and its porch alone and hides every other zone (userData.zone). A piece's
// zone comes from its bounds centre: the house footprint plus the porch and its steps count as "in"; the drive,
// beds and gate posts beside the porch fall to a garden side.
const inHouse = (x: number, z: number) => (x > -7.3 && x < 7.3 && z > -9 && z < 9.4) || (x > -3.5 && x < 3.5 && z > -12.18 && z <= -9);
const zoneOf = (x: number, z: number) => (inHouse(x, z) ? "in" : z <= -9 ? "s" : z >= 9.4 ? "n" : x <= -7.3 ? "w" : "e");

const KEEP = new Set(["position", "normal", "uv", "color"]);
/** aAnchor stores the anchor in centimetres (Int16: ±327 m covers the plot and its street). */
const CM = 100;

/** Indexed, with position/normal/uv (+ optional colour) only: what mergeGeometries needs to agree on. */
function prep(g: THREE.BufferGeometry) {
  for (const name of Object.keys(g.attributes)) if (!KEEP.has(name)) g.deleteAttribute(name);
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
  if (!g.index) {
    const n = g.attributes.position.count;
    const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    g.setIndex(new THREE.BufferAttribute(idx, 1));
  }
  for (const name of ["position", "normal", "uv", "color"]) {
    const a = g.attributes[name] as THREE.BufferAttribute | undefined;
    if (a && !(a.array instanceof Float32Array)) g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(a.array), a.itemSize));
  }
  g.clearGroups();
  g.morphAttributes = {};
}

export function createKit(opts: { lite: boolean; house: THREE.Object3D; outside: THREE.Object3D; roof: THREE.Object3D }): Kit {
  const { lite, house, outside, roof } = opts;
  const colliders: THREE.Box3[] = [];
  const templates = new Map<string, THREE.BufferGeometry>();
  const tplSet = new Set<THREE.BufferGeometry>();
  type Bucket = { mat: THREE.Material; parent: THREE.Object3D; zone: string; cast: boolean; receive: boolean; geos: THREE.BufferGeometry[] };
  const buckets = new Map<string, Bucket>();

  const frames: THREE.Matrix4[] = [new THREE.Matrix4()];
  const top = () => frames[frames.length - 1];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pv = new THREE.Vector3();
  const sv = new THREE.Vector3();
  const c = new THREE.Vector3();
  let kind = 0;

  const put: Kit["put"] = (geo, mat, p, o = {}) => {
    const g = tplSet.has(geo) ? geo.clone() : geo;
    const s = o.s ?? 1;
    sv.set(...(typeof s === "number" ? ([s, s, s] as V3) : s));
    q.setFromEuler(e.set(...(o.r ?? [0, 0, 0])));
    m.compose(pv.set(...p), q, sv).premultiply(top());
    g.applyMatrix4(m);
    prep(g);
    if (o.uv) boxUV(g, o.uv);
    g.computeBoundingBox();
    g.boundingBox!.getCenter(c);
    const zone = o.roof ? "roof" : zoneOf(c.x, c.z);
    // Anchor: the outermost frame's origin (a table and what stands on it share one), else the piece's base centre.
    const n = g.attributes.position.count;
    const anchor = new Int16Array(n * 4);
    if (kind && !o.roof) {
      if (frames.length > 1) pv.setFromMatrixPosition(frames[1]);
      else pv.set(c.x, g.boundingBox!.min.y, c.z);
      const ax = Math.round(pv.x * CM);
      const ay = Math.round(pv.y * CM);
      const az = Math.round(pv.z * CM);
      for (let i = 0; i < n * 4; i += 4) {
        anchor[i] = ax;
        anchor[i + 1] = ay;
        anchor[i + 2] = az;
        anchor[i + 3] = kind;
      }
    }
    g.setAttribute("aAnchor", new THREE.BufferAttribute(anchor, 4));
    const cast = o.cast ?? true;
    const receive = o.receive ?? true;
    const key = `${mat.uuid}|${zone}|${+cast}${+receive}|${g.attributes.color ? 1 : 0}`;
    let b = buckets.get(key);
    if (!b) buckets.set(key, (b = { mat, parent: o.roof ? roof : zone === "in" ? house : outside, zone, cast, receive, geos: [] }));
    b.geos.push(g);
  };

  const at: Kit["at"] = (x, z, ry, fn, y = 0) => {
    frames.push(new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z).premultiply(top()));
    try {
      fn();
    } finally {
      frames.pop();
    }
  };

  const corner = new THREE.Vector3();
  const collide: Kit["collide"] = (w, h, d, x, y, z) => {
    const box = new THREE.Box3();
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1])
      box.expandByPoint(corner.set(x + (sx * w) / 2, y + (sy * h) / 2, z + (sz * d) / 2).applyMatrix4(top()));
    colliders.push(box);
  };

  const tpl: Kit["tpl"] = (key, make) => {
    let g = templates.get(key);
    if (!g) {
      g = make();
      templates.set(key, g);
      tplSet.add(g);
    }
    return g;
  };

  /** Concatenate prepared pieces into one geometry, yielding every ~20k vertices. Disposes the pieces. */
  function* concat(geos: THREE.BufferGeometry[]): Generator<void, THREE.BufferGeometry> {
    let nv = 0;
    let ni = 0;
    for (const g of geos) {
      nv += g.attributes.position.count;
      ni += g.index!.count;
    }
    const colored = !!geos[0].attributes.color;
    const pos = new Float32Array(nv * 3);
    const nor = new Float32Array(nv * 3);
    const uv = new Float32Array(nv * 2);
    const col = colored ? new Float32Array(nv * 3) : null;
    const anc = new Int16Array(nv * 4);
    const idx = nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni);
    let vo = 0;
    let io = 0;
    let work = 0;
    for (const g of geos) {
      const n = g.attributes.position.count;
      pos.set(g.attributes.position.array as Float32Array, vo * 3);
      nor.set(g.attributes.normal.array as Float32Array, vo * 3);
      uv.set(g.attributes.uv.array as Float32Array, vo * 2);
      if (col) col.set(g.attributes.color.array as Float32Array, vo * 3);
      anc.set(g.attributes.aAnchor.array as Int16Array, vo * 4);
      const gi = g.index!.array;
      for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
      vo += n;
      io += gi.length;
      g.dispose();
      work += n;
      if (work > 20000) {
        work = 0;
        yield;
      }
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    out.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    if (col) out.setAttribute("color", new THREE.BufferAttribute(col, 3));
    out.setAttribute("aAnchor", new THREE.BufferAttribute(anc, 4));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }

  function* flush(): Generator<void, THREE.BufferGeometry[]> {
    const made: THREE.BufferGeometry[] = [];
    for (const b of buckets.values()) {
      const geo = b.geos.length === 1 ? b.geos[0] : yield* concat(b.geos);
      geo.computeBoundingSphere();
      geo.computeBoundingBox();
      const mesh = new THREE.Mesh(geo, b.mat);
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.receive;
      mesh.matrixAutoUpdate = false;
      mesh.userData.merged = true;
      mesh.userData.zone = b.zone;
      b.parent.add(mesh);
      made.push(geo);
      yield;
    }
    buckets.clear();
    for (const g of tplSet) g.dispose();
    tplSet.clear();
    templates.clear();
    return made;
  }

  const discard = () => {
    for (const b of buckets.values()) for (const g of b.geos) g.dispose();
    buckets.clear();
    for (const g of tplSet) g.dispose();
    tplSet.clear();
    templates.clear();
  };

  return {
    lite,
    discard,
    colliders,
    seg: (n) => (lite ? Math.max(6, Math.round(n * 0.55)) : n),
    put,
    at,
    collide,
    tpl,
    flush,
    piece: (k) => void (kind = k),
  };
}
