"""Sheet rendering primitives for the Creston Labs test pack."""
from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

from pack_model import (
    PDF_DPI,
    SHEETS_DIR,
    EXTERIOR_T,
    GLASS,
    INK,
    LIGHT,
    MARGIN_B,
    MARGIN_L,
    MARGIN_R,
    MARGIN_T,
    PARTITION_T,
    PAPER,
    SCALE,
    STOREY_HEIGHT,
    _font,
    px,
)


class Sheet:
    """A drawing sheet with a metric origin at the building's top-left corner."""

    def __init__(self, width_m: float, depth_m: float, extra_bottom_m: float = 0.0):
        self.width_m = width_m
        self.depth_m = depth_m
        self.ox = MARGIN_L
        self.oy = MARGIN_T
        self.w = MARGIN_L + px(width_m) + MARGIN_R
        self.h = MARGIN_T + px(depth_m) + MARGIN_B + px(extra_bottom_m)
        self.image = Image.new("RGB", (self.w, self.h), PAPER)
        self.draw = ImageDraw.Draw(self.image)
        self.f_room = _font(True, 22)
        self.f_dim = _font(False, 19)
        self.f_small = _font(False, 16)
        self.f_title = _font(True, 26)

    # ---------------------------------------------------------------- geometry
    def X(self, metres: float) -> int:
        return self.ox + px(metres)

    def Y(self, metres: float) -> int:
        return self.oy + px(metres)

    def rect_m(self, x0, y0, x1, y1, fill=None, outline=None, width=1):
        # Call sites mix "up from floor" and "down from sheet top" conventions,
        # so normalise the corners rather than trusting their order.
        xa, xb = sorted((self.X(x0), self.X(x1)))
        ya, yb = sorted((self.Y(y0), self.Y(y1)))
        self.draw.rectangle([xa, ya, xb, yb], fill=fill, outline=outline, width=width)

    def line_m(self, x0, y0, x1, y1, fill=INK, width=2):
        self.draw.line(
            [self.X(x0), self.Y(y0), self.X(x1), self.Y(y1)], fill=fill, width=width
        )

    def text_m(self, x, y, text, font, fill=INK, anchor="mm"):
        self.draw.text((self.X(x), self.Y(y)), text, font=font, fill=fill, anchor=anchor)

    # ------------------------------------------------------------------- walls
    def perimeter(self):
        """Solid exterior band of EXTERIOR_T metres."""
        w, d, t = self.width_m, self.depth_m, EXTERIOR_T
        self.rect_m(0, 0, w, d, fill=INK)
        self.rect_m(t, t, w - t, d - t, fill=PAPER)

    @staticmethod
    def interior_edges(rooms):
        """Unique shared edges between room rectangles -> interior partitions."""
        edges = set()
        for (_id, _n, x0, y0, w0, h0, _t) in rooms:
            x1, y1 = x0 + w0, y0 + h0
            for other in rooms:
                if other[0] == _id:
                    continue
                ox0, oy0, ow, oh = other[2], other[3], other[4], other[5]
                ox1, oy1 = ox0 + ow, oy0 + oh
                # vertical shared edge
                if abs(x1 - ox0) < 1e-6 and min(y1, oy1) - max(y0, oy0) > 0.3:
                    edges.add(("v", x1, max(y0, oy0), min(y1, oy1)))
                if abs(ox1 - x0) < 1e-6 and min(y1, oy1) - max(y0, oy0) > 0.3:
                    edges.add(("v", x0, max(y0, oy0), min(y1, oy1)))
                # horizontal shared edge
                if abs(y1 - oy0) < 1e-6 and min(x1, ox1) - max(x0, ox0) > 0.3:
                    edges.add(("h", y1, max(x0, ox0), min(x1, ox1)))
                if abs(oy1 - y0) < 1e-6 and min(x1, ox1) - max(x0, ox0) > 0.3:
                    edges.add(("h", y0, max(x0, ox0), min(x1, ox1)))
        return sorted(edges)

    def partitions(self, rooms):
        t = PARTITION_T
        for kind, at, a0, a1 in self.interior_edges(rooms):
            if kind == "v":
                self.rect_m(at - t / 2, a0, at + t / 2, a1, fill=INK)
            else:
                self.rect_m(a0, at - t / 2, a1, at + t / 2, fill=INK)

    # ---------------------------------------------------------------- openings
    def door(self, kind, at, centre, width, on_exterior=False):
        """Cut an opening and draw a leaf plus a quarter-circle swing arc."""
        half = width / 2.0
        if kind == "v":  # wall runs vertically -> opening spans y
            w = EXTERIOR_T if on_exterior else PARTITION_T
            self.rect_m(at - w / 2 - 0.02, centre - half, at + w / 2 + 0.02, centre + half, fill=PAPER)
            self.line_m(at, centre - half, at + w / 2 + 0.02, centre - half, INK, 2)
            self.line_m(at, centre + half, at + w / 2 + 0.02, centre + half, INK, 2)
            # leaf opens into the space to the +x side
            self.line_m(at, centre - half, at + width, centre - half, INK, 3)
            self.arc(at, centre - half, width, start=0, end=90)
        else:  # wall runs horizontally -> opening spans x
            w = EXTERIOR_T if on_exterior else PARTITION_T
            self.rect_m(centre - half, at - w / 2 - 0.02, centre + half, at + w / 2 + 0.02, fill=PAPER)
            self.line_m(centre - half, at, centre - half, at + w / 2 + 0.02, INK, 2)
            self.line_m(centre + half, at, centre + half, at + w / 2 + 0.02, INK, 2)
            self.line_m(centre - half, at, centre - half, at - width, INK, 3)
            self.arc(centre - half, at, width, start=270, end=360)

    def arc(self, cx_m, cy_m, radius_m, start, end):
        r = px(radius_m)
        cx, cy = self.X(cx_m), self.Y(cy_m)
        self.draw.arc([cx - r, cy - r, cx + r, cy + r], start, end, fill=LIGHT, width=2)

    def window(self, wall, centre, width):
        """Three-line glazing symbol in an exterior wall band."""
        t = EXTERIOR_T
        half = width / 2.0
        if wall == "n":
            self.rect_m(centre - half, 0, centre + half, t, fill=PAPER)
            for frac in (0.25, 0.5, 0.75):
                y = t * frac
                self.line_m(centre - half, y, centre + half, y, GLASS, 2)
        elif wall == "s":
            self.rect_m(centre - half, self.depth_m - t, centre + half, self.depth_m, fill=PAPER)
            for frac in (0.25, 0.5, 0.75):
                y = self.depth_m - t + t * frac
                self.line_m(centre - half, y, centre + half, y, GLASS, 2)
        elif wall == "w":
            self.rect_m(0, centre - half, t, centre + half, fill=PAPER)
            for frac in (0.25, 0.5, 0.75):
                x = t * frac
                self.line_m(x, centre - half, x, centre + half, GLASS, 2)
        else:  # 'e'
            self.rect_m(self.width_m - t, centre - half, self.width_m, centre + half, fill=PAPER)
            for frac in (0.25, 0.5, 0.75):
                x = self.width_m - t + t * frac
                self.line_m(x, centre - half, x, centre + half, GLASS, 2)

    # ------------------------------------------------------------------- stairs
    def stair(self, spec, label_font):
        x0, y0 = spec["x"], spec["y"]
        x1, y1 = x0 + spec["w"], y0 + spec["h"]
        self.rect_m(x0, y0, x1, y1, outline=INK, width=2)
        steps = spec["risers"]
        for i in range(1, steps):
            y = y0 + (spec["h"] * i / steps)
            self.line_m(x0, y, x1, y, INK, 1)
        # direction arrow up the flight
        mid_x = (x0 + x1) / 2
        if spec["up"]:
            self.line_m(mid_x, y1 - 0.15, mid_x, y0 + 0.15, INK, 2)
            self.line_m(mid_x, y0 + 0.15, mid_x - 0.12, y0 + 0.32, INK, 2)
            self.line_m(mid_x, y0 + 0.15, mid_x + 0.12, y0 + 0.32, INK, 2)
            self.text_m(mid_x, y0 + 0.6, "UP", label_font, anchor="mm")
        else:
            self.line_m(mid_x, y0 + 0.15, mid_x, y1 - 0.15, INK, 2)
            self.line_m(mid_x, y1 - 0.15, mid_x - 0.12, y1 - 0.32, INK, 2)
            self.line_m(mid_x, y1 - 0.15, mid_x + 0.12, y1 - 0.32, INK, 2)
            self.text_m(mid_x, y1 - 0.6, "DN", label_font, anchor="mm")

    # ------------------------------------------------------------------ labels
    def room_labels(self, rooms, with_dimensions: bool):
        for _id, name, x0, y0, w0, h0, _t in rooms:
            cx, cy = x0 + w0 / 2, y0 + h0 / 2
            self.text_m(cx, cy - 0.32, name, self.f_room, anchor="mm")
            if with_dimensions:
                text = f"{w0:.2f} x {h0:.2f} m"
                self.text_m(cx, cy + 0.34, text, self.f_dim, fill=(70, 74, 78), anchor="mm")

    # --------------------------------------------------------------- dimensioning
    def dim_line(self, axis, at, start, end, text, offset_m, ticks=True):
        """A dimension line placed outside the building envelope."""
        if axis == "x":  # horizontal, measuring along x at y = at
            y = at + offset_m
            self.line_m(start, y, end, y, INK, 2)
            for x in (start, end):
                self.line_m(x, y - 0.12, x, y + 0.12, INK, 2)
                self.line_m(x, min(at, y), max(at, y), x, LIGHT, 1)
            self.text_m((start + end) / 2, y - 0.32, text, self.f_dim, anchor="mm")
        else:  # vertical, measuring along y at x = at
            x = at + offset_m
            self.line_m(x, start, x, end, INK, 2)
            for yy in (start, end):
                self.line_m(x - 0.12, yy, x + 0.12, yy, INK, 2)
                self.line_m(min(at, x), yy, max(at, x), yy, LIGHT, 1)
            self.text_m(x - 0.34, (start + end) / 2, text, self.f_dim, anchor="mm")

    def overall_dimensions(self):
        w, d = self.width_m, self.depth_m
        self.dim_line("x", 0.0, 0.0, w, f"{w:.2f} m", -0.9)
        self.dim_line("x", d, 0.0, w, f"{w:.2f} m", 0.9)
        self.dim_line("y", 0.0, 0.0, d, f"{d:.2f} m", -0.9)
        self.dim_line("y", w, 0.0, d, f"{d:.2f} m", 0.9)

    # -------------------------------------------------------------- title block
    def title_block(self, sheet_no: str, drawing_type: str, scale_note: str, revision: str):
        bw, bh = 6.4, 1.9
        x0 = self.width_m - bw
        y0 = self.depth_m + 0.9
        self.draw.rectangle(
            [self.X(x0), self.Y(y0), self.X(x0 + bw), self.Y(y0 + bh)],
            outline=INK,
            width=3,
        )
        self.line_m(x0, y0 + 0.62, x0 + bw, y0 + 0.62, INK, 2)
        self.line_m(x0 + 3.5, y0 + 0.62, x0 + 3.5, y0 + bh, INK, 2)
        self.text_m(x0 + 0.15, y0 + 0.3, "CRESTON LABS", self.f_title, anchor="lm")
        self.text_m(x0 + 0.15, y0 + 0.95, drawing_type, self.f_dim, anchor="lm")
        self.text_m(x0 + 0.15, y0 + 1.35, f"SHEET {sheet_no}", self.f_small, anchor="lm")
        self.text_m(x0 + 0.15, y0 + 1.66, f"REV {revision}", self.f_small, anchor="lm")
        self.text_m(x0 + 3.65, y0 + 0.95, scale_note, self.f_small, anchor="lm")
        self.text_m(x0 + 3.65, y0 + 1.35, "UNITS: METRES", self.f_small, anchor="lm")
        self.text_m(x0 + 3.65, y0 + 1.66, "DRAWN: DETERMINISTIC", self.f_small, anchor="lm")

    def heading(self, text: str):
        self.draw.text((self.ox, 40), text, font=self.f_title, fill=INK)
        self.draw.line([self.ox, 82, self.w - MARGIN_R, 82], fill=INK, width=2)

    def save(self, stem: str) -> tuple[Path, Path]:
        from PIL import Image as _Image

        png = SHEETS_DIR / f"{stem}.png"
        pdf = SHEETS_DIR / f"{stem}.pdf"
        clean = self.image.copy()
        clean.save(str(png), "PNG", optimize=True)
        # A PDF page whose physical size matches the PNG at PDF_DPI, so a
        # rasteriser at that DPI reproduces the PNG pixel-for-pixel.
        rgb = clean.convert("RGB")
        rgb.save(str(pdf), "PDF", resolution=PDF_DPI)
        return png, pdf
