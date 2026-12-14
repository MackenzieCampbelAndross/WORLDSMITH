// Furniture and fittings for the tour world, built from rounded boxes and turned profiles. Every builder
// works in the kit's current local frame (floor at FLOOR) and queues pieces for the static merge.
import * as THREE from "three";
import type { Kit } from "./kit";
import type { Materials } from "./materials";
import { lathe, rbox, soft, spline, taperTube } from "./shapes";

import { FLOOR, WALL_H } from "./plan";

export { FLOOR, WALL_H } from "./plan";

/** Underside of the ceiling panels world.ts hangs in the living, dining, foyer/hall, master, bed 3 and bed 2 (WALL_H - 0.02 - 0.03). */
export const CEIL_PANEL = WALL_H - 0.05;
/** Curtain plane to wall face: callers place a panel this far in front of the wall. */
export const CURTAIN_GAP = 0.06;

export type Facing = "-x" | "+x" | "-z" | "+z";
/** Rotation that turns a piece built with its back to local −z so its back faces `back`. */
export const turn = (back: Facing) => (back === "-z" ? 0 : back === "+z" ? Math.PI : back === "-x" ? Math.PI / 2 : -Math.PI / 2);

export type Furniture = ReturnType<typeof createFurniture>;

export function createFurniture(k: Kit, M: Materials) {
  const { put, tpl } = k;
  const S3 = k.lite ? 2 : 3;
  const S4 = k.lite ? 2 : 4;
  const R = (n: number) => k.seg(n);
  const W = 4; // weave tiles per metre
  const G = 1.2; // wood grain tiles per metre

  /** Soft cushion: boxy in plan, puffed through its thickness (`puff` 0..0.5 rounds it further). */
  const pillow = (w: number, h: number, d: number, puff = 0.35) => {
    const key = `pil${w}|${h}|${d}|${puff}`;
    return tpl(key, () => soft(w, h, d, 0.22 + puff * 0.25, 0.55 + puff, 0.22 + puff * 0.25, k.lite ? 16 : 28, k.lite ? 10 : 18));
  };

  /** Tapered turned leg standing on y = 0 of its placement. */
  const leg = (h: number, top: number, foot: number) =>
    tpl(`leg${h}|${top}|${foot}`, () =>
      lathe([[0, 0], [foot, 0], [foot * 1.04, 0.012], [(top + foot) * 0.52, h * 0.55], [top, h - 0.012], [top * 0.94, h], [0, h]], R(16)),
    );

  const legs4 = (w: number, d: number, inset: number, h: number, top: number, foot: number, mat: THREE.Material, y = FLOOR, splay = 0) => {
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        put(leg(h, top, foot), mat, [sx * (w / 2 - inset), y, sz * (d / 2 - inset)], { r: [-sz * splay, 0, sx * splay], uv: G });
  };

  // ---------------------------------------------------------------- seating
  /** Sofa / armchair, back to local −z, centred on the origin. `accent`: scatter cushions. */
  const sofa = (w: number, d: number, fabric: THREE.Material, o: { legH?: number; seats?: number; accent?: THREE.Material[]; legMat?: THREE.Material } = {}) => {
    const legH = o.legH ?? 0.1;
    const y0 = FLOOR + legH;
    const arm = 0.17;
    const back = 0.2;
    legs4(w, d, 0.09, legH, 0.024, 0.016, o.legMat ?? M.walnut);
    put(rbox(w, 0.16, d, 0.035, S3), fabric, [0, y0 + 0.08, 0], { uv: W });
    put(rbox(w, 0.54, back, 0.07, S4), fabric, [0, y0 + 0.16 + 0.27, -d / 2 + back / 2], { uv: W });
    for (const sx of [-1, 1]) put(rbox(arm, 0.5, d, 0.075, S4), fabric, [sx * (w / 2 - arm / 2), y0 + 0.25, 0], { uv: W });
    const n = o.seats ?? Math.max(1, Math.round((w - 2 * arm) / 0.8));
    const cw = (w - 2 * arm) / n;
    const sd = d - back - 0.02;
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + arm + cw * (i + 0.5);
      put(pillow(cw - 0.012, 0.15, sd, 0.12), fabric, [x, y0 + 0.16 + 0.075, -d / 2 + back + sd / 2], { uv: W });
      put(pillow(cw - 0.02, 0.17, 0.44, 0.18), fabric, [x, y0 + 0.31 + 0.22, -d / 2 + back + 0.12], { r: [-Math.PI / 2 - 0.16, 0, 0], uv: W });
    }
    (o.accent ?? []).forEach((mat, i, all) => {
      const x = (i - (all.length - 1) / 2) * Math.min(0.55, (w - 2 * arm) / all.length);
      put(pillow(0.44, 0.13, 0.44, 0.3), mat, [x, y0 + 0.31 + 0.22, -d / 2 + back + 0.3], { r: [-Math.PI / 2 - 0.3, (i % 2 ? 1 : -1) * 0.12, 0], uv: W });
    });
    k.collide(w, 0.8, d, 0, FLOOR + 0.4, 0);
  };

  /** Dining / desk chair: oak frame, upholstered seat, curved back. Faces local +z. */
  const chair = (seat: THREE.Material) => {
    const h = 0.47;
    legs4(0.44, 0.44, 0.04, h - 0.03, 0.02, 0.014, M.oak, FLOOR, 0.04);
    put(rbox(0.46, 0.035, 0.45, 0.012, S3), M.oak, [0, FLOOR + h - 0.015, 0], { uv: G });
    put(pillow(0.42, 0.05, 0.41, 0.25), seat, [0, FLOOR + h + 0.028, 0.01], { uv: W });
    for (const sx of [-1, 1]) put(leg(0.42, 0.016, 0.018), M.oak, [sx * 0.19, FLOOR + h, -0.2], { r: [-0.08, 0, 0], uv: G });
    // curved back rail: a thin slab bent around the sitter
    const g = rbox(0.44, 0.13, 0.03, 0.012, S3);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) + (p.getX(i) / 0.22) ** 2 * 0.05);
    g.computeVertexNormals();
    put(g, M.oak, [0, FLOOR + h + 0.36, -0.22], { r: [-0.1, 0, 0], uv: G });
    k.collide(0.46, 0.9, 0.48, 0, FLOOR + 0.45, -0.01);
  };

  // ---------------------------------------------------------------- tables and storage
  /** Table: rounded top at height `h`, four tapered legs. */
  const table = (w: number, d: number, h: number, top: THREE.Material, legMat: THREE.Material, thick = 0.045) => {
    put(rbox(w, thick, d, Math.min(0.02, thick * 0.45), S3), top, [0, FLOOR + h - thick / 2, 0], { uv: G });
    legs4(w, d, 0.09, h - thick, 0.03, 0.02, legMat);
    k.collide(w, h, d, 0, FLOOR + h / 2, 0);
  };

  /** Cabinet with door or drawer fronts on local +z, sitting on a recessed plinth. */
  const cabinet = (w: number, h: number, d: number, body: THREE.Material, o: { doors?: number; drawers?: number; front?: THREE.Material; top?: THREE.Material; plinth?: number; y?: number; pull?: "bar" | "knob" | "none" } = {}) => {
    const y = o.y ?? FLOOR;
    const plinth = o.plinth ?? 0.06;
    const front = o.front ?? body;
    if (plinth > 0) put(rbox(w - 0.06, plinth, d - 0.06, 0.005, 1), M.black, [0, y + plinth / 2, -0.02], { cast: false });
    const bh = h - plinth;
    put(rbox(w, bh, d - 0.02, 0.012, S3), body, [0, y + plinth + bh / 2, -0.01], { uv: G });
    const n = o.drawers ?? 0;
    const doors = o.doors ?? (n ? 0 : Math.max(1, Math.round(w / 0.55)));
    const gap = 0.004;
    const fz = d / 2 - 0.004;
    const pull = o.pull ?? "bar";
    if (doors) {
      const dw = w / doors;
      for (let i = 0; i < doors; i++) {
        const x = -w / 2 + dw * (i + 0.5);
        put(rbox(dw - gap * 2, bh - gap * 2, 0.02, 0.006, 2), front, [x, y + plinth + bh / 2, fz], { uv: G });
        if (pull === "bar") put(tpl("pullV", () => rbox(0.012, 0.16, 0.016, 0.005, 2)), M.brass, [x + (i % 2 ? -1 : 1) * (dw / 2 - 0.05), y + plinth + bh - Math.min(0.2, bh * 0.25), fz + 0.02]);
      }
    }
    if (n) {
      const dh = bh / n;
      for (let i = 0; i < n; i++) {
        const yy = y + plinth + dh * (i + 0.5);
        put(rbox(w - gap * 2, dh - gap * 2, 0.02, 0.006, 2), front, [0, yy, fz], { uv: G });
        if (pull === "bar") put(tpl("pullH", () => rbox(0.18, 0.012, 0.016, 0.005, 2)), M.brass, [0, yy + dh * 0.2, fz + 0.02]);
        else if (pull === "knob") put(tpl("knob", () => new THREE.SphereGeometry(0.018, R(12), R(8))), M.brass, [0, yy, fz + 0.02]);
      }
    }
    if (o.top) put(rbox(w + 0.02, 0.03, d + 0.02, 0.008, S3), o.top, [0, y + h + 0.015, 0], { uv: 1 });
    k.collide(w, h, d, 0, y + h / 2, 0);
  };

  const wardrobe = (w: number, d: number) => {
    cabinet(w, 2.5, d, M.oak, { front: M.oak, plinth: 0.07, pull: "none" });
    const n = Math.max(2, Math.round(w / 0.55));
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + (w / n) * (i + 0.5) + (i % 2 ? -1 : 1) * (w / n / 2 - 0.045);
      put(tpl("pullTall", () => rbox(0.014, 0.6, 0.02, 0.006, 2)), M.walnut, [x, FLOOR + 1.3, d / 2 + 0.02]);
    }
    put(rbox(w + 0.02, 0.03, d + 0.02, 0.01, 2), M.walnut, [0, FLOOR + 2.515, 0]);
  };

  // ---------------------------------------------------------------- beds
  const bed = (w: number, l: number, o: { accent: THREE.Material[]; throwMat: THREE.Material }) => {
    const top = FLOOR + 0.1 + 0.24 + 0.22;
    legs4(w, l, 0.1, 0.1, 0.03, 0.022, M.walnut);
    put(rbox(w + 0.04, 0.24, l, 0.03, S3), M.oak, [0, FLOOR + 0.22, 0], { uv: G });
    put(pillow(w - 0.06, 0.22, l - 0.08, 0.06), M.linen, [0, FLOOR + 0.45, 0.02], { uv: W });
    // duvet over the foot two-thirds: a soft slab that swallows the mattress top and drapes down the
    // sides; a turned-back roll at its head; a throw wrapped across the foot
    const ld = l * 0.7;
    const zd = l / 2 - ld / 2 + 0.03;
    put(soft(w + 0.08, 0.34, ld, 0.12, 0.22, 0.12, 40, 24), M.linen, [0, top + 0.055 - 0.17, zd], { uv: W });
    put(soft(w + 0.1, 0.1, 0.26, 0.15, 0.7, 0.7, 32, 16), M.linen, [0, top + 0.07, l / 2 - ld + 0.12], { uv: W });
    put(soft(w + 0.12, 0.36, 0.55, 0.1, 0.2, 0.25, 32, 20), o.throwMat, [0, top + 0.07 - 0.18, l / 2 - 0.36], { uv: W });
    // sleeping pillows against the headboard, scatter cushions in front
    for (const sx of [-1, 1]) put(pillow(w * 0.42, 0.15, 0.5, 0.35), M.linen, [sx * w * 0.235, top + 0.25, -l / 2 + 0.16], { r: [Math.PI / 2 - 0.35, 0, 0], uv: W });
    o.accent.forEach((mat, i, all) => {
      const x = (i - (all.length - 1) / 2) * 0.52;
      const lumbar = all.length === 3 && i === 1;
      put(lumbar ? pillow(0.56, 0.12, 0.3, 0.3) : pillow(0.44, 0.13, 0.44, 0.3), mat, [x, top + (lumbar ? 0.15 : 0.22), -l / 2 + (lumbar ? 0.34 : 0.32)], { r: [Math.PI / 2 - 0.35, 0, 0], uv: W });
    });
    // channel-tufted headboard on a walnut backing board
    const hw = w + 0.24;
    const hh = 1.05;
    const n = Math.round(hw / 0.15);
    const cw = hw / n;
    for (let i = 0; i < n; i++) put(tpl(`chan${cw.toFixed(3)}`, () => rbox(cw - 0.004, hh, 0.1, 0.045, S3)), M.sand, [-hw / 2 + cw * (i + 0.5), FLOOR + 0.12 + hh / 2, -l / 2 - 0.05], { uv: W });
    put(rbox(hw + 0.04, hh + 0.04, 0.04, 0.01, 2), M.walnut, [0, FLOOR + 0.12 + hh / 2, -l / 2 - 0.12], { uv: G });
    k.collide(w + 0.1, 0.7, l + 0.2, 0, FLOOR + 0.35, -0.05);
  };

  // ---------------------------------------------------------------- lighting
  const tableLamp = (h = 0.5) => {
    put(lathe(spline([[0.0, 0], [0.07, 0.005], [0.1, 0.08], [0.085, 0.19], [0.03, 0.27], [0.022, 0.3]], R(10)), R(24)), M.ceramic, [0, 0, 0]);
    put(new THREE.CylinderGeometry(0.008, 0.008, h - 0.11, 8), M.brass, [0, 0.3 + (h - 0.11) / 2, 0]);
    for (const a of [0, Math.PI / 2]) put(new THREE.BoxGeometry(0.26, 0.006, 0.006), M.brass, [0, h + 0.19, 0], { r: [0, a, 0] });
    put(lathe([[0.17, 0], [0.13, 0.22]], R(32)), M.shade, [0, h - 0.02, 0], { cast: false });
  };

  const floorLamp = () => {
    put(lathe([[0, 0], [0.17, 0], [0.175, 0.012], [0.16, 0.03], [0, 0.035]], R(28)), M.black, [0, FLOOR, 0]);
    put(new THREE.CylinderGeometry(0.011, 0.011, 1.71, 10), M.brass, [0, FLOOR + 0.025 + 1.71 / 2, 0]);
    for (const a of [0, Math.PI / 2]) put(new THREE.BoxGeometry(0.4, 0.006, 0.006), M.brass, [0, FLOOR + 1.73, 0], { r: [0, a, 0] });
    put(lathe([[0.24, 0], [0.2, 0.32]], R(32)), M.shade, [0, FLOOR + 1.42, 0], { cast: false });
  };

  /**
   * Flush ceiling dome (roof group: hidden in the dollhouse views).
   * `ceil`: underside of the ceiling over (x, z): CEIL_PANEL in rooms with a ceiling panel (world.ts), WALL_H elsewhere.
   */
  const ceilingLamp = (x: number, z: number, r = 0.18, ceil = CEIL_PANEL) => {
    put(lathe([[0.06, 0], [0.065, 0.04]], R(20)), M.paint, [x, ceil - 0.04, z], { roof: true, cast: false });
    put(lathe(spline([[0, 0], [r * 0.6, r * 0.06], [r * 0.92, r * 0.32], [r, r * 0.62]], 8), R(32)), M.shade, [x, ceil - 0.1 - r * 0.62, z], { roof: true, cast: false });
    const stem = 0.06 + r * 0.62; // canopy to the bowl's base: the bowl hangs on it
    put(new THREE.CylinderGeometry(0.004, 0.004, stem, 6), M.brass, [x, ceil - 0.04 - stem / 2, z], { roof: true, cast: false });
  };

  const downlight = (x: number, z: number, ceil = CEIL_PANEL) => {
    put(tpl("dlTrim", () => lathe([[0.04, 0], [0.085, 0], [0.085, 0.008], [0.06, 0.012]], R(20))), M.black, [x, ceil - 0.012, z], { roof: true, cast: false, receive: false });
    put(tpl("dlLens", () => new THREE.CircleGeometry(0.058, R(20)).rotateX(Math.PI / 2)), M.lampWarm, [x, ceil - 0.008, z], { roof: true, cast: false, receive: false });
  };

  const pendant = (x: number, z: number, drop: number) => {
    put(new THREE.CylinderGeometry(0.004, 0.004, drop - 0.05, 6), M.black, [x, CEIL_PANEL - (drop - 0.05) / 2, z], { roof: true, cast: false });
    put(new THREE.CylinderGeometry(0.05, 0.05, 0.02, R(16)), M.black, [x, CEIL_PANEL - 0.01, z], { roof: true, cast: false }); // canopy
    const y = WALL_H - drop - 0.2;
    put(lathe(spline([[0.02, 0.2], [0.05, 0.19], [0.13, 0.1], [0.19, 0.0]], 10), R(36)), M.brass, [x, y, z], { roof: true });
    put(tpl("bulb", () => new THREE.SphereGeometry(0.045, R(16), R(10))), M.lampWarm, [x, y + 0.02, z], { roof: true, cast: false });
    put(new THREE.CylinderGeometry(0.022, 0.022, 0.04, R(12)), M.brass, [x, y + 0.2, z], { roof: true });
  };

  // ---------------------------------------------------------------- textiles
  /** Pleated curtain panel hanging along the local x axis, `len` wide, hem just above the floor. */
  const curtain = (len: number, h: number, mat: THREE.Material) => {
    const folds = Math.max(3, Math.round(len / 0.11));
    const g = new THREE.PlaneGeometry(len, h, k.lite ? folds * 2 : folds * 4, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(((p.getX(i) + len / 2) / len) * folds * Math.PI * 2) * 0.035);
    g.computeVertexNormals();
    put(g, mat, [0, FLOOR + 0.02 + h / 2, 0], { uv: W });
    const ry = FLOOR + 0.02 + h; // rod through the top hem
    put(new THREE.CylinderGeometry(0.012, 0.012, len + 0.2, 10), M.brass, [0, ry, 0], { r: [0, 0, Math.PI / 2] });
    for (const sx of [-1, 1]) put(new THREE.CylinderGeometry(0.008, 0.008, CURTAIN_GAP, 8), M.brass, [sx * (len / 2 + 0.05), ry, -CURTAIN_GAP / 2], { r: [Math.PI / 2, 0, 0] });
  };

  const rug = (w: number, d: number, mat: THREE.Material = M.rug) => {
    put(rbox(w, 0.014, d, 0.006, 2), mat, [0, FLOOR + 0.008, 0], { cast: false });
  };

  // ---------------------------------------------------------------- accessories
  const vase = (h: number, mat: THREE.Material = M.ceramic, r = h * 0.32) =>
    put(lathe(spline([[0, 0], [r * 0.7, 0.002], [r, h * 0.35], [r * 0.55, h * 0.8], [r * 0.45, h * 0.95], [r * 0.5, h]], R(12)), R(24)), mat, [0, 0, 0]);
  const bowl = (r: number, mat: THREE.Material = M.ceramic) =>
    put(lathe([[0, 0], [r * 0.45, 0], [r * 0.85, r * 0.25], [r, r * 0.45], [r * 0.95, r * 0.47], [r * 0.8, r * 0.28], [0, r * 0.1]], R(28)), mat, [0, 0, 0]);
  const plate = (r: number) => put(tpl(`plate${r}`, () => lathe([[0, 0], [r * 0.6, 0], [r * 0.75, 0.008], [r, 0.018], [r * 0.97, 0.021], [r * 0.72, 0.011], [0, 0.009]], R(28))), M.porcelain, [0, 0, 0]);
  const books = (n: number, seed: number) => {
    const mats = [M.art1, M.art2, M.art3, M.paper];
    let y = 0;
    for (let i = 0; i < n; i++) {
      const t = 0.025 + ((seed + i * 7) % 3) * 0.008;
      put(rbox(0.24 - i * 0.012, t, 0.17 - i * 0.008, 0.003, 1), mats[(seed + i) % 4], [0, y + t / 2, 0], { r: [0, ((seed + i) % 5) * 0.07 - 0.14, 0] });
      y += t;
    }
  };
  /** Gooseneck tap rising from (0, 0, 0) and arching toward +z. */
  const tap = (h: number, reach: number, mat: THREE.Material = M.brass) => {
    const c = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, h * 0.75, 0), new THREE.Vector3(0, h, reach * 0.35), new THREE.Vector3(0, h * 0.86, reach)]);
    put(taperTube(c, () => 0.011, R(16), R(8)), mat, [0, 0, 0]);
    put(lathe([[0.026, 0], [0.024, 0.03], [0.014, 0.04]], R(16)), mat, [0, 0, 0]);
  };

  return { pillow, legs4, sofa, chair, table, cabinet, wardrobe, bed, tableLamp, floorLamp, ceilingLamp, downlight, pendant, curtain, rug, vase, bowl, plate, books, tap };
}

