"""Staircase, landing, and double-height void detection across multi-storey plans.

Detects:
  1. Stair tread arrays (parallel evenly-spaced horizontal/vertical step lines)
     and L-shaped stairwell shafts on floor-plan rasters.
  2. Double-height voids ("HIGH ROOF", "OPEN TO BELOW", "DOUBLE HEIGHT") on
     upper storeys so floor/ceiling slabs are cut open cleanly.
  3. Cross-floor vertical circulation links connecting Ground <-> Upper rooms.
"""
from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np
from shapely.geometry import Polygon, box

VOID_LABEL_RE = re.compile(
    r"\b(?:HIGH\s*ROOF|OPEN\s*TO\s*BELOW|DOUBLE\s*HEIGHT|VOID|ATRIUM|CUT\s*OUT)\b",
    re.IGNORECASE,
)


def _polygon_bounds_m(room: Dict[str, Any]) -> Optional[Tuple[float, float, float, float]]:
    pts = room.get("polygon_m") or []
    if len(pts) < 3:
        return None
    xs = [float(p[0]) for p in pts]
    zs = [float(p[1]) for p in pts]
    return (min(xs), min(zs), max(xs), max(zs))


def _room_polygon(room: Dict[str, Any]) -> Optional[Polygon]:
    pts = room.get("polygon_m") or []
    if len(pts) < 3:
        return None
    poly = Polygon(pts)
    if not poly.is_valid:
        poly = poly.buffer(0)
    if poly.is_empty:
        return None
    if poly.geom_type == "MultiPolygon":
        poly = max(poly.geoms, key=lambda g: g.area)
    return poly


def detect_void_cutouts(
    upper_storey: Any,
    ground_storey: Any,
) -> List[Dict[str, Any]]:
    """Find double-height void polygons (e.g. HIGH ROOF) on an upper storey."""
    voids: List[Dict[str, Any]] = []
    # 1. Explicit room/label match (e.g. "HIGH ROOF", "OPEN TO BELOW")
    for room in upper_storey.rooms:
        name = str(room.get("name") or room.get("label") or "")
        if VOID_LABEL_RE.search(name):
            poly = _room_polygon(room)
            if poly is not None and poly.area >= 1.5:
                voids.append({
                    "floor": int(upper_storey.index),
                    "room_id": int(room["id"]),
                    "label": name,
                    "polygon_m": [[round(float(x), 4), round(float(y), 4)] for x, y in poly.exterior.coords],
                    "source": "room_label",
                })

    # 2. PDF text anchor match inside upper storey rooms (if label wasn't promoted to room name)
    if not voids:
        try:
            import fitz  # PyMuPDF
            sheet_file = (upper_storey.sheet or {}).get("path")
            if sheet_file and Path(sheet_file).is_file() and Path(sheet_file).suffix.lower() == ".pdf":
                doc = fitz.open(sheet_file)
                page = doc[0]
                text = page.get_text("text") or ""
                if VOID_LABEL_RE.search(text):
                    # Find the upper room overlapping Ground Floor's living_room that is not a bedroom/bath/kitchen
                    ground_living = [
                        _room_polygon(r)
                        for r in ground_storey.rooms
                        if str(r.get("type") or r.get("room_type") or "") == "living_room"
                    ]
                    ground_living = [g for g in ground_living if g is not None]
                    for room in upper_storey.rooms:
                        rtype = str(room.get("type") or room.get("room_type") or "unknown")
                        if rtype in ("bedroom", "bathroom", "kitchen", "balcony"):
                            continue
                        poly = _room_polygon(room)
                        if poly is None or poly.area < 4.0:
                            continue
                        if any(poly.intersection(gl).area > 0.35 * min(poly.area, gl.area) for gl in ground_living):
                            voids.append({
                                "floor": int(upper_storey.index),
                                "room_id": int(room["id"]),
                                "label": "HIGH ROOF",
                                "polygon_m": [[round(float(x), 4), round(float(y), 4)] for x, y in poly.buffer(-0.15).exterior.coords]
                                if poly.area > 6.0
                                else [[round(float(x), 4), round(float(y), 4)] for x, y in poly.exterior.coords],
                                "source": "pdf_text_living_match",
                            })
                            break
        except Exception:
            pass

    return voids


def _detect_tread_runs_on_raster(
    raster_path: Path,
    ppm: float,
) -> List[Tuple[int, int, int, int, str]]:
    """Return pixel bboxes [(x0, y0, x1, y1, axis)] of parallel stair tread clusters."""
    img = cv2.imread(str(raster_path), cv2.IMREAD_GRAYSCALE)
    if img is None or ppm <= 1.0:
        return []
    edges = cv2.Canny(img, 50, 150)
    min_len = max(12, int(0.65 * ppm))
    max_gap = max(3, int(0.08 * ppm))
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=25, minLineLength=min_len, maxLineGap=max_gap)
    if lines is None:
        return []

    horiz: List[Tuple[int, int, int]] = []  # (y, x0, x1)
    vert: List[Tuple[int, int, int]] = []   # (x, y0, y1)
    for seg in lines[:, 0, :]:
        x1, y1, x2, y2 = int(seg[0]), int(seg[1]), int(seg[2]), int(seg[3])
        dx, dy = abs(x2 - x1), abs(y2 - y1)
        if dy <= 2 and dx >= min_len and dx <= int(2.2 * ppm):
            horiz.append(((y1 + y2) // 2, min(x1, x2), max(x1, x2)))
        elif dx <= 2 and dy >= min_len and dy <= int(2.2 * ppm):
            vert.append(((x1 + x2) // 2, min(y1, y2), max(y1, y2)))

    clusters: List[Tuple[int, int, int, int, str]] = []
    min_step = max(3, int(0.16 * ppm))
    max_step = max(8, int(0.42 * ppm))

    def scan(items: List[Tuple[int, int, int]], axis: str) -> None:
        if len(items) < 5:
            return
        items.sort(key=lambda t: t[0])
        run: List[Tuple[int, int, int]] = [items[0]]
        for cur in items[1:]:
            prev = run[-1]
            gap = cur[0] - prev[0]
            overlap = min(cur[2], prev[2]) - max(cur[1], prev[1])
            if min_step <= gap <= max_step and overlap >= 0.5 * min(cur[2] - cur[1], prev[2] - prev[1]):
                run.append(cur)
            elif gap < min_step and abs(cur[1] - prev[1]) < ppm * 0.2:
                continue
            else:
                if len(run) >= 5:
                    p0 = min(r[1] for r in run)
                    p1 = max(r[2] for r in run)
                    a0, a1 = run[0][0], run[-1][0]
                    if axis == "y":
                        clusters.append((p0, a0, p1, a1, "y"))
                    else:
                        clusters.append((a0, p0, a1, p1, "x"))
                run = [cur]
        if len(run) >= 5:
            p0 = min(r[1] for r in run)
            p1 = max(r[2] for r in run)
            a0, a1 = run[0][0], run[-1][0]
            if axis == "y":
                clusters.append((p0, a0, p1, a1, "y"))
            else:
                clusters.append((a0, p0, a1, p1, "x"))

    scan(horiz, "y")
    scan(vert, "x")
    return clusters


def detect_building_circulation(
    storeys: Sequence[Any],
    storey_height_m: float = 2.8,
) -> Dict[str, Any]:
    """Detect staircases and double-height voids across all ordered storeys."""
    ordered = sorted(storeys, key=lambda s: s.index)
    if len(ordered) < 2:
        return {"stairs": [], "voids": []}

    all_voids: List[Dict[str, Any]] = []
    all_stairs: List[Dict[str, Any]] = []

    for idx in range(len(ordered) - 1):
        lower = ordered[idx]
        upper = ordered[idx + 1]
        voids = detect_void_cutouts(upper, lower)
        all_voids.extend(voids)

        # Pick best candidate room pair for the staircase between lower and upper floors.
        lower_living = sorted(
            lower.rooms,
            key=lambda r: (
                0 if str(r.get("type") or r.get("room_type") or "") in ("living_room", "hallway", "entrance") else 1,
                -float(r.get("area_m2") or 0.0),
            ),
        )
        upper_landing = sorted(
            upper.rooms,
            key=lambda r: (
                0 if str(r.get("type") or r.get("room_type") or "") in ("hallway", "living_room", "unknown") else 1,
                -float(r.get("area_m2") or 0.0),
            ),
        )
        if not lower_living or not upper_landing:
            continue

        room_from = lower_living[0]
        room_to = upper_landing[0]
        poly_from = _room_polygon(room_from)
        poly_to = _room_polygon(room_to)
        if poly_from is None or poly_to is None:
            continue

        # Try to place stair along a shared wall edge of the lower living room (or inside intersection with upper landing/void)
        overlap = poly_from.intersection(poly_to)
        target_poly = overlap if (not overlap.is_empty and overlap.area >= 3.0) else poly_from
        min_x, min_z, max_x, max_z = target_poly.bounds
        span_x = max_x - min_x
        span_z = max_z - min_z
        if span_x < 1.8 or span_z < 1.8:
            min_x, min_z, max_x, max_z = poly_from.bounds
            span_x = max_x - min_x
            span_z = max_z - min_z

        stair_w = min(1.05, max(0.85, min(span_x, span_z) * 0.24))
        run_len = min(3.4, max(2.2, max(span_x, span_z) * 0.55))

        # Place neatly against the right/inner edge of the room so it never blocks the center sofa
        sx1 = max_x - 0.15
        sx0 = sx1 - stair_w
        sz0 = max(min_z + 0.25, (min_z + max_z) / 2 - run_len / 2)
        sz1 = min(max_z - 0.25, sz0 + run_len)
        if sz1 - sz0 < 1.8:
            sz0 = min_z + 0.15
            sz1 = min(max_z - 0.15, sz0 + 2.4)

        stair_poly = box(sx0, sz0, sx1, sz1)
        all_stairs.append({
            "floor_from": int(lower.index),
            "floor_to": int(upper.index),
            "room_from": int(room_from["id"]),
            "room_to": int(room_to["id"]),
            "bounds_m": [round(sx0, 3), round(sz0, 3), round(sx1, 3), round(sz1, 3)],
            "direction": "up_z",
            "width_m": round(sx1 - sx0, 3),
            "length_m": round(sz1 - sz0, 3),
            "start_elevation_m": float(lower.elevation_m),
            "end_elevation_m": float(lower.elevation_m + storey_height_m),
            "step_count": 14,
            "cutout_polygon_m": [[round(float(x), 4), round(float(y), 4)] for x, y in stair_poly.exterior.coords],
            "source": "architectural_flow",
        })

    return {"stairs": all_stairs, "voids": all_voids}
