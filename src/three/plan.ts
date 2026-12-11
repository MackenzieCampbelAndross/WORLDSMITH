// Casa Verdant's plan as plain data: the tour world (world.ts) builds its shell from it and the hero's brick layer
// (bricks.ts) lays its masonry on the same lines, so the finished brick house and the clay house coincide.
// Metres, y up, front of the house = -z (porch and street), back = +z, west = -x, east = +x.

/** Interior finished floor level. */
export const FLOOR = 0.27;
/** Wall head, measured from the ground (y = 0). */
export const WALL_H = 4.0;
/** Perimeter and partition wall thickness. */
export const T_EXT = 0.28;
export const T_INT = 0.16;
/** The finished build's plaster colour (sRGB hex): warm, so the hand-off never reads as white on white. */
export const CLAY = 0xe0cdb0;
/** The table the house is built on, which the world's ground shows until colour reaches it (sRGB hex). */
export const CLAY_GROUND = 0xd6c8b0;

/** Opening along a run, in world coordinates along its axis; heights from y = 0. No sill (or sill ~0) = doorway. */
export interface Opening {
  a: number;
  b: number;
  sill?: number;
  head?: number;
}

/**
 * Axis-aligned wall run: along x at z = fixed (horizontal) or along z at x = fixed, from..to on the centreline.
 * Perimeter runs (ext) along x carry through the corners by half their thickness, so the outer corners close.
 */
export interface WallRun {
  horizontal: boolean;
  fixed: number;
  from: number;
  to: number;
  t: number;
  ext: boolean;
  openings: Opening[];
}

const run = (horizontal: boolean, fixed: number, from: number, to: number, openings: Opening[], ext = false): WallRun => ({
  horizontal,
  fixed,
  from,
  to,
  t: ext ? T_EXT : T_INT,
  ext,
  openings,
});

export const WALLS: readonly WallRun[] = [
  // perimeter
  run(true, -8.6, -6.6, 6.6, [
    { a: -5.9, b: -2.4, sill: 0.15, head: 3.6 },
    { a: -0.6, b: 0.6, head: 3.3 },
    { a: 2.4, b: 5.8, sill: 1.0, head: 3.5 },
  ], true),
  run(true, 8.6, -6.6, 6.6, [
    { a: -6.0, b: -4.9, sill: 1.3, head: 3.4 },
    { a: -4.2, b: -2.75, sill: 1.3, head: 3.4 }, // kitchen: over the sink, clear of the fridge
    { a: 0.2, b: 1.2, head: 3.2 },
    { a: 2.8, b: 5.9, sill: 0.95, head: 3.5 },
  ], true),
  run(false, -6.6, -8.6, 8.6, [
    { a: -7.7, b: -4.3, sill: 0.15, head: 3.6 },
    { a: -3.1, b: -0.1, sill: 0.9, head: 3.4 }, // centre mullion at z = −1.6, where the living/dining wall meets it
    { a: 5.0, b: 7.4, sill: 1.3, head: 3.4 },
  ], true),
  run(false, 6.6, -8.6, 8.6, [
    { a: -7.2, b: -4.6, sill: 1.0, head: 3.5 },
    { a: -2.3, b: -0.9, sill: 2.1, head: 3.4 },
    { a: 0.6, b: 2.8, sill: 0.95, head: 3.4 },
    { a: 4.6, b: 6.8, sill: 0.95, head: 3.4 },
  ], true),
  // partitions
  run(false, -1.8, -8.6, 8.6, [{ a: -6.4, b: -5.0, head: 3.4 }, { a: 6.5, b: 7.7, head: 3.2 }]),
  run(false, 1.8, -8.6, 8.6, [{ a: -5.2, b: -4.0, head: 3.2 }, { a: 1.4, b: 2.5, head: 3.2 }, { a: 4.8, b: 5.9, head: 3.2 }]),
  run(true, -1.6, -6.6, -1.8, [{ a: -4.9, b: -2.4, head: 3.4 }]),
  run(true, 4.0, -6.6, -1.8, [{ a: -4.1, b: -2.4, head: 3.4 }]),
  run(false, -4.5, 4.0, 8.6, [{ a: 6.5, b: 7.5, head: 3.2 }]),
  run(true, -2.8, 1.8, 6.6, [{ a: 2.7, b: 3.8, head: 3.2 }]),
  run(true, -0.2, 1.8, 6.6, []),
  run(true, 3.5, 1.8, 6.6, []),
];

/** Where a run's plaster actually spans along its axis (perimeter runs along x close the corners). */
export const span = (w: WallRun): [number, number] => (w.ext && w.horizontal ? [w.from - w.t / 2, w.to + w.t / 2] : [w.from, w.to]);

export type Finish = "stone" | "tile" | "wood";
/** Room floor plates (0.04 thick, top at 0.27): size w (x) by d (z), centred on x, z. */
export interface Plate {
  id: string;
  label: string;
  finish: Finish;
  w: number;
  d: number;
  x: number;
  z: number;
}

export const FLOORS: readonly Plate[] = [
  { id: "living", label: "Living", finish: "stone", w: 4.58, d: 6.78, x: -4.17, z: -5.07 },
  { id: "dining", label: "Dining", finish: "stone", w: 4.58, d: 5.44, x: -4.17, z: 1.2 },
  { id: "kitchen", label: "Kitchen", finish: "tile", w: 2.54, d: 4.38, x: -3.15, z: 6.27 },
  { id: "utility", label: "Utility", finish: "tile", w: 1.88, d: 4.38, x: -5.52, z: 6.27 },
  { id: "foyer", label: "Foyer", finish: "stone", w: 3.44, d: 6.78, x: 0, z: -5.07 },
  { id: "hall", label: "Hall", finish: "stone", w: 3.44, d: 2.64, x: 0, z: -0.2 },
  { id: "passage", label: "Passage", finish: "stone", w: 3.44, d: 7.18, x: 0, z: 4.87 },
  { id: "master", label: "Master", finish: "wood", w: 4.58, d: 5.58, x: 4.17, z: -5.67 },
  { id: "masterbath", label: "Bath", finish: "tile", w: 4.58, d: 2.44, x: 4.17, z: -1.5 },
  { id: "bed3", label: "Bed 3", finish: "wood", w: 4.58, d: 3.54, x: 4.17, z: 1.65 },
  { id: "bed2", label: "Bed 2", finish: "wood", w: 4.58, d: 4.88, x: 4.17, z: 6.02 },
];
export const PLATE_Y = 0.25;
export const PLATE_H = 0.04;

/** Box centred on x, y, z. */
export interface Block {
  w: number;
  h: number;
  d: number;
  x: number;
  y: number;
  z: number;
}

/** Travertine plinth and the screed on it. */
export const PLINTH: Block = { w: 13.9, h: 0.2, d: 17.9, x: 0, y: 0.1, z: 0 };
export const SCREED: Block = { w: 13.5, h: 0.06, d: 17.5, x: 0, y: 0.22, z: 0 };

/** Covered porch: deck, two steps down to the walk, column bases and turned columns. */
export const PORCH = {
  deck: { w: 6.8, h: 0.1, d: 2.7, x: 0, y: 0.24, z: -9.95 } as Block,
  steps: [
    { w: 6.4, h: 0.14, d: 0.5, x: 0, y: 0.12, z: -11.55 },
    { w: 6.0, h: 0.1, d: 0.4, x: 0, y: 0.05, z: -11.95 },
  ] as readonly Block[],
  columns: [-2.9, 2.9].map((x) => ({ x, z: -10.9 })),
  base: { w: 0.46, h: 0.14, d: 0.46, y: 0.36 },
  /** Turned column profile [radius, height], standing at y = 0.43. */
  profile: [[0.2, 0], [0.2, 0.14], [0.15, 0.2], [0.14, 0.4], [0.125, 3.3], [0.15, 3.42], [0.19, 3.5], [0.19, 3.6]] as [number, number][],
  columnY: 0.43,
};

/** Front door, swung open inward against the east jamb. */
export const DOOR: Block = { w: 0.06, h: 3.05, d: 1.14, x: 0.62, y: 1.8, z: -8.02 };

/** Travertine piers flanking the entry and on the east face. */
export const PIERS: readonly Block[] = [
  { w: 1.3, h: 4.0, d: 0.08, x: 1.55, y: 2.0, z: -8.75 },
  { w: 1.3, h: 4.0, d: 0.08, x: -1.65, y: 2.0, z: -8.75 },
  { w: 0.08, h: 4.0, d: 1.7, x: 6.75, y: 2.0, z: -3.35 },
];

/** Cedar slat screen west of the entry, and the fascia over it. */
export const SCREEN = { count: 9, x0: -2.95, pitch: 0.13, y: 2.05, z: -8.79, w: 0.05, h: 3.9, d: 0.07 };
export const FASCIA: Block = { w: 2.7, h: 0.36, d: 0.16, x: -1.75, y: 3.95, z: -8.82 };

/** Window frame section, as world.ts builds the glazing. */
export const GLAZING = { frame: 0.055, depth: 0.09, inset: 0.025, mullion: 0.045, mullionDepth: 0.07, bay: 1.35, transomOver: 2.6 };

// ---------------------------------------------------------------------------------------------------------------
// Opening camera: the tour's first frame and the pose the brick build ends on.

type P3 = readonly [number, number, number];
export const OPENING: { pos: P3; target: P3 } = { pos: [12.8, 23.2, -18.8], target: [0, 0.8, -1.2] };

/** Vertical field of view (deg): wider on portrait screens. */
export const fov = (aspect: number) => (aspect < 1 ? 65 : 55);

/** Distance scale on narrow screens so the whole model stays in frame (rounded so resizes rarely change it). */
export const fit = (aspect: number) => Math.round(Math.min(1.6, Math.max(1, (1.6 / aspect) ** 0.35)) * 20) / 20;

/** The opening pose for a screen aspect: target, eye pulled back along the opening direction by fit, and FOV. */
export function openingPose(aspect: number): { pos: [number, number, number]; target: [number, number, number]; fov: number } {
  const k = fit(aspect);
  const [tx, ty, tz] = OPENING.target;
  const [px, py, pz] = OPENING.pos;
  return { pos: [tx + (px - tx) * k, ty + (py - ty) * k, tz + (pz - tz) * k], target: [tx, ty, tz], fov: fov(aspect) };
}
