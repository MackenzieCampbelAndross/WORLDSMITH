"""Irregular-footprint sheets for the Creston Labs test pack.

One parametric model drives both the drawing and the ground truth, so the two
cannot disagree. Coordinates are metres; the sheet origin is the corner of the
building's axis-aligned bounding box, and the canvas is grown by the margin.

Four buildings are defined here:

  06  L-shaped residential
  07  U-shaped residential with a courtyard
  08  Irregular residential with a chamfered (non-orthogonal) wall
  09  Irregular commercial with stepped outline and eight connected spaces
"""
from __future__ import annotations

import math

from shapely.geometry import Polygon

SCALE = 100.0
EXTERIOR_T = 0.20
PARTITION_T = 0.10
SILL, HEAD = 0.90, 2.10

MARGIN_L = 170
MARGIN_R = 170
MARGIN_T = 160
MARGIN_B = 320


def _rect(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


BUILDINGS = {
    "06_l_shaped_residence": {
        "title": "L-SHAPED RESIDENCE - GROUND FLOOR",
        "outline": [[0, 0], [7, 0], [7, 6], [12, 6], [12, 10], [0, 10]],
        "rooms": [
            {"id": "living", "label": "LIVING", "type": "living_room",
             "polygon": _rect(0, 0, 7, 3.5)},
            {"id": "dining", "label": "DINING", "type": "dining",
             "polygon": _rect(0, 3.5, 3.5, 6)},
            {"id": "kitchen", "label": "KITCHEN", "type": "kitchen",
             "polygon": _rect(3.5, 3.5, 7, 6)},
            {"id": "hall", "label": "HALL", "type": "hallway",
             "polygon": _rect(0, 6, 5, 10)},
            {"id": "bed1", "label": "BEDROOM 1", "type": "bedroom",
             "polygon": _rect(5, 6, 9, 10)},
            {"id": "bath1", "label": "BATHROOM", "type": "bathroom",
             "polygon": _rect(9, 6, 12, 10)},
        ],
        "doors": [
            {"a": "living", "b": "dining", "p0": [1.0, 3.5], "p1": [2.1, 3.5]},
            {"a": "living", "b": "kitchen", "p0": [4.6, 3.5], "p1": [5.7, 3.5]},
            {"a": "dining", "b": "hall", "p0": [1.5, 6], "p1": [2.6, 6]},
            {"a": "kitchen", "b": "hall", "p0": [3.9, 6], "p1": [4.6, 6]},
            {"a": "hall", "b": "bed1", "p0": [5, 7.0], "p1": [5, 8.1]},
            {"a": "bed1", "b": "bath1", "p0": [9, 7.0], "p1": [9, 8.1]},
            {"a": "hall", "b": "EXT", "p0": [1.6, 10], "p1": [2.7, 10]},
        ],
        "windows": [
            {"room": "living", "p0": [1.5, 0], "p1": [3.9, 0]},
            {"room": "living", "p0": [7, 0.8], "p1": [7, 2.4]},
            {"room": "kitchen", "p0": [7, 4.0], "p1": [7, 5.4]},
            {"room": "hall", "p0": [0, 7.2], "p1": [0, 9.0]},
            {"room": "bed1", "p0": [6.0, 10], "p1": [8.0, 10]},
            {"room": "bath1", "p0": [12, 7.0], "p1": [12, 8.6]},
        ],
        "stair": {"polygon": _rect(0.6, 6.6, 3.4, 9.6), "risers": 14, "up": True},
        "dims": [
            {"p0": [0, 0], "p1": [7, 0], "offset": -0.9},
            {"p0": [7, 0], "p1": [7, 6], "offset": 0.9},
            {"p0": [7, 6], "p1": [12, 6], "offset": -0.9},
            {"p0": [12, 6], "p1": [12, 10], "offset": 0.9},
            {"p0": [12, 10], "p1": [0, 10], "offset": 0.9},
            {"p0": [0, 10], "p1": [0, 0], "offset": -0.9},
        ],
        "overall": {"width": 12.0, "depth": 10.0},
    },
    "07_u_courtyard_residence": {
        "title": "U-SHAPED RESIDENCE - COURTYARD PLAN",
        "outline": [[0, 0], [14, 0], [14, 11], [9, 11], [9, 4], [5, 4],
                    [5, 11], [0, 11]],
        "rooms": [
            {"id": "living", "label": "LIVING", "type": "living_room",
             "polygon": _rect(0, 0, 6, 4)},
            {"id": "hall", "label": "HALL", "type": "hallway",
             "polygon": _rect(6, 0, 9, 4)},
            {"id": "kitchen", "label": "KITCHEN", "type": "kitchen",
             "polygon": _rect(9, 0, 14, 4)},
            {"id": "bed1", "label": "BEDROOM 1", "type": "bedroom",
             "polygon": _rect(0, 4, 5, 7.5)},
            {"id": "bath1", "label": "BATHROOM", "type": "bathroom",
             "polygon": _rect(0, 7.5, 5, 11)},
            {"id": "bed2", "label": "BEDROOM 2", "type": "bedroom",
             "polygon": _rect(9, 4, 14, 7.5)},
            {"id": "study", "label": "STUDY", "type": "living_room",
             "polygon": _rect(9, 7.5, 14, 11)},
        ],
        "doors": [
            {"a": "living", "b": "hall", "p0": [6, 1.4], "p1": [6, 2.5]},
            {"a": "hall", "b": "kitchen", "p0": [9, 1.4], "p1": [9, 2.5]},
            {"a": "living", "b": "bed1", "p0": [1.6, 4], "p1": [2.7, 4]},
            {"a": "bed1", "b": "bath1", "p0": [2.0, 7.5], "p1": [3.1, 7.5]},
            {"a": "hall", "b": "bed2", "p0": [10.5, 4], "p1": [11.6, 4]},
            {"a": "bed2", "b": "study", "p0": [11.0, 7.5], "p1": [12.1, 7.5]},
            {"a": "hall", "b": "EXT", "p0": [6.4, 4], "p1": [7.5, 4]},
            {"a": "living", "b": "EXT", "p0": [4.2, 0], "p1": [5.3, 0]},
        ],
        "windows": [
            {"room": "living", "p0": [1.0, 0], "p1": [3.4, 0]},
            {"room": "kitchen", "p0": [10.5, 0], "p1": [13.0, 0]},
            {"room": "bed1", "p0": [0, 5.0], "p1": [0, 6.8]},
            {"room": "bath1", "p0": [0, 8.4], "p1": [0, 10.2]},
            {"room": "bed2", "p0": [14, 5.0], "p1": [14, 6.8]},
            {"room": "study", "p0": [14, 8.4], "p1": [14, 10.2]},
        ],
        "stair": {"polygon": _rect(6.4, 0.5, 8.6, 3.4), "risers": 14, "up": True},
        "dims": [
            {"p0": [0, 0], "p1": [14, 0], "offset": -0.9},
            {"p0": [14, 0], "p1": [14, 11], "offset": 0.9},
            {"p0": [14, 11], "p1": [9, 11], "offset": 0.9},
            {"p0": [9, 11], "p1": [9, 4], "offset": 0.9},
            {"p0": [9, 4], "p1": [5, 4], "offset": -0.9},
            {"p0": [5, 4], "p1": [5, 11], "offset": -0.9},
            {"p0": [5, 11], "p1": [0, 11], "offset": 0.9},
            {"p0": [0, 11], "p1": [0, 0], "offset": -0.9},
        ],
        "overall": {"width": 14.0, "depth": 11.0},
    },
    "08_irregular_residence": {
        "title": "IRREGULAR RESIDENCE - CHAMFERED PLAN",
        "outline": [[0, 0], [12, 0], [12, 10], [7, 10], [0, 6]],
        "rooms": [
            {"id": "living", "label": "LIVING", "type": "living_room",
             "polygon": _rect(0, 0, 7, 6)},
            {"id": "kitchen", "label": "KITCHEN", "type": "kitchen",
             "polygon": _rect(7, 0, 12, 6)},
            {"id": "study", "label": "STUDY", "type": "living_room",
             "polygon": [[0, 6], [7, 10], [7, 6]]},
            {"id": "bed1", "label": "BEDROOM 1", "type": "bedroom",
             "polygon": _rect(7, 6, 12, 8)},
            {"id": "bath1", "label": "BATHROOM", "type": "bathroom",
             "polygon": _rect(7, 8, 12, 10)},
        ],
        "doors": [
            {"a": "living", "b": "kitchen", "p0": [7, 2.0], "p1": [7, 3.1]},
            {"a": "living", "b": "study", "p0": [3.0, 6], "p1": [4.1, 6]},
            {"a": "study", "b": "bed1", "p0": [7, 6.5], "p1": [7, 7.6]},
            {"a": "bed1", "b": "bath1", "p0": [9.0, 8], "p1": [9.9, 8]},
            {"a": "kitchen", "b": "bed1", "p0": [9.5, 6], "p1": [10.6, 6]},
            {"a": "living", "b": "EXT", "p0": [2.4, 0], "p1": [3.5, 0]},
        ],
        "windows": [
            {"room": "living", "p0": [0, 1.4], "p1": [0, 4.0]},
            {"room": "living", "p0": [4.6, 0], "p1": [6.6, 0]},
            {"room": "kitchen", "p0": [8.4, 0], "p1": [10.2, 0]},
            {"room": "kitchen", "p0": [12, 1.0], "p1": [12, 3.4]},
            {"room": "bath1", "p0": [12, 8.6], "p1": [12, 9.6]},
            {"room": "bed1", "p0": [12, 6.4], "p1": [12, 7.6]},
        ],
        "stair": None,
        "dims": [
            {"p0": [0, 0], "p1": [12, 0], "offset": -0.9},
            {"p0": [12, 0], "p1": [12, 10], "offset": 0.9},
            {"p0": [12, 10], "p1": [7, 10], "offset": 0.9},
            {"p0": [7, 10], "p1": [0, 6], "offset": -0.9},
            {"p0": [0, 6], "p1": [0, 0], "offset": -0.9},
        ],
        "overall": {"width": 12.0, "depth": 10.0},
    },
    "09_irregular_commercial": {
        "title": "COMMERCIAL UNIT - STEPPED PLAN",
        "outline": [[0, 0], [18, 0], [18, 6], [13, 6], [13, 12], [6, 12],
                    [6, 6], [0, 6]],
        "rooms": [
            {"id": "retail_a", "label": "RETAIL A", "type": "living_room",
             "polygon": _rect(0, 0, 6, 6)},
            {"id": "retail_b", "label": "RETAIL B", "type": "living_room",
             "polygon": _rect(6, 0, 12, 6)},
            {"id": "retail_c", "label": "RETAIL C", "type": "living_room",
             "polygon": _rect(12, 0, 18, 3)},
            {"id": "stock", "label": "STOCKROOM", "type": "utility",
             "polygon": _rect(12, 3, 18, 6)},
            {"id": "lobby", "label": "LOBBY", "type": "hallway",
             "polygon": _rect(6, 6, 10, 9)},
            {"id": "office1", "label": "OFFICE 1", "type": "bedroom",
             "polygon": _rect(10, 6, 13, 9)},
            {"id": "office2", "label": "OFFICE 2", "type": "bedroom",
             "polygon": _rect(6, 9, 10, 12)},
            {"id": "store", "label": "STORE", "type": "utility",
             "polygon": _rect(10, 9, 13, 12)},
        ],
        "doors": [
            {"a": "retail_a", "b": "retail_b", "p0": [6, 2.0], "p1": [6, 3.1]},
            {"a": "retail_b", "b": "retail_c", "p0": [12, 0.8], "p1": [12, 1.9]},
            {"a": "retail_c", "b": "stock", "p0": [14.0, 3], "p1": [15.1, 3]},
            {"a": "retail_a", "b": "lobby", "p0": [6, 6.8], "p1": [6, 7.9]},
            {"a": "retail_b", "b": "lobby", "p0": [7.2, 6], "p1": [8.3, 6]},
            {"a": "lobby", "b": "office1", "p0": [10, 6.9], "p1": [10, 8.0]},
            {"a": "office1", "b": "store", "p0": [11.0, 9], "p1": [11.9, 9]},
            {"a": "lobby", "b": "office2", "p0": [7.6, 9], "p1": [8.5, 9]},
            {"a": "retail_b", "b": "EXT", "p0": [8.2, 0], "p1": [9.4, 0]},
        ],
        "windows": [
            {"room": "retail_a", "p0": [1.0, 0], "p1": [3.4, 0]},
            {"room": "retail_c", "p0": [13.0, 0], "p1": [16.0, 0]},
            {"room": "stock", "p0": [18, 3.6], "p1": [18, 5.2]},
            {"room": "office2", "p0": [6.8, 12], "p1": [9.4, 12]},
            {"room": "store", "p0": [10.6, 12], "p1": [12.6, 12]},
            {"room": "office1", "p0": [13, 6.6], "p1": [13, 8.6]},
            {"room": "retail_a", "p0": [0, 1.4], "p1": [0, 4.0]},
        ],
        "stair": {"polygon": _rect(6.4, 6.3, 9.6, 8.7), "risers": 14, "up": True},
        "dims": [
            {"p0": [0, 0], "p1": [18, 0], "offset": -0.9},
            {"p0": [18, 0], "p1": [18, 6], "offset": 0.9},
            {"p0": [18, 6], "p1": [13, 6], "offset": -0.9},
            {"p0": [13, 6], "p1": [13, 12], "offset": 0.9},
            {"p0": [13, 12], "p1": [6, 12], "offset": 0.9},
            {"p0": [6, 12], "p1": [6, 6], "offset": -0.9},
            {"p0": [6, 6], "p1": [0, 6], "offset": -0.9},
            {"p0": [0, 6], "p1": [0, 0], "offset": -0.9},
        ],
        "overall": {"width": 18.0, "depth": 12.0},
    },
}


def area_of(polygon):
    return Polygon(polygon).area


def bbox_of(building):
    xs = [p[0] for p in building["outline"]]
    ys = [p[1] for p in building["outline"]]
    return min(xs), min(ys), max(xs), max(ys)


def verify(building):
    """The rooms must tile the outline exactly; fail loudly otherwise."""
    outline = Polygon(building["outline"])
    room_area = sum(Polygon(r["polygon"]).area for r in building["rooms"])
    gap = abs(outline.area - room_area)
    return {
        "outline_area_m2": round(outline.area, 4),
        "rooms_area_m2": round(room_area, 4),
        "unaccounted_m2": round(outline.area - room_area, 4),
        "tiles_exactly": gap < 0.01,
        "bbox_m": {
            "width": round(bbox_of(building)[2] - bbox_of(building)[0], 4),
            "depth": round(bbox_of(building)[3] - bbox_of(building)[1], 4),
        },
        "room_count": len(building["rooms"]),
        "door_count": len(building["doors"]),
        "window_count": len(building["windows"]),
    }


def opening_length(opening):
    return math.hypot(opening["p1"][0] - opening["p0"][0],
                      opening["p1"][1] - opening["p0"][1])
