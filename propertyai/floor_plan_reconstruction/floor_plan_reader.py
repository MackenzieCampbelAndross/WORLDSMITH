"""Automatic floor-plan reader: VLM structure -> engine plan -> GLB.

Division of labour (the whole point of the redesign):
  - the VLM supplies SEMANTICS + TOPOLOGY (rooms, labels, types, printed sizes,
    door pairs, stairs) and approximate normalised positions;
  - this module supplies MEASUREMENT + GEOMETRY (exact metres from feet/inches,
    wall tiling, door placement on shared edges, scale) and runs the real engine.
"""
from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
FT = 0.3048
SCALE_PX = 80.0
OX = OY = 40.0


def parse_feet(value: str | float) -> float:
    """'11'6\"', '16'6\"', '58'-10\"', '46'', or a plain metre float -> metres."""
    if isinstance(value, (int, float)):
        return float(value)
    s = str(value).strip().replace("''", '"')
    m = re.match(r"""^(\d+)\s*['′]?\s*(\d{1,2})?\s*(?:''|")?""", s)
    if not m:
        return float(s)
    feet = int(m.group(1))
    inches = int(m.group(2)) if m.group(2) else 0
    return round(feet * FT + inches * FT / 12.0, 3)


def _rect(room: Dict) -> Tuple[float, float, float, float]:
    x, y = float(room["x_m"]), float(room["y_m"])
    return x, y, x + float(room["w_m"]), y + float(room["d_m"])


def to_px(x: float, y: float) -> Tuple[float, float]:
    return OX + x * SCALE_PX, OY + y * SCALE_PX


def build_structured_plan(layout: Dict, raster_path: Path, job_id: str) -> Dict:
    """Deterministic geometry from a VLM-style layout (rooms in metres + door pairs)."""
    rooms = layout["rooms"]
    by_id = {r["id"]: r for r in rooms}

    rooms_in = []
    for r in rooms:
        x0, y0 = to_px(float(r["x_m"]), float(r["y_m"]))
        x1, y1 = to_px(float(r["x_m"]) + float(r["w_m"]), float(r["y_m"]) + float(r["d_m"]))
        rooms_in.append({"polygon_px": [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]})

    doors_in = []
    for pair in layout.get("doors", []):
        a, b = by_id[pair["a"]], by_id[pair["b"]]
        ax0, ay0, ax1, ay1 = _rect(a)
        bx0, by0, bx1, by1 = _rect(b)
        width_m = float(pair.get("width_m", 0.9))
        # vertical shared edge (a left of b or vice versa)
        if abs(ax1 - bx0) < 0.2 or abs(bx1 - ax0) < 0.2:
            line = ax1 if abs(ax1 - bx0) < abs(bx1 - ax0) else bx1
            lo, hi = max(ay0, by0), min(ay1, by1)
            cx, cy = to_px(line, (lo + hi) / 2.0)
            doors_in.append({"orientation": "vertical", "center_px": [cx, cy], "width_px": width_m * SCALE_PX})
        else:
            line = ay1 if abs(ay1 - by0) < abs(by1 - ay0) else by1
            lo, hi = max(ax0, bx0), min(ax1, bx1)
            cx, cy = to_px((lo + hi) / 2.0, line)
            doors_in.append({"orientation": "horizontal", "center_px": [cx, cy], "width_px": width_m * SCALE_PX})

    env_w = max(_rect(r)[2] for r in rooms)
    env_d = max(_rect(r)[3] for r in rooms)

    from improved_floor_plan_parser import ImprovedFloorPlanParser
    from geometry_builder import GeometryBuilder
    from scene_validator import SceneValidator
    from repair_engine import SceneRepairEngine
    from furnishing import furnish_floor_plan

    plan = asyncio.run(ImprovedFloorPlanParser().parse_manual_outline(
        job_id, str(raster_path), env_w, env_d, rooms_in, doorways=doors_in,
    ))
    if plan.get("status") != "completed":
        return {"ok": False, "error": plan.get("error"), "code": plan.get("error_code")}

    room_metadata = {
        i: {"room_type": r.get("type", "unknown"), "name": r.get("label", ""), "source": "ai_understanding"}
        for i, r in enumerate(rooms)
    }
    builder, validator = GeometryBuilder(), SceneValidator()

    async def _furnish(p, md, style, variant, allow_partial):
        return furnish_floor_plan(p.get("rooms") or [], md, p.get("doorways") or [],
                                  p.get("windows") or [], style, variant, allow_partial=allow_partial)

    async def _build(p, pf, style):
        return await builder.build_geometry(job_id, p, {}, 1, env_w, env_d, None,
                                            photo_manifest=None, room_metadata=room_metadata,
                                            use_photo_floor_textures=False, furnishing=pf, style=style)

    async def _validate(g, p, pf):
        return await validator.validate_scene(job_id, g, photo_manifest=None,
                                              floor_plan_result=p, furnishing=pf)

    repair = asyncio.run(SceneRepairEngine().run(
        job_id=job_id, plan=plan, room_metadata=room_metadata, style="modern", variant=0,
        furnish=_furnish, build=_build, validate=_validate, log=lambda m: None,
    ))
    validation = repair.get("validation") or {}
    return {
        "ok": True,
        "env_m": [round(env_w, 2), round(env_d, 2)],
        "rooms": len(rooms), "walls": len(plan.get("wall_segments", [])),
        "doorways": len(plan.get("doorways", [])),
        "scale_source": plan.get("scale_source"),
        "geometry_valid": validation.get("geometry_valid"),
        "navigation": validation.get("navigation_available"),
        "errors": validation.get("errors", []),
        "glb": str(HERE / "output" / job_id / "scene.glb"),
    }


# ---- Simulated VLM output for FFF.pdf (what the model is expected to produce) ----
# Rooms carry exact metric sizes from the printed feet/inches and a layout that
# tiles the building envelope. This proves the reader plumbing without the model.
FFF_LAYOUT = {
    "storey": "FIRST FLOOR",
    "units": "feet-inches",
    "rooms": [
        {"id": "mb1", "label": "M.BED", "type": "bedroom", "x_m": 0.00, "y_m": 0.00, "w_m": parse_feet("11'0\""), "d_m": parse_feet("11'6\"")},
        {"id": "hall1", "label": "HALL", "type": "hallway", "x_m": 3.35, "y_m": 0.00, "w_m": parse_feet("10'0\""), "d_m": parse_feet("11'6\"")},
        {"id": "kit1", "label": "KITCHEN", "type": "kitchen", "x_m": 6.40, "y_m": 0.00, "w_m": parse_feet("9'9\""), "d_m": parse_feet("11'6\"")},
        {"id": "md1", "label": "M.D", "type": "utility", "x_m": 9.37, "y_m": 0.00, "w_m": 4.04, "d_m": parse_feet("11'6\"")},
        {"id": "wc1", "label": "TOILET", "type": "bathroom", "x_m": 0.00, "y_m": 3.51, "w_m": parse_feet("5'4\""), "d_m": parse_feet("5'8\"")},
        {"id": "wc2", "label": "TOILET", "type": "bathroom", "x_m": 1.63, "y_m": 3.51, "w_m": 1.72, "d_m": parse_feet("5'8\"")},
        {"id": "hall2", "label": "HALL", "type": "hallway", "x_m": 3.35, "y_m": 3.51, "w_m": 10.06, "d_m": parse_feet("5'8\"")},
        {"id": "mb2", "label": "M.BED", "type": "bedroom", "x_m": 0.00, "y_m": 5.24, "w_m": parse_feet("11'0\""), "d_m": parse_feet("11'6\"")},
        {"id": "hall3", "label": "HALL", "type": "living_room", "x_m": 3.35, "y_m": 5.24, "w_m": 5.03, "d_m": parse_feet("11'6\"")},
        {"id": "kit2", "label": "KITCHEN", "type": "kitchen", "x_m": 8.38, "y_m": 5.24, "w_m": parse_feet("9'9\""), "d_m": parse_feet("11'6\"")},
        {"id": "stair", "label": "STAIRS", "type": "hallway", "x_m": 11.35, "y_m": 5.24, "w_m": 2.06, "d_m": parse_feet("11'6\"")},
    ],
    "doors": [
        {"a": "hall2", "b": "hall1"}, {"a": "hall2", "b": "kit1"}, {"a": "hall2", "b": "md1"},
        {"a": "hall2", "b": "wc2"}, {"a": "hall2", "b": "hall3"}, {"a": "hall2", "b": "kit2"},
        {"a": "hall2", "b": "stair"}, {"a": "mb1", "b": "hall1"}, {"a": "wc1", "b": "mb2"},
        {"a": "mb2", "b": "hall3"},
    ],
}

VLM_PROMPT = """You are reading an architectural floor plan. Output ONLY a JSON object, no prose.

Rules:
- Ignore the plot/site boundary and all red dimension-extension lines; they are not walls.
- The building outline is the black wall lines. List every ROOM inside it.
- For each room give: id (short), label (as printed), type (one of bedroom/living_room/kitchen/bathroom/hallway/utility/storage/outdoor), and the printed width and height EXACTLY as written (feet-inches like "11'6\"" or metres).
- Give each room an approximate position as fractions of the building box: x,y (top-left, 0..1) and w,h (0..1).
- List doorways as pairs of room ids that connect, plus any exterior entrance.
- Note units and the overall building width and height as printed.

Schema:
{"storey": str, "units": str, "overall": {"w": str, "h": str},
 "rooms": [{"id": str, "label": str, "type": str, "w": str, "h": str, "x": float, "y": float}],
 "doors": [{"a": str, "b": str}]}"""


def vlm_read_raw(image_path: Path, model_dir: str = "Qwen/Qwen2-VL-2B-Instruct") -> str:
    import torch
    from transformers import Qwen2VLForConditionalGeneration, AutoProcessor
    from qwen_vl_utils import process_vision_info

    processor = AutoProcessor.from_pretrained(model_dir)
    model = Qwen2VLForConditionalGeneration.from_pretrained(
        model_dir, torch_dtype=torch.float32, attn_implementation="eager", device_map="cpu"
    )
    model.eval()
    messages = [{"role": "user", "content": [
        {"type": "image", "image": str(image_path)},
        {"type": "text", "text": VLM_PROMPT},
    ]}]
    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    image_inputs, _ = process_vision_info(messages)
    inputs = processor(text=[text], images=image_inputs, return_tensors="pt")
    with torch.no_grad():
        out = model.generate(**inputs, max_new_tokens=768, do_sample=False)
    trimmed = [o[len(i):] for i, o in zip(inputs.input_ids, out)]
    return processor.batch_decode(trimmed, skip_special_tokens=True,
                                  clean_decode_input=True)[0]


def extract_json(raw: str) -> Optional[Dict]:
    start, end = raw.find("{"), raw.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        return json.loads(raw[start:end + 1])
    except json.JSONDecodeError:
        return None


def layout_from_vlm(vlm: Dict) -> Dict:
    """Map VLM approximate positions + printed sizes into a metric layout."""
    env_w = parse_feet(vlm.get("overall", {}).get("w", 13.4))
    env_d = parse_feet(vlm.get("overall", {}).get("h", 9.0))
    rooms = []
    for r in vlm.get("rooms", []):
        w_m = parse_feet(r.get("w", 1.0))
        d_m = parse_feet(r.get("h", 1.0))
        rooms.append({
            "id": r.get("id"), "label": r.get("label", ""), "type": r.get("type", "unknown"),
            "x_m": round(float(r.get("x", 0.0)) * env_w, 3),
            "y_m": round(float(r.get("y", 0.0)) * env_d, 3),
            "w_m": w_m, "d_m": d_m,
        })
    return {"rooms": rooms, "doors": vlm.get("doors", [])}


if __name__ == "__main__":
    import sys
    raster = HERE / "output" / "_poc_fff" / "fff_raster.png"
    if len(sys.argv) > 1 and sys.argv[1] == "vlm":
        raw = vlm_read_raw(raster)
        print("=== RAW VLM OUTPUT ===")
        print(raw)
        parsed = extract_json(raw)
        print("\n=== PARSED ===")
        print(json.dumps(parsed, indent=2) if parsed else "JSON PARSE FAILED")
        if parsed:
            layout = layout_from_vlm(parsed)
            print("\n=== MAPPED LAYOUT (rooms=%d) ===" % len(layout["rooms"]))
            print(json.dumps(layout, indent=2))
            print("\n=== BUILD RESULT ===")
            print(json.dumps(build_structured_plan(layout, raster, "_reader_vlm"), indent=2))
    else:
        print(json.dumps(build_structured_plan(FFF_LAYOUT, raster, "_reader_sim"), indent=2))

