"""The engine as six typed stages:

    plan_parser -> catalogue_resolver -> geometry_builder -> scene_composer
                -> validator -> exporter

run_pipeline() is behaviour-equivalent to
reconciled_pipeline.run_reconciled_reconstruction (same GLB, same validation
verdict; tests/test_engine_modules.py compares them on a real plan) and also
writes plan.json and scene_spec.json for the Blender and UE5 builders.

When multiple floor-plan sheets (or num_floors > 1) are provided, it delegates
to building_pipeline.run_building_reconstruction so each floor is parsed
independently, stacked vertically, and exported with a unified multi-level
plan.json and scene_spec.json.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from engine import exporter, plan_parser, scene_composer
from engine.contracts import (
    plan_json_from_internal as plan_from_parsed,
    scene_spec_from_internal as scene_spec_from_plan,
)
from engine.types import PipelineResult, PlanParseInput, ProgressCallback


def _build_multilevel_contracts(
    project_id: str,
    run_id: str,
    out_dir: Path,
    validation_report: Dict[str, Any],
    style: str,
    lighting_preset: str,
    material_pack: str,
    quality_tier: str,
) -> tuple[Dict[str, Any], Dict[str, Any]]:
    """Build multi-level plan.json and scene_spec.json from assembled building outputs."""
    house_model = json.loads((out_dir / "house_model.json").read_text(encoding="utf-8"))
    room_graph = json.loads((out_dir / "room_graph.json").read_text(encoding="utf-8"))
    furniture = json.loads((out_dir / "furniture.json").read_text(encoding="utf-8"))
    collision = json.loads((out_dir / "collision.json").read_text(encoding="utf-8"))

    storeys = list(validation_report.get("storeys") or house_model.get("storeys") or [])
    storey_h = float(validation_report.get("storey_height_m") or 2.8)
    levels = [
        {
            "index": int(s.get("index", idx)),
            "elevation_m": round(float(s.get("elevation_m", idx * storey_h)), 3),
            "height_m": round(float(s.get("height_m", storey_h)), 3),
        }
        for idx, s in enumerate(storeys)
    ] or [{"index": 0, "elevation_m": 0.0, "height_m": storey_h}]

    nodes_by_floor: Dict[int, List[Dict[str, Any]]] = {}
    for node in room_graph.get("nodes") or []:
        nodes_by_floor.setdefault(int(node.get("floor") or 0), []).append(node)

    walls_by_floor: Dict[int, List[Dict[str, Any]]] = {}
    for wall in collision.get("walls") or []:
        walls_by_floor.setdefault(int(wall.get("floor") or 0), []).append(wall)

    doors_by_floor: Dict[int, List[Dict[str, Any]]] = {}
    for door in collision.get("doors") or []:
        doors_by_floor.setdefault(int(door.get("floor") or 0), []).append(door)

    items_by_floor: Dict[int, List[Dict[str, Any]]] = {}
    for item in furniture.get("items") or []:
        items_by_floor.setdefault(int(item.get("floor") or 0), []).append(item)

    merged_plan: Optional[Dict[str, Any]] = None
    merged_spec: Optional[Dict[str, Any]] = None

    for lvl in levels:
        f_idx = int(lvl["index"])
        f_rooms = [
            {
                "id": int(n["id"]),
                "local_id": int(n.get("local_id", n["id"])),
                "name": str(n.get("name") or f"Room {n['id']}"),
                "type": n.get("room_type") or "unknown",
                "polygon_m": n.get("polygon") or [],
                "center_m": n.get("center") or [0.0, 0.0],
                "area_m2": float(n.get("area_m2") or 1.0),
            }
            for n in nodes_by_floor.get(f_idx, [])
            if len(n.get("polygon") or []) >= 3
        ]
        f_walls = [
            {
                "id": wi,
                "start_m": [float(w["min"][0]), float((w["min"][1] + w["max"][1]) / 2.0)]
                if abs(w["max"][0] - w["min"][0]) >= abs(w["max"][1] - w["min"][1])
                else [float((w["min"][0] + w["max"][0]) / 2.0), float(w["min"][1])],
                "end_m": [float(w["max"][0]), float((w["min"][1] + w["max"][1]) / 2.0)]
                if abs(w["max"][0] - w["min"][0]) >= abs(w["max"][1] - w["min"][1])
                else [float((w["min"][0] + w["max"][0]) / 2.0), float(w["max"][1])],
                "thickness_m": max(
                    0.08,
                    round(
                        min(abs(w["max"][0] - w["min"][0]), abs(w["max"][1] - w["min"][1])),
                        3,
                    ),
                ),
            }
            for wi, w in enumerate(walls_by_floor.get(f_idx, []))
        ]
        f_doors = [
            {
                "id": di,
                "center_m": d.get("center_m") or d.get("position") or [0.0, 0.0],
                "width_m": float(d.get("width_m") or 0.9),
                "orientation": d.get("orientation") or "horizontal",
                "rooms": d.get("rooms") or [],
            }
            for di, d in enumerate(doors_by_floor.get(f_idx, []))
        ]
        fp_meta = storeys[f_idx].get("footprint_m") if f_idx < len(storeys) else None
        floor_plan = {
            "scale_pixels_per_meter": float(
                (storeys[f_idx].get("scale_pixels_per_meter") if f_idx < len(storeys) else None)
                or 100.0
            ),
            "scale_source": "per_storey",
            "scale_verified": True,
            "footprint_m": fp_meta or collision.get("footprint") or {"width": 12.0, "height": 12.0},
            "rooms": f_rooms,
            "wall_segments": f_walls,
            "doorways": f_doors,
            "windows": [],
            "warnings": [],
        }
        f_furn = {"items": items_by_floor.get(f_idx, [])}
        f_plan = plan_from_parsed(
            project_id=project_id,
            run_id=run_id,
            floor_plan=floor_plan,
            room_metadata={},
            num_floors=len(levels),
            storey_height_m=storey_h,
        )
        for r in f_plan["rooms"]:
            r["level"] = f_idx
        for w in f_plan["walls"]:
            w["level"] = f_idx
            w["id"] = f"L{f_idx}-{w['id']}"
        for o in f_plan["openings"]:
            o["level"] = f_idx
            o["id"] = f"L{f_idx}-{o['id']}"
            if o.get("wall_id"):
                o["wall_id"] = f"L{f_idx}-{o['wall_id']}"

        f_spec = scene_spec_from_plan(
            plan_json=f_plan,
            furnishing=f_furn,
            house_model=house_model,
            style=style,
            lighting_preset=lighting_preset,
            material_pack=material_pack,
            quality_tier=quality_tier,
        )
        for item in (
            f_spec["walls"],
            f_spec["slabs"],
            f_spec["openings"],
            f_spec["rooms"],
            f_spec["placements"],
        ):
            for entry in item:
                entry["level"] = f_idx
                if "id" in entry and not str(entry["id"]).startswith(f"L{f_idx}-"):
                    entry["id"] = f"L{f_idx}-{entry['id']}"

        if merged_plan is None:
            merged_plan = f_plan
            merged_plan["levels"] = levels
            merged_spec = f_spec
            merged_spec["levels"] = levels
        else:
            merged_plan["rooms"].extend(f_plan["rooms"])
            merged_plan["walls"].extend(f_plan["walls"])
            merged_plan["openings"].extend(f_plan["openings"])
            merged_spec["walls"].extend(f_spec["walls"])
            merged_spec["slabs"].extend(f_spec["slabs"])
            merged_spec["openings"].extend(f_spec["openings"])
            merged_spec["rooms"].extend(f_spec["rooms"])
            merged_spec["placements"].extend(f_spec["placements"])

    assert merged_plan is not None and merged_spec is not None
    return merged_plan, merged_spec


async def run_pipeline(
    *,
    project_id: str,
    run_id: str,
    document_paths: List[Path],
    work_dir: Path,
    known_width: Optional[float] = None,
    known_length: Optional[float] = None,
    style: str = "modern",
    num_floors: int = 1,
    progress_cb: Optional[ProgressCallback] = None,
    lighting_preset: str = "daylight",
    material_pack: str = "creston-pbr-v1",
    quality_tier: str = "standard",
    interior_overrides: Optional[Dict[str, Any]] = None,
) -> PipelineResult:
    from building_pipeline import run_building_reconstruction, storey_index_from_sheet
    from furniture_assets import STYLES

    style = style if style in STYLES else "modern"
    requested_floors = max(1, min(5, int(num_floors or 1)))
    if requested_floors <= 1 and len(document_paths) > 1:
        detected_storeys = {
            idx
            for idx in (storey_index_from_sheet(p.name, "") for p in document_paths)
            if idx is not None
        }
        if len(detected_storeys) > 1:
            requested_floors = max(detected_storeys) + 1
        elif all(
            p.suffix.lower() in (".pdf", ".png", ".jpg", ".jpeg", ".webp")
            for p in document_paths
        ):
            requested_floors = min(5, len(document_paths))

    if requested_floors > 1:
        res = await run_building_reconstruction(
            project_id=project_id,
            run_id=run_id,
            document_paths=list(document_paths),
            work_dir=work_dir,
            known_width=known_width,
            known_length=known_length,
            style=style,
            num_floors=requested_floors,
            progress_cb=progress_cb,
        )
        plan_json, scene_spec = _build_multilevel_contracts(
            project_id=project_id,
            run_id=run_id,
            out_dir=res.output_dir,
            validation_report=res.validation_report,
            style=style,
            lighting_preset=lighting_preset,
            material_pack=material_pack,
            quality_tier=quality_tier,
        )
        plan_path = res.output_dir / "plan.json"
        spec_path = res.output_dir / "scene_spec.json"
        plan_path.write_text(json.dumps(plan_json, indent=2), encoding="utf-8")
        spec_path.write_text(json.dumps(scene_spec, indent=2), encoding="utf-8")
        assets = dict(res.assets)
        assets["plan.json"] = plan_path
        assets["scene_spec.json"] = spec_path
        return PipelineResult(
            project_id=project_id,
            run_id=run_id,
            output_dir=res.output_dir,
            assets=assets,
            validation_report=res.validation_report,
            document_manifest=res.document_manifest,
            logs=res.logs,
            plan_json=plan_json,
            scene_spec=scene_spec,
        )

    parsed = await plan_parser.parse_plan(
        PlanParseInput(project_id, run_id, list(document_paths), work_dir, known_width, known_length),
        progress_cb,
    )
    logs = list(parsed.logs)

    def report(stage: str, label: str, pct: float, msg: str) -> None:
        logs.append(f"{label} ({pct:.0f}%): {msg}")
        if progress_cb:
            progress_cb(stage, label, pct, msg)

    report("GENERATING_GEOMETRY", "Building deterministic 3D GLB & furnishings", 70.0, f"Style: {style}")
    composed = await scene_composer.compose(
        project_id=project_id, run_id=run_id, parsed=parsed, style=style, num_floors=requested_floors,
        logs=logs, lighting_preset=lighting_preset, material_pack=material_pack, quality_tier=quality_tier,
        interior_overrides=interior_overrides,
    )
    report("VALIDATING_OUTPUTS", "Writing validation report & diagnostic overlays", 88.0, "Finalizing output bundle")
    bundle = exporter.export(project_id, run_id, parsed, composed)
    return PipelineResult(
        project_id=project_id,
        run_id=run_id,
        output_dir=bundle.output_dir,
        assets=bundle.assets,
        validation_report=bundle.validation_report,
        document_manifest=parsed.document_manifest,
        logs=logs,
        plan_json=composed.plan_json,
        scene_spec=composed.scene_spec,
    )
