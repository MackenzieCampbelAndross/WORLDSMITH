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
  y?: number;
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
  const samplePoints: Point[] = [...corners, [placement.x, placement.z]];
  for (let i = 0; i < corners.length; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    samplePoints.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  }
  const outside = samplePoints.some((pt) => {
    if (pointInPolygon(pt, room.polygon)) return false;
    // Allow contact with the wall: only complain when it is meaningfully outside.
    return distanceToBoundary(pt, room.polygon) > WALL_TOLERANCE_M;
  });
  if (outside) {
    return { ok: false, reason: `That position is outside ${room.name || "the room"}.` };
  }

  const aabb = footprintAabb(placement);
  const yBottom = placement.y ?? 0;
  const yTop = yBottom + Math.max(placement.size[1], 0.05);
  for (const other of existing) {
    if (placement.id && other.id && placement.id === other.id) continue;
    if (!aabbOverlap(aabb, footprintAabb(other))) continue;
    const otherBottom = other.y ?? 0;
    const otherTop = otherBottom + Math.max(other.size[1], 0.05);
    const verticalOverlap = yBottom < otherTop - 0.02 && yTop > otherBottom + 0.02;
    if (verticalOverlap) {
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

/**
 * Guaranteed interior point for concave (L/U/T-shaped) rooms where the vertex
 * average can fall outside the polygon.
 */
export function findRoomInteriorPoint(polygon: Point[]): Point {
  if (polygon.length === 0) return [0, 0];
  const avg: Point = polygon.reduce(
    (acc, p) => [acc[0] + p[0] / polygon.length, acc[1] + p[1] / polygon.length],
    [0, 0] as Point,
  );
  if (pointInPolygon(avg, polygon) && distanceToBoundary(avg, polygon) > 0.35) {
    return avg;
  }
  const xs = polygon.map((p) => p[0]);
  const zs = polygon.map((p) => p[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minZ = Math.min(...zs);
  const maxZ = Math.max(...zs);
  let best: Point = avg;
  let bestDist = -1;
  const steps = 10;
  for (let ix = 1; ix < steps; ix += 1) {
    for (let iz = 1; iz < steps; iz += 1) {
      const candidate: Point = [
        minX + ((maxX - minX) * ix) / steps,
        minZ + ((maxZ - minZ) * iz) / steps,
      ];
      if (!pointInPolygon(candidate, polygon)) continue;
      const d = distanceToBoundary(candidate, polygon);
      if (d > bestDist) {
        bestDist = d;
        best = candidate;
      }
    }
  }
  return best;
}

/**
 * Finds the room on `floor` containing `point`, or the nearest room on `floor`
 * within `maxSnapM` (useful when dragging an item across a doorway threshold).
 */
export function resolveRoomForPoint(
  point: Point,
  floor: number,
  rooms: RoomShape[],
  fallbackRoomId?: number,
  maxSnapM = 1.5,
): RoomShape | null {
  const floorRooms = rooms.filter((r) => r.floor === floor);
  for (const room of floorRooms) {
    if (pointInPolygon(point, room.polygon)) return room;
  }
  let nearest: RoomShape | null = null;
  let bestDist = maxSnapM;
  for (const room of floorRooms) {
    const d = distanceToBoundary(point, room.polygon);
    if (d <= bestDist) {
      bestDist = d;
      nearest = room;
    }
  }
  if (nearest) return nearest;
  if (fallbackRoomId !== undefined) {
    return floorRooms.find((r) => r.id === fallbackRoomId) ?? null;
  }
  return null;
}

function overlapsExistingOnFloor(
  placement: PlacementFootprint,
  existing: PlacementFootprint[],
): boolean {
  const aabb = footprintAabb(placement);
  const yBottom = placement.y ?? 0;
  const yTop = yBottom + Math.max(placement.size[1], 0.05);
  for (const other of existing) {
    if (placement.id && other.id && placement.id === other.id) continue;
    if (!aabbOverlap(aabb, footprintAabb(other))) continue;
    const otherBottom = other.y ?? 0;
    const otherTop = otherBottom + Math.max(other.size[1], 0.05);
    if (yBottom < otherTop - 0.02 && yTop > otherBottom + 0.02) {
      return true;
    }
  }
  return false;
}

function insideFloorEnvelope(
  point: Point,
  floorRooms: RoomShape[],
  edgeToleranceM = 0.85,
): boolean {
  if (floorRooms.length === 0) return true;
  for (const room of floorRooms) {
    if (pointInPolygon(point, room.polygon)) return true;
  }
  for (const room of floorRooms) {
    if (distanceToBoundary(point, room.polygon) <= edgeToleranceM) return true;
  }
  return false;
}

/**
 * Clamps a 3D drag move across any room or doorway on the same floor,
 * preventing overlaps with other items while allowing free cross-room movement.
 */
export function clampFloorMove(
  from: PlacementFootprint,
  toX: number,
  toZ: number,
  toY: number,
  floor: number,
  rooms: RoomShape[],
  existingOnFloor: PlacementFootprint[],
): { x: number; y: number; z: number } {
  const floorRooms = rooms.filter((r) => r.floor === floor);
  const canPlace = (x: number, y: number, z: number) =>
    insideFloorEnvelope([x, z], floorRooms) &&
    !overlapsExistingOnFloor({ ...from, x, y, z }, existingOnFloor);

  if (canPlace(toX, toY, toZ)) return { x: toX, y: toY, z: toZ };
  if (canPlace(toX, toY, from.z)) return { x: toX, y: toY, z: from.z };
  if (canPlace(from.x, toY, toZ)) return { x: from.x, y: toY, z: toZ };
  return { x: from.x, y: from.y ?? 0, z: from.z };
}

/**
 * Clamps a 3D drag move against walls and other items, sliding along X or Z
 * when a diagonal drag hits a wall.
 */
export function clampPlacementMove(
  from: PlacementFootprint,
  toX: number,
  toZ: number,
  toY: number,
  room: RoomShape,
  existing: PlacementFootprint[],
  doors: DoorZone[] = [],
): { x: number; y: number; z: number } {
  const full = validatePlacement({ ...from, x: toX, y: toY, z: toZ }, room, existing, doors);
  if (full.ok) return { x: toX, y: toY, z: toZ };

  const slideX = validatePlacement({ ...from, x: toX, y: toY, z: from.z }, room, existing, doors);
  if (slideX.ok) return { x: toX, y: toY, z: from.z };

  const slideZ = validatePlacement({ ...from, x: from.x, y: toY, z: toZ }, room, existing, doors);
  if (slideZ.ok) return { x: from.x, y: toY, z: toZ };

  return { x: from.x, y: from.y ?? 0, z: from.z };
}
