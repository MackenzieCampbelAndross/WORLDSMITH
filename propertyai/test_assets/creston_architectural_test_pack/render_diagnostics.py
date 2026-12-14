"""Render Level 4.1 envelope diagnostics for every test-pack sheet.

Each panel shows, side by side: the original sheet, the rejected annotation
regions, the wall-bounded building regions, and the final envelope. Written to
test_assets/creston_architectural_test_pack/diagnostics/ and nowhere else.
"""
from __future__ import annotations

import asyncio
import json
import os
import sys
from pathlib import Path

import cv2
import numpy as np

PACK = Path(__file__).resolve().parent
ENGINE = PACK.parents[1] / "floor_plan_reconstruction"
sys.path.insert(0, str(ENGINE))

from improved_floor_plan_parser import ImprovedFloorPlanParser  # noqa: E402

DATA_DIR = Path(os.environ.get("REALESTAI_DATA_DIR") or str(ENGINE)).expanduser().resolve()
DIAG = PACK / "diagnostics"
DIAG.mkdir(exist_ok=True)
SHEETS = PACK / "sheets"

TRUTH = json.loads((PACK / "ground_truth.json").read_text(encoding="utf-8"))
BUILDING = TRUTH["building"]
PPM = 100.0

TARGETS = {
    "01_ground_floor_plan": ("floor_plan", 0),
    "02_first_floor_plan": ("floor_plan", 1),
    "03_front_elevation": ("elevation", None),
    "04_building_section": ("section", None),
    "05_uncalibrated_cottage_plan": ("floor_plan_uncalibrated", None),
}

parser = ImprovedFloorPlanParser()
summary = []

for stem, (kind, storey_index) in TARGETS.items():
    png = SHEETS / f"{stem}.png"
    job_id = f"diag-{stem}"
    result = asyncio.run(parser.parse_floor_plan(job_id, str(png), None, None))
    if result.get("status") != "completed":
        summary.append({"sheet": stem, "status": result.get("error_code")})
        continue

    analysis = (result.get("segmentation") or {}).get("envelope_analysis") or {}
    base = cv2.imread(str(png), cv2.IMREAD_GRAYSCALE)
    panels = []
    for title, index in (("original sheet", 0), ("wall mask", 1), ("regions + envelope", 2)):
        canvas = cv2.cvtColor(base, cv2.COLOR_GRAY2BGR)
        if index == 1:
            mask = cv2.imread(
                str(DATA_DIR / "geometry" / job_id / "walls_mask.png"), cv2.IMREAD_GRAYSCALE
            )
            if mask is not None:
                canvas = cv2.cvtColor(mask, cv2.COLOR_GRAY2BGR)
        if index == 2:
            for bbox in analysis.get("rejected_bboxes") or []:
                cv2.rectangle(
                    canvas,
                    (bbox["x"], bbox["y"]),
                    (bbox["x"] + bbox["width"], bbox["y"] + bbox["height"]),
                    (0, 0, 255), 3,
                )
                cv2.putText(canvas, "ANNOTATION", (bbox["x"] + 6, bbox["y"] + 34),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 255), 2)
            for room in result["rooms"]:
                x, y, w, h = room["bounds_px"]
                cv2.rectangle(canvas, (x, y), (x + w, y + h), (0, 170, 0), 3)
            env = analysis.get("building_bbox") or analysis.get("original_bbox")
            if env:
                cv2.rectangle(
                    canvas,
                    (env["x"], env["y"]),
                    (env["x"] + env["width"], env["y"] + env["height"]),
                    (255, 90, 0), 5,
                )
                cv2.putText(canvas, "ENVELOPE", (env["x"] + 8, env["y"] - 12),
                            cv2.FONT_HERSHEY_SIMPLEX, 1.0, (255, 90, 0), 3)
        label = np.full((46, canvas.shape[1], 3), 235, dtype=np.uint8)
        cv2.putText(label, title, (10, 32), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (20, 20, 20), 2)
        panels.append(np.vstack([label, canvas]))
    strip = np.hstack(panels)
    out = DIAG / f"{stem}_envelope.png"
    cv2.imwrite(str(out), strip)

    row = {
        "sheet": stem,
        "kind": kind,
        "applied": analysis.get("applied"),
        "reason": analysis.get("reason"),
        "regions_total": analysis.get("regions_total"),
        "building_regions": analysis.get("building_regions"),
        "rejected_regions": analysis.get("rejected_regions"),
        "reference_thickness_px": analysis.get("reference_thickness_px"),
        "threshold_px": analysis.get("threshold_px"),
        "detected_envelope_px": result["footprint_px"],
        "detected_envelope_m_assumed": result["footprint_m"],
        "detected_rooms": len(result["rooms"]),
        "diagnostic_image": f"diagnostics/{out.name}",
    }

    if storey_index is not None:
        storey = TRUTH["storeys"][storey_index]
        tw = BUILDING["footprint_m"]["width"] * PPM
        th = BUILDING["footprint_m"]["depth"] * PPM
        got = result["footprint_px"]
        row["truth_envelope_px"] = {"width": tw, "height": th}
        row["truth_rooms"] = storey["room_count"]
        row["width_error_percent"] = round(100 * (got["width"] - tw) / tw, 2)
        row["height_error_percent"] = round(100 * (got["height"] - th) / th, 2)
        truth_aspect = tw / th
        got_aspect = got["width"] / got["height"]
        row["aspect_error_percent"] = round(100 * (got_aspect - truth_aspect) / truth_aspect, 2)
        row["false_regions"] = row["rejected_regions"]
    summary.append(row)

    print("%-30s applied=%-5s rooms %s/%s  werr %s herr %s -> %s" % (
        stem, row.get("applied"), row.get("building_regions"), row.get("regions_total"),
        row.get("width_error_percent"), row.get("height_error_percent"), out.name))

(DIAG / "envelope_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
print(f"\nwrote {len(summary)} panels + diagnostics/envelope_summary.json")
