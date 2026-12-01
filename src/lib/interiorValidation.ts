/**
 * Placement validation for the interior configurator.
 *
 * The rules run on the server against the reconstruction's own room polygons,
 * so a client cannot place a sofa through a wall by editing the request. They
 * are pure functions so the same rules can run client-side for instant feedback
 * without the two ever disagreeing.
 */

export type Point = [number, number];

export interface RoomShape {
  id: number;
  floor: number;
  name: string;
  polygon: Point[];
  areaM2: number;
}

export interface PlacementFootprint {
  id?: string;
  x: number;
  z: number;
  rotationDeg: number;
  /** [width(x), height(y), depth(z)] in metres, as reported by the catalogue. */
  size: [number, number, number];
}

export interface DoorZone {
  x: number;
  z: number;
  /** Half-width of the clear zone either side of the opening centre. */
  radiusM?: number;
}

export interface PlacementCheck {
  ok: boolean;
  reason: string | null;
}

const EPS = 1e-6;
/** Furniture may touch a wall, so the footprint is allowed to reach the polygon edge. */
const WALL_TOLERANCE_M = 0.02;
const DOOR_CLEARANCE_M = 0.75;

export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersects =
      yi > point[1] !== yj > point[1] &&
      point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi || EPS) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Four corners of the rotated footprint, in world XZ. */
export function footprintCorners(placement: PlacementFootprint): Point[] {
  const halfW = Math.max(placement.size[0], 0.01) / 2;
  const halfD = Math.max(placement.size[2], 0.01) / 2;
  const theta = (placement.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const offsets: Point[] = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ];
  return offsets.map(([dx, dz]) => [
    placement.x + dx * cos - dz * sin,
    placement.z + dx * sin + dz * cos,
  ]);
}

export interface Aabb {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function footprintAabb(placement: PlacementFootprint): Aabb {
  const corners = footprintCorners(placement);
  const xs = corners.map((corner) => corner[0]);
  const zs = corners.map((corner) => corner[1]);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

export function aabbOverlap(a: Aabb, b: Aabb, tolerance = 0.01): boolean {
  return (
    a.minX < b.maxX - tolerance &&
    a.maxX > b.minX + tolerance &&
    a.minZ < b.maxZ - tolerance &&
    a.maxZ > b.minZ + tolerance
  );
}

/** Distance from a point to the nearest polygon edge, used for wall snapping UI. */
export function distanceToBoundary(point: Point, polygon: Point[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x1, z1] = polygon[j];
    const [x2, z2] = polygon[i];
    const dx = x2 - x1;
    const dz = z2 - z1;
    const lengthSq = dx * dx + dz * dz;
    const t =
      lengthSq < EPS
        ? 0
        : Math.max(0, Math.min(1, ((point[0] - x1) * dx + (point[1] - z1) * dz) / lengthSq));
    const px = x1 + t * dx;
    const pz = z1 + t * dz;
    best = Math.min(best, Math.hypot(point[0] - px, point[1] - pz));
  }
  return best;
}

/**
 * Validates one placement against a room.
 *
 * `existing` must exclude the placement being updated. `doors` may be empty when
 * the reconstruction did not record doorway positions; the polygon check still
 * keeps furniture inside the room, and the wall clearance below keeps it off the
 * opening line where doorways live.
 */
export function validatePlacement(
  placement: PlacementFootprint,
  room: RoomShape,
  existing: PlacementFootprint[],
  doors: DoorZone[] = [],
): PlacementCheck {
  if (!placement.size || placement.size.some((value) => !Number.isFinite(value))) {
    return { ok: false, reason: "This product has no usable dimensions." };
  }
  if (placement.size[0] <= 0 || placement.size[2] <= 0) {
    return { ok: false, reason: "This product has no usable dimensions." };
  }
  if (!Number.isFinite(placement.x) || !Number.isFinite(placement.z)) {
    return { ok: false, reason: "The placement position is not a number." };
  }
  if (placement.size[0] * placement.size[2] > room.areaM2) {
    return { ok: false, reason: "This product is larger than the room." };
  }

  const corners = footprintCorners(placement);
  const outside = corners.some((corner) => {
    if (pointInPolygon(corner, room.polygon)) return false;
    // Allow contact with the wall: only complain when it is meaningfully outside.
    return distanceToBoundary(corner, room.polygon) > WALL_TOLERANCE_M;
  });
  if (outside) {
    return { ok: false, reason: `That position is outside ${room.name || "the room"}.` };
  }

  const aabb = footprintAabb(placement);
  for (const other of existing) {
    if (placement.id && other.id && placement.id === other.id) continue;
    if (aabbOverlap(aabb, footprintAabb(other))) {
      return { ok: false, reason: "This overlaps another item. Move one of them first." };
    }
  }

  for (const door of doors) {
    const radius = door.radiusM ?? DOOR_CLEARANCE_M;
    const nearestX = Math.max(aabb.minX, Math.min(door.x, aabb.maxX));
    const nearestZ = Math.max(aabb.minZ, Math.min(door.z, aabb.maxZ));
    if (Math.hypot(door.x - nearestX, door.z - nearestZ) < radius) {
      return { ok: false, reason: "This would block a doorway. Leave the opening clear." };
    }
  }

  return { ok: true, reason: null };
}
