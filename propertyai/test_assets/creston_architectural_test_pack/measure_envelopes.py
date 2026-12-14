"""Measure the CURRENT Level 4.1 envelope algorithm against the pack ground truth.

Reports, per drawing: envelope bbox error, aspect error, room count, false
positives, missed rooms, matched-room polygon IoU, and the calibration outcome
when the drawing's own overall dimensions are supplied.

Read-only with respect to the engine. Ground truth is loaded here and never
passed into the parser except as an explicit client statement of overall size.
"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import numpy as np
from shapely.geometry import Polygon

PACK = Path(__file__).resolve().parent
ENGINE = PACK.parents[1] / "floor_plan_reconstruction"
sys.path.insert(0, str(ENGINE))

from improved_floor_plan_parser import ImprovedFloorPlanParser  # noqa: E402

SHEETS = PACK / "sheets"
GT = json.loads((PACK / "ground_truth.json").read_text(encoding="utf-8"))
MANIFEST = json.loads((PACK / "manifest.json").read_text(encoding="utf-8"))
SCALE = 100.0
parser = ImprovedFloorPlanParser()


def iou(a, b):
    pa, pb = Polygon(a), Polygon(b)
    if not pa.is_valid or not pb.is_valid:
        return 0.0
    inter = pa.intersection(pb).area
    union = pa.union(pb).area
    return inter / union if union else 0.0


def match_rooms(gt_rooms, det_rooms):
    """Greedy best-IoU matching, area first so big rooms claim their partner."""
    remaining = list(range(len(det_rooms)))
    pairs = []
    for g in sorted(gt_rooms, key=lambda r: -Polygon(r["polygon_m"]).area):
        gi = gt_rooms.index(g)
        if not remaining:
            pairs.append((gi, None, 0.0))
            continue
        scores = [
            (iou(g["polygon_m"], det_rooms[d]["polygon_m"]) if det_rooms[d].get("polygon_m") else 0.0, d)
            for d in remaining
        ]
        best, d = max(scores)
        remaining.remove(d)
        pairs.append((gi, d, best))
    return pairs


CASES = []
for index in (0, 1):
    storey = GT["storeys"][index]
    stem = ("01_ground_floor_plan", "02_first_floor_plan")[index]
    CASES.append((stem, storey["rooms"], storey["room_count"],
                  GT["building"]["footprint_m"], "storey"))
CASES.append(("05_uncalibrated_cottage_plan", GT["uncalibrated_building"]["rooms"],
              GT["uncalibrated_building"]["room_count"],
              GT["uncalibrated_building"]["footprint_m"], "uncalibrated"))
for stem, spec in sorted(GT.get("irregular_buildings", {}).items()):
    CASES.append((stem, spec["rooms"], spec["room_count"], spec["footprint_m"], "irregular"))

rows = []
print("%-32s %-6s %-14s %-9s %-9s %-8s %s" % (
    "drawing", "kind", "envelope px", "werr%", "herr%", "aerr%", "rooms det/true"))
print("-" * 108)
for stem, gt_rooms, gt_count, footprint, kind in CASES:
    png = SHEETS / f"{stem}.png"
    if not png.is_file():
        print("%-32s MISSING" % stem)
        continue
    job = f"411-{stem}"
    res = asyncio.run(parser.parse_floor_plan(job, str(png), None, None))
    if res.get("status") != "completed":
        print("%-32s %-6s FAILED %s" % (stem, kind, res.get("error_code")))
        rows.append({"drawing": stem, "kind": kind, "status": res.get("error_code")})
        continue
    fp = res["footprint_px"]
    tw, th = footprint["width"] * SCALE, footprint["depth"] * SCALE
    werr = 100 * (fp["width"] - tw) / tw
    herr = 100 * (fp["height"] - th) / th
    ta, da = tw / th, fp["width"] / fp["height"]
    aerr = 100 * (da - ta) / ta
    det = res["rooms"]
    pairs = match_rooms(gt_rooms, det)
    matched = [p for p in pairs if p[1] is not None and p[2] > 0.05]
    ious = [p[2] for p in matched]
    missed = [gt_rooms[p[0]]["id"] for p in pairs if p[1] is None or p[2] <= 0.05]
    false_pos = len(det) - len({p[1] for p in matched})
    mean_iou = float(np.mean(ious)) if ious else 0.0
    min_iou = float(np.min(ious)) if ious else 0.0
    print("%-32s %-6s %5dx%-6d %-9.1f %-9.1f %-8.1f %d/%d  IoU %.3f (%.3f) FP %d miss %d" % (
        stem, kind, fp["width"], fp["height"], werr, herr, aerr,
        len(det), gt_count, mean_iou, min_iou, false_pos, len(missed)))

    # calibration outcome when the client states the drawing's overall size
    from improved_floor_plan_parser import FloorPlanParseError

    try:
        cal = asyncio.run(parser.parse_floor_plan(job + "-cal", str(png),
                                                 footprint["width"], footprint["depth"]))
    except FloorPlanParseError as exc:
        cal = {"status": "failed", "error_code": "dimensions_rejected",
               "error": str(exc)[:120]}
    if cal.get("status") == "completed":
        got_scale = cal["scale_pixels_per_meter"]
        # The drawing was authored at exactly 100 px per metre, so a correct
        # calibration of the true envelope must return that value.
        expected = SCALE
        cal_note = "resolved=%s scale=%.1f err %+.1f%%" % (
            cal["scale_resolved"], got_scale,
            100 * (got_scale - expected) / expected)
    else:
        cal_note = "REJECTED: " + str(cal.get("error"))[:60]
    print("      calibration -> %s" % cal_note)
    print("      missed rooms: %s" % (missed or "none"))

    rows.append({
        "drawing": stem, "kind": kind, "status": "completed",
        "detected_envelope_px": fp,
        "truth_envelope_px": {"width": tw, "height": th},
        "width_error_percent": round(werr, 2),
        "height_error_percent": round(herr, 2),
        "aspect_error_percent": round(aerr, 2),
        "detected_rooms": len(det), "truth_rooms": gt_count,
        "mean_room_iou": round(mean_iou, 4),
        "min_room_iou": round(min_iou, 4),
        "false_positive_regions": false_pos,
        "missed_rooms": missed,
        "scale_resolved_without_dimensions": res["scale_resolved"],
        "calibration_with_overall_dimensions": cal_note,
        "envelope_analysis": (res.get("segmentation") or {}).get("envelope_analysis"),
    })

out = PACK / "diagnostics"
out.mkdir(exist_ok=True)
(out / "baseline_4_1_1.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
print("\nwrote diagnostics/baseline_4_1_1.json")
