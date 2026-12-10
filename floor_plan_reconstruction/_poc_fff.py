"""AI proof-of-concept: act as the understanding layer for FFF.pdf, feed the
resulting structure into the EXISTING engine (manual-outline -> geometry), and
render the reconstructed model. No CV parsing, no benchmark dimensions injected.
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path

import fitz
import numpy as np
import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection

HERE = Path(__file__).resolve().parent
OUT = HERE / "output" / "_poc_fff"
OUT.mkdir(parents=True, exist_ok=True)
SRC_PDF = Path(r"C:/Users/Mackenzie Campbel/Downloads/FFF.pdf")

# ---- 1. Rasterize the client sheet (only used for image bounds; geometry is authored) ----
doc = fitz.open(str(SRC_PDF))
pix = doc[0].get_pixmap(matrix=fitz.Matrix(2, 2))
raster = OUT / "fff_raster.png"
pix.save(str(raster))
img = cv2.imread(str(raster))
IMG_H, IMG_W = img.shape[:2]

# ---- 2. THE AI UNDERSTANDING OUTPUT (metres; feet-and-inches converted exactly) ----
# 1 ft = 0.3048 m. Rooms are laid out to match the drawing's arrangement,
# ignoring the empty plot rectangle and the red/black dimension lines.
FT = 0.3048
SCALE_PX = 80.0
OX, OY = 40.0, 40.0

# (id, label, x_m, y_m, w_m, d_m, room_type, printed)
ROOMS = [
    ("mb1",   "M.BED",   0.00, 0.00, 3.35, 3.51, "bedroom",     "11'0\"x11'6\""),
    ("hall1", "HALL",    3.35, 0.00, 3.05, 3.51, "hallway",     "10'0\"x11'6\""),
    ("kit1",  "KITCHEN", 6.40, 0.00, 2.97, 3.51, "kitchen",     "9'9\"x6'3\""),
    ("md1",   "M.D",     9.37, 0.00, 4.04, 3.51, "utility",     "dressing"),
    ("wc1",   "TOILET",  0.00, 3.51, 1.63, 1.73, "bathroom",    "5'4\"x5'8\""),
    ("wc2",   "TOILET",  1.63, 3.51, 1.72, 1.73, "bathroom",    "5'4\"x5'8\""),
    ("hall2", "HALL",    3.35, 3.51, 10.06, 1.73, "hallway",    "corridor"),
    ("mb2",   "M.BED",   0.00, 5.24, 3.35, 3.51, "bedroom",     "11'0\"x11'6\""),
    ("hall3", "HALL",    3.35, 5.24, 5.03, 3.51, "living_room", "16'6\"x10'0\""),
    ("kit2",  "KITCHEN", 8.38, 5.24, 2.97, 3.51, "kitchen",     "9'9\"x5'8\""),
    ("stair", "STAIRS",  11.35, 5.24, 2.06, 3.51, "hallway",    "staircase"),
]
ROOM_INDEX = {r[0]: i for i, r in enumerate(ROOMS)}
ENV_W = max(r[2] + r[4] for r in ROOMS)
ENV_D = max(r[3] + r[5] for r in ROOMS)

# (roomA, roomB, orientation, at_m, centre_m, width_m)
DOORS = [
    ("hall2", "hall1", "horizontal", 3.51, 4.85, 0.9),
    ("hall2", "kit1",  "horizontal", 3.51, 7.88, 0.9),
    ("hall2", "md1",   "horizontal", 3.51, 11.38, 0.9),
    ("hall2", "wc2",   "vertical",   3.35, 4.37, 0.8),
    ("hall2", "hall3", "horizontal", 5.24, 5.86, 1.0),
    ("hall2", "kit2",  "horizontal", 5.24, 9.86, 0.9),
    ("hall2", "stair", "horizontal", 5.24, 12.38, 0.9),
    ("mb1",   "hall1", "vertical",   3.35, 1.75, 0.9),
    ("wc1",   "mb2",   "horizontal", 5.24, 0.80, 0.7),
    ("mb2",   "hall3", "vertical",   3.35, 7.00, 0.9),
]


def to_px_rect(x, y, w, d):
    x0, y0 = OX + x * SCALE_PX, OY + y * SCALE_PX
    x1, y1 = OX + (x + w) * SCALE_PX, OY + (y + d) * SCALE_PX
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def door_px(orientation, at_m, centre_m):
    if orientation == "horizontal":
        return [OX + centre_m * SCALE_PX, OY + at_m * SCALE_PX]
    return [OX + at_m * SCALE_PX, OY + centre_m * SCALE_PX]


rooms_in = [{"polygon_px": to_px_rect(r[2], r[3], r[4], r[5])} for r in ROOMS]
doors_in = [
    {"orientation": o, "center_px": door_px(o, at, ce), "width_px": w * SCALE_PX}
    for (_a, _b, o, at, ce, w) in DOORS
]

# ---- 3. Feed the authored structure into the EXISTING engine ----
from improved_floor_plan_parser import ImprovedFloorPlanParser
from geometry_builder import GeometryBuilder
from scene_validator import SceneValidator
from repair_engine import SceneRepairEngine
from furnishing import furnish_floor_plan
from room_types import apply_names

JOB = "_poc_fff"


async def main():
    parser = ImprovedFloorPlanParser()
    plan = await parser.parse_manual_outline(
        JOB, str(raster), ENV_W, ENV_D, rooms_in, doorways=doors_in
    )
    if plan.get("status") != "completed":
        print("PARSE FAILED:", plan.get("error_code"), plan.get("error"))
        print(json.dumps(plan.get("warnings", []), indent=2))
        return plan

    room_metadata = {
        i: {"room_type": r[6], "name": r[1], "source": "ai_understanding"}
        for i, r in enumerate(ROOMS)
    }

    builder = GeometryBuilder()
    validator = SceneValidator()

    async def _furnish(p, metadata, f_style, f_variant, allow_partial):
        return furnish_floor_plan(
            p.get("rooms") or [], metadata, p.get("doorways") or [],
            p.get("windows") or [], f_style, f_variant, allow_partial=allow_partial,
        )

    async def _build_scene(p, planned_furnishing, f_style):
        return await builder.build_geometry(
            JOB, p, {}, 1, ENV_W, ENV_D, None,
            photo_manifest=None, room_metadata=room_metadata,
            use_photo_floor_textures=False, furnishing=planned_furnishing, style=f_style,
        )

    async def _validate_scene(geometry, p, planned_furnishing):
        return await validator.validate_scene(
            JOB, geometry, photo_manifest=None, floor_plan_result=p,
            furnishing=planned_furnishing,
        )

    # Use the REAL production controller so the same normalized plan is fed to
    # build and validate (this is what the direct-call shortcut skipped).
    repair = await SceneRepairEngine().run(
        job_id=JOB, plan=plan, room_metadata=room_metadata, style="modern", variant=0,
        furnish=_furnish, build=_build_scene, validate=_validate_scene,
        log=lambda m: None,
    )
    validation = repair.get("validation") or {}
    rooms = (repair.get("plan") or plan).get("rooms", [])
    glb = HERE / "output" / JOB / "scene.glb"
    print("\n=== ENGINE RESULT (existing pipeline, AI-authored structure) ===")
    print("rooms:", len(rooms), "walls:", len(plan.get('wall_segments', [])),
          "doorways:", len(plan.get('doorways', [])))
    print("scale_source:", plan.get("scale_source"), "ppm:", plan.get("scale_pixels_per_meter"))
    print("geometry_valid:", validation.get("geometry_valid"),
          "navigation:", validation.get("navigation_available"))
    print("scene.glb:", glb, "exists:", glb.exists(),
          "size_kb:", round(glb.stat().st_size / 1024, 1) if glb.exists() else 0)
    print("errors:", validation.get("errors", []))
    failed = [k for k, v in (validation.get("checks") or {}).items() if v is False]
    print("failed_checks:", failed)
    print("warnings:", validation.get("warnings", [])[:8])
    return {"plan": plan, "validation": validation}


result = asyncio.run(main())


# ---- 4. Render top-down + isometric from the authored geometry ----
TYPE_COLOR = {
    "bedroom": "#8ecae6", "hallway": "#e0e0e0", "living_room": "#bde0fe",
    "kitchen": "#ffd6a5", "bathroom": "#caffbf", "utility": "#cdb4db",
}

fig, ax = plt.subplots(figsize=(9, 6.2))
for (rid, label, x, y, w, d, rtype, printed) in ROOMS:
    ax.add_patch(plt.Rectangle((x, y), w, d, fill=True,
                               facecolor=TYPE_COLOR.get(rtype, "#dddddd"),
                               edgecolor="#222", linewidth=2))
    ax.text(x + w / 2, y + d / 2, f"{label}\n{printed}", ha="center", va="center",
            fontsize=8, weight="bold")
for (a, b, o, at, ce, w) in DOORS:
    if o == "horizontal":
        ax.plot([ce - w / 2, ce + w / 2], [at, at], color="#d62828", lw=4, solid_capstyle="round")
    else:
        ax.plot([at, at], [ce - w / 2, ce + w / 2], color="#d62828", lw=4, solid_capstyle="round")
ax.set_xlim(0, ENV_W); ax.set_ylim(ENV_D, 0); ax.set_aspect("equal")
ax.set_title("FFF.pdf — reconstructed by AI-understanding layer (red = doors)")
ax.set_xlabel("x (m)"); ax.set_ylabel("y (m)")
top_png = OUT / "poc_topdown.png"
fig.savefig(top_png, dpi=120, bbox_inches="tight"); plt.close(fig)

fig = plt.figure(figsize=(9, 7))
ax = fig.add_subplot(111, projection="3d")
H = 2.8
for (rid, label, x, y, w, d, rtype, printed) in ROOMS:
    z0, z1 = 0, H
    verts = [
        [(x, y, z0), (x + w, y, z0), (x + w, y + d, z0), (x, y + d, z0)],
        [(x, y, z1), (x + w, y, z1), (x + w, y + d, z1), (x, y + d, z1)],
        [(x, y, z0), (x, y, z1), (x, y + d, z1), (x, y + d, z0)],
        [(x + w, y, z0), (x + w, y, z1), (x + w, y + d, z1), (x + w, y + d, z0)],
        [(x, y, z0), (x, y, z1), (x + w, y, z1), (x + w, y, z0)],
        [(x, y + d, z0), (x, y + d, z1), (x + w, y + d, z1), (x + w, y + d, z0)],
    ]
    ax.add_collection3d(Poly3DCollection(verts, facecolor=TYPE_COLOR.get(rtype, "#ddd"),
                                         edgecolor="#333", linewidths=0.6, alpha=0.55))
    ax.text(x + w / 2, y + d / 2, z1, label, ha="center", va="center", fontsize=7, weight="bold")
ax.set_xlim(0, ENV_W); ax.set_ylim(0, ENV_D); ax.set_zlim(0, H)
ax.set_box_aspect((ENV_W, ENV_D, H))
ax.set_xlabel("x"); ax.set_ylabel("y"); ax.set_zlabel("z")
ax.set_title("FFF.pdf — 3D dollhouse from reconstructed rooms")
iso_png = OUT / "poc_isometric.png"
fig.savefig(iso_png, dpi=120, bbox_inches="tight"); plt.close(fig)

print("\nrendered:", top_png)
print("rendered:", iso_png)
