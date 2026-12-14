"""Polygonal sheet renderer for the irregular test drawings.

The exterior band is produced by buffering the outline polygon, so L-shaped,
courtyard and chamfered footprints are drawn as they actually are rather than
as a rectangle with pieces missing. Room partitions are strokes on the room
polygons, which means a shared edge is drawn once from each side and lands on
the same centreline.
"""
from __future__ import annotations

import math

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import Polygon

from irregular_pack import (
    EXTERIOR_T,
    MARGIN_B,
    MARGIN_L,
    MARGIN_R,
    MARGIN_T,
    PARTITION_T,
    SCALE,
    bbox_of,
)

INK = (24, 26, 28)
PAPER = (255, 255, 255)
LIGHT = (150, 155, 160)
GLASS = (90, 130, 165)

FONT_DIR = "C:/Windows/Fonts"


def _font(bold, size):
    from pathlib import Path

    name = "arialbd.ttf" if bold else "arial.ttf"
    try:
        return ImageFont.truetype(str(Path(FONT_DIR) / name), size)
    except Exception:
        return ImageFont.load_default()


class PolySheet:
    def __init__(self, building):
        self.building = building
        x0, y0, x1, y1 = bbox_of(building)
        self.x0, self.y0 = x0, y0
        span_w, span_h = x1 - x0, y1 - y0
        self.w = MARGIN_L + int(round(span_w * SCALE)) + MARGIN_R
        self.h = MARGIN_T + int(round(span_h * SCALE)) + MARGIN_B
        self.image = Image.new("RGB", (self.w, self.h), PAPER)
        self.draw = ImageDraw.Draw(self.image)
        self.f_room = _font(True, 22)
        self.f_dim = _font(False, 19)
        self.f_small = _font(False, 16)
        self.f_title = _font(True, 26)
        self.outline = Polygon(building["outline"])

    def X(self, m):
        return self.draw_x(m - self.x0)

    def Y(self, m):
        return self.draw_y(m - self.y0)

    def draw_x(self, metres):
        return int(round(MARGIN_L + metres * SCALE))

    def draw_y(self, metres):
        return int(round(MARGIN_T + metres * SCALE))

    def pts(self, coords):
        return [(self.X(px), self.Y(py)) for px, py in coords]

    # ------------------------------------------------------------------ bands
    def draw_shell(self):
        self.draw.polygon(self.pts(self.building["outline"]), fill=INK)
        inset = self.outline.buffer(-EXTERIOR_T, join_style=2)
        if not inset.is_empty:
            rings = inset.geoms if inset.geom_type == "MultiPolygon" else [inset]
            for ring in rings:
                self.draw.polygon(
                    [(self.X(px), self.Y(py)) for px, py in ring.exterior.coords],
                    fill=PAPER,
                )

    def draw_partitions(self):
        for room in self.building["rooms"]:
            poly = self.pts(room["polygon"])
            self.draw.line(poly + [poly[0]], fill=INK, width=max(1, int(PARTITION_T * SCALE)))
            self.draw.polygon(poly, fill=None, outline=None)

    # --------------------------------------------------------------- openings
    def _band_rect(self, p0, p1, half_out):
        """A rectangle covering the wall band across an opening segment."""
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        length = math.hypot(dx, dy)
        if length <= 0:
            return None
        nx, ny = -dy / length, dx / length
        corners = [
            (p0[0] + nx * half_out, p0[1] + ny * half_out),
            (p1[0] + nx * half_out, p1[1] + ny * half_out),
            (p1[0] - nx * half_out, p1[1] - ny * half_out),
            (p0[0] - nx * half_out, p0[1] - ny * half_out),
        ]
        return self.pts(corners), (dx / length, dy / length), (nx, ny)

    def draw_doors(self):
        for door in self.building["doors"]:
            hit = self._band_rect(door["p0"], door["p1"], EXTERIOR_T)
            if not hit:
                continue
            corners, (ux, uy), _n = hit
            self.draw.polygon(corners, fill=PAPER)
            p0x, p0y = self.X(door["p0"][0]), self.Y(door["p0"][1])
            p1x, p1y = self.X(door["p1"][0]), self.Y(door["p1"][1])
            # jamb ticks
            for px, py in ((p0x, p0y), (p1x, p1y)):
                self.draw.ellipse([px - 3, py - 3, px + 3, py + 3], fill=INK)
            width_px = math.hypot(p1x - p0x, p1y - p0y)
            # leaf swung from p0, quarter circle
            self.draw.line([p0x, p0y, p0x + ux * width_px, p0y + uy * width_px],
                           fill=INK, width=3)
            self.draw.arc(
                [p0x - width_px, p0y - width_px, p0x + width_px, p0y + width_px],
                0, 360, fill=LIGHT, width=2,
            )

    def draw_windows(self):
        for win in self.building["windows"]:
            hit = self._band_rect(win["p0"], win["p1"], EXTERIOR_T / 2)
            if not hit:
                continue
            corners, _u, _n = hit
            self.draw.polygon(corners, fill=PAPER)
            for frac in (0.2, 0.5, 0.8):
                p0 = (
                    win["p0"][0] + (_n[0] * EXTERIOR_T * (frac - 0.5)),
                    win["p0"][1] + (_n[1] * EXTERIOR_T * (frac - 0.5)),
                )
                p1 = (
                    win["p1"][0] + (_n[0] * EXTERIOR_T * (frac - 0.5)),
                    win["p1"][1] + (_n[1] * EXTERIOR_T * (frac - 0.5)),
                )
                self.draw.line([self.X(p0[0]), self.Y(p0[1]), self.X(p1[0]), self.Y(p1[1])],
                               fill=GLASS, width=2)

    # ------------------------------------------------------------------ stair
    def draw_stair(self):
        spec = self.building.get("stair")
        if not spec:
            return
        poly = self.pts(spec["polygon"])
        self.draw.line(poly + [poly[0]], fill=INK, width=2)
        xs = [p[0] for p in spec["polygon"]]
        ys = [p[1] for p in spec["polygon"]]
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
        risers = spec["risers"]
        for i in range(1, risers):
            y = y0 + (y1 - y0) * i / risers
            self.draw.line([self.X(x0), self.Y(y), self.X(x1), self.Y(y)], fill=INK, width=1)
        mid = (x0 + x1) / 2
        self.draw.line([self.X(mid), self.Y(y1 - 0.1), self.X(mid), self.Y(y0 + 0.1)],
                       fill=INK, width=2)
        self.draw.polygon(
            [(self.X(mid - 0.12), self.Y(y0 + 0.3)), (self.X(mid + 0.12), self.Y(y0 + 0.3)),
             (self.X(mid), self.Y(y0 + 0.05))],
            fill=INK,
        )
        self.draw.text((self.X(mid), self.Y((y0 + y1) / 2)), "UP", font=self.f_small,
                       fill=INK, anchor="mm")

    # ----------------------------------------------------------------- labels
    def draw_labels(self):
        for room in self.building["rooms"]:
            centroid = Polygon(room["polygon"]).centroid
            cx, cy = self.X(centroid.x), self.Y(centroid.y)
            self.draw.text((cx, cy - 14), room["label"], font=self.f_room, fill=INK,
                           anchor="mm")
            poly = Polygon(room["polygon"])
            self.draw.text((cx, cy + 14), f"{poly.area:.2f} m2", font=self.f_dim,
                           fill=(70, 74, 78), anchor="mm")

    # ------------------------------------------------------------ dimensioning
    def draw_dims(self):
        for dim in self.building["dims"]:
            p0, p1 = dim["p0"], dim["p1"]
            dx, dy = p1[0] - p0[0], p1[1] - p0[1]
            length = math.hypot(dx, dy)
            if length <= 0:
                continue
            nx, ny = -dy / length, dx / length
            centre = self.outline.centroid
            # push the dimension line away from the building interior
            if (p0[0] + nx - centre.x) ** 2 + (p0[1] + ny - centre.y) ** 2 < \
               (p0[0] - nx - centre.x) ** 2 + (p0[0] - ny - centre.y) ** 2:
                nx, ny = -nx, -ny
            off = dim["offset"]
            sign = 1.0 if off >= 0 else -1.0
            ox, oy = nx * abs(off) * sign, ny * abs(off) * sign
            a = (self.X(p0[0] + ox), self.Y(p0[1] + oy))
            b = (self.X(p1[0] + ox), self.Y(p1[1] + oy))
            self.draw.line([a, b], fill=INK, width=2)
            for pt in (a, b):
                self.draw.line([pt[0] - 6, pt[1] - 6, pt[0] + 6, pt[1] + 6], fill=INK, width=2)
            mid = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            self.draw.text((mid[0] + ox * 12, mid[1] + oy * 12), f"{length:.2f} m",
                           font=self.f_dim, fill=INK, anchor="mm")

    def draw_overall_dims(self):
        x0, y0, x1, y1 = bbox_of(self.building)
        w, d = x1 - x0, y1 - y0
        self.draw_dims_segment((x0, y0), (x1, y0), f"{w:.2f} m", -1.9)
        self.draw_dims_segment((x0, y1), (x1, y1), f"{w:.2f} m", 1.9)
        self.draw_dims_segment((x0, y0), (x0, y1), f"{d:.2f} m", -1.9)
        self.draw_dims_segment((x1, y0), (x1, y1), f"{d:.2f} m", 1.9)

    def draw_dims_segment(self, p0, p1, text, offset):
        a = (self.X(p0[0]), self.Y(p0[1] + offset))
        b = (self.X(p1[0]), self.Y(p1[1] + offset))
        self.draw.line([a, b], fill=INK, width=2)
        for pt in (a, b):
            self.draw.line([pt[0], pt[1] - 7, pt[0], pt[1] + 7], fill=INK, width=2)
        self.draw.text(((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 18), text,
                       font=self.f_dim, fill=INK, anchor="mm")

    # ------------------------------------------------------------ title block
    def draw_title_block(self, sheet_no, drawing_type, revision="A"):
        bw, bh = 6.4, 1.9
        x0 = bbox_of(self.building)[2] - bw + 2.0
        y0 = bbox_of(self.building)[3] + 1.1
        corners = [(self.X(x0), self.Y(y0)), (self.X(x0 + bw), self.Y(y0 + bh))]
        self.draw.rectangle(corners, outline=INK, width=3)
        self.draw.line([corners[0][0], self.Y(y0 + 0.62), corners[1][0],
                        self.Y(y0 + 0.62)], fill=INK, width=2)
        self.draw.line([self.X(x0 + 3.5), self.Y(y0 + 0.62), self.X(x0 + 3.5),
                        self.Y(y0 + bh)], fill=INK, width=2)
        self.draw.text((self.X(x0 + 0.15), self.Y(y0 + 0.3)), "CRESTON LABS",
                       font=self.f_title, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 0.15), self.Y(y0 + 0.95)), drawing_type,
                       font=self.f_dim, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 0.15), self.Y(y0 + 1.35)), f"SHEET {sheet_no}",
                       font=self.f_small, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 0.15), self.Y(y0 + 1.66)), f"REV {revision}",
                       font=self.f_small, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 3.65), self.Y(y0 + 0.95)), "SCALE 1:100",
                       font=self.f_small, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 3.65), self.Y(y0 + 1.35)), "UNITS: METRES",
                       font=self.f_small, fill=INK, anchor="lm")
        self.draw.text((self.X(x0 + 3.65), self.Y(y0 + 1.66)), "DRAWN: DETERMINISTIC",
                       font=self.f_small, fill=INK, anchor="lm")

    def draw_heading(self):
        self.draw.text((MARGIN_L, 44), self.building["title"], font=self.f_title, fill=INK)
        self.draw.line([MARGIN_L, 92, self.w - MARGIN_R, 92], fill=INK, width=2)

    def render(self):
        self.draw_heading()
        self.draw_shell()
        self.draw_partitions()
        self.draw_doors()
        self.draw_windows()
        self.draw_stair()
        self.draw_labels()
        self.draw_dims()
        self.draw_overall_dims()
        self.draw_title_block(
            self.building["sheet_no"], self.building["title"]
        )
        return self.image
