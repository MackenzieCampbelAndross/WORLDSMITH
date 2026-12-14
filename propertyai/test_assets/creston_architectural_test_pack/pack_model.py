"""Deterministic architectural drawing generator for the Creston Labs test pack.

Every sheet is rendered from ONE parametric building model, so the ground floor,
first floor, elevation and section genuinely describe the same structure. Output
is a high-resolution PNG plus a same-pixel PDF per sheet, and two sidecar files:

  manifest.json      - what each sheet is, for the application to classify
  ground_truth.json  - expected geometry, for evaluation ONLY

Nothing in this package is read by the reconstruction engine at runtime.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

PACK_DIR = Path(__file__).resolve().parent
SHEETS_DIR = PACK_DIR / "sheets"

# 1 metre of drawing = 100 px, exactly. Round numbers keep verification honest.
SCALE = 100.0
PDF_DPI = 300

MARGIN_L = 160
MARGIN_R = 160
MARGIN_T = 150
MARGIN_B = 300

INK = (24, 26, 28)
PAPER = (255, 255, 255)
LIGHT = (150, 155, 160)
GLASS = (90, 130, 165)

EXTERIOR_T = 0.20
PARTITION_T = 0.10
STOREY_HEIGHT = 2.80
SLAB_T = 0.20
FLOOR_TO_FLOOR = STOREY_HEIGHT + SLAB_T  # 3.00 m
ROOF_RISE = 2.40

FONT_DIR = Path("C:/Windows/Fonts")


def _font(bold: bool, size: int):
    name = "arialbd.ttf" if bold else "arial.ttf"
    try:
        return ImageFont.truetype(str(FONT_DIR / name), size)
    except OSError:
        return ImageFont.load_default()


def px(value_m: float) -> int:
    return int(round(value_m * SCALE))


# ---------------------------------------------------------------------------
# The building. Rooms tile each storey footprint exactly.
# ---------------------------------------------------------------------------

GROUND_ROOMS = [
    ("living", "LIVING ROOM", 0.0, 0.0, 6.0, 4.5, "living_room"),
    ("kitchen", "KITCHEN", 6.0, 0.0, 3.5, 4.5, "kitchen"),
    ("dining", "DINING", 9.5, 0.0, 2.5, 4.5, "dining"),
    ("bed1", "BEDROOM 1", 0.0, 4.5, 4.0, 4.5, "bedroom"),
    ("hall", "HALL", 4.0, 4.5, 3.5, 4.5, "hallway"),
    ("bed2", "BEDROOM 2", 7.5, 4.5, 2.5, 4.5, "bedroom"),
    ("bath1", "BATHROOM", 10.0, 4.5, 2.0, 4.5, "bathroom"),
]

FIRST_ROOMS = [
    ("lounge", "FAMILY LOUNGE", 0.0, 0.0, 6.0, 4.5, "living_room"),
    ("bed3", "BEDROOM 3", 6.0, 0.0, 3.5, 4.5, "bedroom"),
    ("balcony", "BALCONY", 9.5, 0.0, 2.5, 4.5, "outdoor"),
    ("bed4", "BEDROOM 4", 0.0, 4.5, 4.0, 4.5, "bedroom"),
    ("landing", "LANDING", 4.0, 4.5, 3.5, 4.5, "hallway"),
    ("ensuite", "ENSUITE", 7.5, 4.5, 2.5, 4.5, "bathroom"),
    ("bath2", "BATHROOM", 10.0, 4.5, 2.0, 4.5, "bathroom"),
]

STOREYS = [
    {
        "name": "GROUND FLOOR",
        "index": 0,
        "elevation_m": 0.0,
        "width_m": 12.0,
        "depth_m": 9.0,
        "rooms": GROUND_ROOMS,
        # (wall_a, wall_b, along('x'|'y'), at_m, centre_m, width_m)
        "doors": [
            ("living", "kitchen", "y", 6.0, 2.2, 1.0),
            ("kitchen", "dining", "y", 9.5, 2.2, 0.9),
            ("living", "bed1", "x", 4.5, 1.4, 0.9),
            ("living", "hall", "x", 4.5, 5.2, 1.1),
            ("hall", "bed2", "y", 7.5, 6.2, 0.9),
            ("hall", "bath1", "y", 10.0, 6.4, 0.8),
            ("bed1", "bed2", "y", 4.0, 6.6, 0.9),
            ("dining", "bath1", "y", 9.5, 6.6, 0.8),
            ("hall", "ENTRY", "x", 9.0, 5.6, 1.1),
        ],
        # exterior windows: (room, wall('n'|'s'|'w'|'e'), centre_m, width_m)
        "windows": [
            ("living", "n", 3.0, 2.4),
            ("kitchen", "n", 7.8, 1.6),
            ("dining", "n", 10.8, 1.4),
            ("dining", "e", 2.2, 1.6),
            ("bed1", "w", 6.6, 1.8),
            ("bed1", "s", 2.0, 1.6),
            ("bed2", "s", 8.6, 1.6),
            ("bath1", "e", 6.6, 1.0),
        ],
        "stair": {"x": 4.6, "y": 5.0, "w": 2.3, "h": 3.6, "risers": 14, "up": True},
    },
    {
        "name": "FIRST FLOOR",
        "index": 1,
        "elevation_m": FLOOR_TO_FLOOR,
        "width_m": 12.0,
        "depth_m": 9.0,
        "rooms": FIRST_ROOMS,
        "doors": [
            ("lounge", "bed3", "y", 6.0, 2.2, 1.0),
            ("bed3", "balcony", "y", 9.5, 2.2, 0.9),
            ("lounge", "bed4", "x", 4.5, 1.4, 0.9),
            ("lounge", "landing", "x", 4.5, 5.2, 1.1),
            ("landing", "ensuite", "y", 7.5, 6.2, 0.9),
            ("landing", "bath2", "y", 10.0, 6.4, 0.8),
            ("bed4", "ensuite", "y", 4.0, 6.6, 0.9),
            ("balcony", "bath2", "y", 9.5, 6.6, 0.8),
        ],
        "windows": [
            ("lounge", "n", 3.0, 2.4),
            ("bed3", "n", 7.8, 1.6),
            ("lounge", "w", 2.2, 1.8),
            ("bed4", "w", 6.6, 1.8),
            ("bed4", "s", 2.0, 1.6),
            ("ensuite", "s", 8.6, 1.6),
            ("bath2", "e", 6.6, 1.0),
        ],
        "stair": {"x": 4.6, "y": 5.0, "w": 2.3, "h": 3.6, "risers": 14, "up": False},
    },
]

# The uncalibrated sheet is a DIFFERENT building with no dimension annotation.
UNCALIBRATED = {
    "name": "COTTAGE PLAN - NO DIMENSIONS",
    "width_m": 10.0,
    "depth_m": 8.0,
    "rooms": [
        ("s_living", "LIVING", 0.0, 0.0, 5.5, 4.5, "living_room"),
        ("s_kitchen", "KITCHEN", 5.5, 0.0, 4.5, 4.5, "kitchen"),
        ("s_bed", "BEDROOM", 0.0, 4.5, 5.5, 3.5, "bedroom"),
        ("s_bath", "BATH", 5.5, 4.5, 2.5, 3.5, "bathroom"),
        ("s_util", "UTILITY", 8.0, 4.5, 2.0, 3.5, "utility"),
    ],
    "doors": [
        ("s_living", "s_kitchen", "y", 5.5, 2.2, 1.0),
        ("s_living", "s_bed", "x", 4.5, 1.6, 0.9),
        ("s_bed", "s_bath", "y", 5.5, 6.2, 0.8),
        ("s_bath", "s_util", "y", 8.0, 6.2, 0.8),
    ],
    "windows": [
        ("s_living", "n", 2.6, 2.0),
        ("s_kitchen", "n", 8.0, 1.8),
        ("s_bed", "s", 2.4, 1.8),
        ("s_util", "e", 6.4, 1.0),
    ],
}
