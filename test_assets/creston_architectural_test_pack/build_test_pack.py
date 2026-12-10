"""Build the Creston Labs architectural test pack.

Run:  python build_test_pack.py
Writes sheets/*.png, sheets/*.pdf, manifest.json and ground_truth.json.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from pack_model import (
    SHEETS_DIR,
    PDF_DPI,
    EXTERIOR_T,
    FLOOR_TO_FLOOR,
    FIRST_ROOMS,
    GROUND_ROOMS,
    INK,
    LIGHT,
    PAPER,
    ROOF_RISE,
    SCALE,
    SLAB_T,
    STOREY_HEIGHT,
    STOREYS,
    UNCALIBRATED,
    px,
)
from render import Sheet

PACK_DIR = Path(__file__).resolve().parent

SILL, HEAD, DOOR_HEAD = 0.90, 2.10, 2.10
ROOF_OVERHANG = 0.60


def floor_plan_sheet(storey, sheet_no, title, with_dimensions=True):
    sheet = Sheet(storey["width_m"], storey["depth_m"])
    sheet.heading(title)
    sheet.perimeter()
    sheet.partitions(storey["rooms"])

    rooms = {room[0]: room for room in storey["rooms"]}
    for entry in storey["doors"]:
        a, b, kind, at, centre, width = entry
        on_exterior = b == "ENTRY"
        if on_exterior:
            # entrance leaf in the south wall of the hall
            sheet.door("x", storey["depth_m"], centre, width, on_exterior=True)
            continue
        sheet.door(kind, at, centre, width)

    for room_id, wall, centre, width in storey["windows"]:
        sheet.window(wall, centre, width)

    if storey.get("stair"):
        sheet.stair(storey["stair"], sheet.f_small)

    sheet.room_labels(storey["rooms"], with_dimensions=with_dimensions)
    if with_dimensions:
        sheet.overall_dimensions()
    sheet.title_block(
        sheet_no,
        f"{title} - {storey['name'].title()}",
        f"SCALE 1:{int(1000 / (SCALE / 100) / 10)} @ {SCALE:.0f}px/m",
        "A",
    )
    return sheet


def elevation_sheet(sheet_no):
    """South elevation: 12 m face, two storeys, gable roof."""
    width_m = 12.0 + 2 * ROOF_OVERHANG
    height_m = 2 * FLOOR_TO_FLOOR + ROOF_RISE + 1.2
    sheet = Sheet(width_m, height_m)
    sheet.heading("FRONT (SOUTH) ELEVATION")
    base_x = ROOF_OVERHANG  # building left edge in sheet coordinates

    ground_y = height_m - 0.6
    # ground line
    sheet.line_m(0.0, ground_y, width_m, ground_y, INK, 4)

    def hx(m):
        return base_x + m

    def hy(levels_m):
        """levels_m measured up from finished floor 0.0."""
        return ground_y - levels_m

    # wall face outline
    top0 = hy(0.0)
    top1 = hy(FLOOR_TO_FLOOR)
    top2 = hy(2 * FLOOR_TO_FLOOR)
    sheet.rect_m(hx(0.0), top1, hx(12.0), top0, outline=INK, width=3)
    sheet.rect_m(hx(0.0), top2, hx(12.0), top1, outline=INK, width=3)

    # storey band + slab lines
    sheet.line_m(hx(0.0), top1, hx(12.0), top1, INK, 3)
    sheet.line_m(hx(0.0), top2, hx(12.0), top2, INK, 3)

    # gable roof
    ridge_x = hx(6.0)
    ridge_y = hy(2 * FLOOR_TO_FLOOR + ROOF_RISE)
    eave_y = top2
    sheet.line_m(hx(-ROOF_OVERHANG), eave_y, ridge_x, ridge_y, INK, 4)
    sheet.line_m(ridge_x, ridge_y, hx(12.0 + ROOF_OVERHANG), eave_y, INK, 4)
    sheet.line_m(hx(-ROOF_OVERHANG), eave_y, hx(12.0 + ROOF_OVERHANG), eave_y, INK, 3)

    # openings from the two plans, projected onto the south face
    for storey_index, storey in enumerate(STOREYS):
        y_floor = storey_index * FLOOR_TO_FLOOR
        for room_id, wall, centre, width in storey["windows"]:
            if wall != "s":
                continue
            room = [r for r in storey["rooms"] if r[0] == room_id][0]
            # project the room's x-extent onto the elevation
            x0 = centre - width / 2
            sheet.rect_m(
                hx(x0), hy(y_floor + SILL), hx(x0 + width), hy(y_floor + HEAD),
                fill=PAPER, outline=INK, width=3,
            )
            sheet.line_m(hx(x0), hy(y_floor + (SILL + HEAD) / 2), hx(x0 + width),
                         hy(y_floor + (SILL + HEAD) / 2), LIGHT, 2)
        # entrance door on the ground floor
        if storey_index == 0:
            dx0, dw = 5.6 - 0.55, 1.1
            sheet.rect_m(hx(dx0), hy(y_floor + DOOR_HEAD), hx(dx0 + dw), hy(y_floor),
                         fill=PAPER, outline=INK, width=3)

    # level markers and height dimensions
    for label, level in [
        ("FF +0.000", 0.0),
        ("FF +3.000", FLOOR_TO_FLOOR),
        ("FF +6.000", 2 * FLOOR_TO_FLOOR),
        ("RIDGE +8.400", 2 * FLOOR_TO_FLOOR + ROOF_RISE),
    ]:
        y = hy(level)
        sheet.line_m(hx(12.0), y, hx(13.0), y, LIGHT, 2)
        sheet.text_m(hx(13.1), y, label, sheet.f_small, anchor="lm")

    sheet.dim_line("y", 0.0, 2 * FLOOR_TO_FLOOR, FLOOR_TO_FLOOR * 2, "6.00 m", -1.0)
    sheet.dim_line("y", 0.0, 2 * FLOOR_TO_FLOOR + ROOF_RISE, 2 * FLOOR_TO_FLOOR, "2.40 m", -1.0)
    sheet.dim_line("x", ground_y, 0.0, 12.0, "12.00 m", 0.45)
    sheet.title_block(sheet_no, "FRONT (SOUTH) ELEVATION", "N.T.S.", "A")
    return sheet


def section_sheet(sheet_no):
    """Longitudinal section on the x = 6.0 m plane, through the staircase."""
    width_m = 12.0 + 2 * ROOF_OVERHANG
    height_m = 2 * FLOOR_TO_FLOOR + ROOF_RISE + 1.6
    sheet = Sheet(width_m, height_m)
    sheet.heading("SECTION A-A THROUGH STAIRCASE")
    base_x = ROOF_OVERHANG
    ground_y = height_m - 0.7

    def hx(m):
        return base_x + m

    def hy(level):
        return ground_y - level

    # cut wall envelope
    eave = hy(2 * FLOOR_TO_FLOOR)
    ridge_y = hy(2 * FLOOR_TO_FLOOR + ROOF_RISE)
    sheet.rect_m(hx(0.0), eave, hx(12.0), hy(0.0), outline=INK, width=3)
    sheet.line_m(hx(-ROOF_OVERHANG), eave, hx(6.0), ridge_y, INK, 4)
    sheet.line_m(hx(6.0), ridge_y, hx(12.0 + ROOF_OVERHANG), eave, INK, 4)
    sheet.line_m(hx(-ROOF_OVERHANG), eave, hx(12.0 + ROOF_OVERHANG), eave, INK, 3)
    # rafters
    for offset in (0.35, 0.7):
        sheet.line_m(hx(-ROOF_OVERHANG) + offset, eave + 0.02, hx(6.0) - offset * 0.5,
                     ridge_y + 0.12, LIGHT, 2)

    # ground slab and first floor slab (hatched band)
    for level in (0.0, FLOOR_TO_FLOOR):
        sheet.rect_m(hx(0.0), hy(level + SLAB_T), hx(12.0), hy(level), fill=(214, 214, 210))
        sheet.rect_m(hx(0.0), hy(level + SLAB_T), hx(12.0), hy(level), outline=INK, width=2)

    # ceiling lines
    sheet.line_m(hx(0.0), hy(FLOOR_TO_FLOOR - STOREY_HEIGHT), hx(12.0),
                 hy(FLOOR_TO_FLOOR - STOREY_HEIGHT), LIGHT, 2)
    sheet.line_m(hx(0.0), hy(2 * FLOOR_TO_FLOOR - STOREY_HEIGHT), hx(12.0),
                 hy(2 * FLOOR_TO_FLOOR - STOREY_HEIGHT), LIGHT, 2)

    # staircase: 14 risers of 0.214 m rising across the hall (x 4.6..6.9 on plan)
    stair_x0, stair_w, risers = 4.6, 2.3, 14
    for storey_index in (0, 1):
        y_from = storey_index * FLOOR_TO_FLOOR + SLAB_T
        y_to = (storey_index + 1) * FLOOR_TO_FLOOR
        rise = (y_to - y_from) / risers
        run = stair_w / risers
        for i in range(risers):
            y0 = y_from + rise * i
            x0 = stair_x0 + run * i
            sheet.line_m(hx(x0), hy(y0), hx(x0 + run), hy(y0), INK, 2)
            sheet.line_m(hx(x0 + run), hy(y0), hx(x0 + run), hy(y0 + rise), INK, 2)
        sheet.line_m(hx(stair_x0), hy(y_from), hx(stair_x0), hy(y_to), LIGHT, 2)

    # room labels in section
    sheet.text_m(hx(2.4), hy(1.3), "LIVING", sheet.f_small, anchor="mm")
    sheet.text_m(hx(2.4), hy(FLOOR_TO_FLOOR + 1.3), "FAMILY LOUNGE", sheet.f_small, anchor="mm")
    sheet.text_m(hx(9.6), hy(1.3), "BEDROOM", sheet.f_small, anchor="mm")
    sheet.text_m(hx(9.6), hy(FLOOR_TO_FLOOR + 1.3), "BEDROOM", sheet.f_small, anchor="mm")
    sheet.text_m(hx(5.8), hy(FLOOR_TO_FLOOR / 2), "STAIR", sheet.f_small, anchor="mm")
    sheet.text_m(hx(9.0), hy(2 * FLOOR_TO_FLOOR + 1.0), "ROOF VOID", sheet.f_small, anchor="mm")

    # level markers + dimensions
    for label, level in [
        ("FF +0.000", 0.0),
        ("FF +3.000", FLOOR_TO_FLOOR),
        ("FF +6.000", 2 * FLOOR_TO_FLOOR),
    ]:
        y = hy(level)
        sheet.line_m(hx(12.0), y, hx(13.0), y, LIGHT, 2)
        sheet.text_m(hx(13.1), y, label, sheet.f_small, anchor="lm")

    sheet.dim_line("y", 0.0, FLOOR_TO_FLOOR, 0.0, "3.00 m F-F", -1.0)
    sheet.dim_line("y", 0.0, 2 * FLOOR_TO_FLOOR, FLOOR_TO_FLOOR, "3.00 m F-F", -1.0)
    sheet.dim_line("x", ground_y, 0.0, 12.0, "12.00 m", 0.45)
    sheet.title_block(sheet_no, "SECTION A-A", "N.T.S.", "A")
    return sheet


def uncalibrated_sheet():
    spec = UNCALIBRATED
    sheet = Sheet(spec["width_m"], spec["depth_m"])
    sheet.heading("COTTAGE PLAN - NO DIMENSIONS")
    sheet.perimeter()
    sheet.partitions(spec["rooms"])
    for a, b, kind, at, centre, width in spec["doors"]:
        sheet.door(kind, at, centre, width)
    for room_id, wall, centre, width in spec["windows"]:
        sheet.window(wall, centre, width)
    # labels WITHOUT any dimension text - this sheet carries no physical scale
    sheet.room_labels(spec["rooms"], with_dimensions=False)
    sheet.title_block("05", "COTTAGE PLAN", "SCALE NOT STATED", "A")
    return sheet


def rooms_truth(rooms):
    out = []
    for rid, name, x0, y0, w0, h0, rtype in rooms:
        out.append(
            {
                "id": rid,
                "label": name,
                "room_type": rtype,
                "x0_m": x0,
                "y0_m": y0,
                "width_m": w0,
                "depth_m": h0,
                "area_m2": round(w0 * h0, 4),
                "polygon_m": [[x0, y0], [x0 + w0, y0], [x0 + w0, y0 + h0], [x0, y0 + h0]],
            }
        )
    return out


def main():
    sheets = {
        "01_ground_floor_plan": (
            floor_plan_sheet(STOREYS[0], "01", "GROUND FLOOR PLAN"),
            {
                "document_type": "floor_plan",
                "storey_index": 0,
                "storey_name": "Ground Floor",
                "has_dimensions": True,
                "units": "metric",
            },
        ),
        "02_first_floor_plan": (
            floor_plan_sheet(STOREYS[1], "02", "FIRST FLOOR PLAN"),
            {
                "document_type": "floor_plan",
                "storey_index": 1,
                "storey_name": "First Floor",
                "has_dimensions": True,
                "units": "metric",
            },
        ),
        "03_front_elevation": (
            elevation_sheet("03"),
            {"document_type": "elevation", "storey_index": None, "has_dimensions": True,
             "units": "metric"},
        ),
        "04_building_section": (
            section_sheet("04"),
            {"document_type": "section", "storey_index": None, "has_dimensions": True,
             "units": "metric"},
        ),
        "05_uncalibrated_cottage_plan": (
            uncalibrated_sheet(),
            {"document_type": "floor_plan", "storey_index": None, "has_dimensions": False,
             "units": "unknown"},
        ),
    }

    manifest = {
        "schema_version": "1.0",
        "pack": "creston_architectural_test_pack",
        "generator": "build_test_pack.py",
        "render_scale_px_per_m": SCALE,
        "pdf_dpi": 300,
        "note": (
            "ground_truth.json is evaluation data. It must never be read by the "
            "reconstruction engine or passed as a runtime calibration input."
        ),
        "sheets": {},
    }
    for stem, (sheet, meta) in sheets.items():
        png, pdf = sheet.save(stem)
        manifest["sheets"][stem] = {
            **meta,
            "png": f"sheets/{png.name}",
            "pdf": f"sheets/{pdf.name}",
            "png_bytes": png.stat().st_size,
            "pdf_bytes": pdf.stat().st_size,
            "pixel_size": [sheet.w, sheet.h],
            "revision": "A",
        }

    ground_truth = {
        "schema_version": "1.0",
        "evaluation_only": True,
        "building": {
            "name": "Creston Test Villa",
            "footprint_m": {"width": 12.0, "depth": 9.0},
            "storeys": 2,
            "storey_height_m": STOREY_HEIGHT,
            "slab_thickness_m": SLAB_T,
            "floor_to_floor_m": FLOOR_TO_FLOOR,
            "total_height_to_ridge_m": round(2 * FLOOR_TO_FLOOR + ROOF_RISE, 3),
            "roof_rise_m": ROOF_RISE,
            "roof_overhang_m": ROOF_OVERHANG,
            "exterior_wall_thickness_m": EXTERIOR_T,
            "partition_thickness_m": 0.10,
            "units": "metric",
        },
        "storeys": [
            {
                "index": 0,
                "name": "Ground Floor",
                "elevation_m": 0.0,
                "area_m2": 108.0,
                "rooms": rooms_truth(GROUND_ROOMS),
                "room_count": len(GROUND_ROOMS),
                "stair_envelope_m": {"x0": 4.6, "y0": 5.0, "x1": 6.9, "y1": 8.6, "risers": 14},
            },
            {
                "index": 1,
                "name": "First Floor",
                "elevation_m": FLOOR_TO_FLOOR,
                "area_m2": 108.0,
                "rooms": rooms_truth(FIRST_ROOMS),
                "room_count": len(FIRST_ROOMS),
                "stair_envelope_m": {"x0": 4.6, "y0": 5.0, "x1": 6.9, "y1": 8.6, "risers": 14},
            },
        ],
        "alignment": {
            "ground_and_first_share_exterior_walls": True,
            "stair_same_plan_position": True,
            "expected_vertical_offset_m": FLOOR_TO_FLOOR,
        },
        "uncalibrated_building": {
            "footprint_m": {"width": 10.0, "depth": 8.0},
            "room_count": len(UNCALIBRATED["rooms"]),
            "rooms": rooms_truth(UNCALIBRATED["rooms"]),
            "has_dimension_annotation": False,
            "expected_engine_behaviour": "needs_scale_confirmation",
        },
        "irregular_buildings": {},
    }

    add_irregular_sheets(manifest, ground_truth)

    (PACK_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    (PACK_DIR / "ground_truth.json").write_text(
        json.dumps(ground_truth, indent=2), encoding="utf-8"
    )

    total_area_g = round(sum(r[4] * r[5] for r in GROUND_ROOMS), 4)
    total_area_f = round(sum(r[4] * r[5] for r in FIRST_ROOMS), 4)
    print("sheets written:")
    for stem in sheets:
        print("  ", stem)
    for stem in ground_truth["irregular_buildings"]:
        print("  ", stem)
    print(f"ground floor tiles to {total_area_g} m2 (footprint 108.0)")
    print(f"first floor tiles to {total_area_f} m2 (footprint 108.0)")


def add_irregular_sheets(manifest, ground_truth):
    """Render the four irregular-footprint sheets from the same model that
    produces their ground truth, and assert the rooms tile the outline."""
    from irregular_pack import BUILDINGS, area_of, bbox_of, verify
    from render_poly import PolySheet

    irregular = {}
    for index, (stem, building) in enumerate(sorted(BUILDINGS.items()), start=6):
        building = dict(building)
        building["sheet_no"] = f"{index:02d}"
        check = verify(building)
        if not check["tiles_exactly"]:
            raise AssertionError(
                f"{stem}: rooms cover {check['rooms_area_m2']} m2 of a "
                f"{check['outline_area_m2']} m2 outline"
            )
        image = PolySheet(building).render()
        png = SHEETS_DIR / f"{stem}.png"
        pdf = SHEETS_DIR / f"{stem}.pdf"
        image.save(str(png), "PNG", optimize=True)
        image.convert("RGB").save(str(pdf), "PDF", resolution=PDF_DPI)

        x0, y0, x1, y1 = bbox_of(building)
        manifest["sheets"][stem] = {
            "document_type": "floor_plan",
            "storey_index": None,
            "has_dimensions": True,
            "units": "metric",
            "png": f"sheets/{png.name}",
            "pdf": f"sheets/{pdf.name}",
            "png_bytes": png.stat().st_size,
            "pdf_bytes": pdf.stat().st_size,
            "pixel_size": [image.size[0], image.size[1]],
            "revision": "A",
            "footprint_m": {"width": round(x1 - x0, 4), "depth": round(y1 - y0, 4)},
            "outline_area_m2": check["outline_area_m2"],
            "room_count": check["room_count"],
        }
        irregular[stem] = {
            "title": building["title"],
            "footprint_m": {"width": round(x1 - x0, 4), "depth": round(y1 - y0, 4)},
            "outline_polygon_m": building["outline"],
            "outline_area_m2": check["outline_area_m2"],
            "room_count": check["room_count"],
            "door_count": check["door_count"],
            "window_count": check["window_count"],
            "rooms": [
                {
                    "id": room["id"],
                    "label": room["label"],
                    "room_type": room["type"],
                    "polygon_m": room["polygon"],
                    "area_m2": round(area_of(room["polygon"]), 4),
                }
                for room in building["rooms"]
            ],
        }
    ground_truth["irregular_buildings"] = irregular


if __name__ == "__main__":
    main()