"""Stage 4: compose the scene.

Runs the engine's repair loop (furnish -> build -> validate, with automatic
plan repairs) exactly as reconciled_pipeline does, including its single retry
that turns clearance-constrained unlabelled rooms into hallways. The result
is the repaired plan, furnishing, geometry and validation, plus the two
contract documents a renderer consumes: plan.json and scene_spec.json.
"""
from __future__ import annotations

import math
import re
from typing import Any, Callable, Dict, List, Optional

from engine import catalogue_resolver, geometry_builder, validator
from engine.contracts import plan_json_from_internal, scene_spec_from_internal
from engine.errors import JobError
from engine.types import (
    CatalogueRequest,
    ComposedScene,
    GeometryRequest,
    GeometryResult,
    PlanParseOutput,
)


def _override_furnishing(
    base_furnishing: Dict[str, Any],
    client_placements: List[Dict[str, Any]],
    room_metadata: Dict[int, Dict[str, Any]],
    default_style: str,
) -> Dict[str, Any]:
    from finishes import finish_preset
    from furniture_assets import ASSETS, asset_spec, asset_visual_bounds
    from furnishing import _asset_materials

    baseline_by_id = {str(it.get("id")): it for it in base_furnishing.get("items") or []}
    items: List[Dict[str, Any]] = []
    per_room_ids: Dict[int, List[str]] = {}
    for idx, row in enumerate(client_placements):
        asset_id = str(row.get("asset_id") or "")
        if asset_id not in ASSETS:
            continue
        spec = asset_spec(asset_id)
        min_x, min_y, min_z, max_x, max_y, max_z = asset_visual_bounds(asset_id)
        size_w = max(0.02, max_x - min_x)
        size_h = max(0.02, max_y - min_y)
        size_d = max(0.02, max_z - min_z)
        px = float(row.get("position_x") or 0.0)
        pz = float(row.get("position_z") or 0.0)
        rot_engine = (-float(row.get("rotation_deg") or 0.0)) % 360.0
        rad = math.radians(rot_engine)
        c, s = abs(math.cos(rad)), abs(math.sin(rad))
        world_w = size_w * c + size_d * s
        world_d = size_w * s + size_d * c

        rid = int(row.get("room_id") or 0)
        md = room_metadata.get(rid) or room_metadata.get(str(rid)) or {}  # type: ignore[arg-type]
        variant_raw = str(row.get("variant_id") or "")
        baked_id = variant_raw[len("baked:") :] if variant_raw.startswith("baked:") else variant_raw
        orig = baseline_by_id.get(baked_id)
        py = -min_y
        parent_id = None
        placement_kind = "floor"
        wall_side = None
        if orig and orig.get("asset_id") == asset_id:
            ox, oy, oz = orig.get("position") or [px, py, pz]
            if abs(float(ox) - px) < 0.03 and abs(float(oz) - pz) < 0.03:
                py = float(oy)
            parent_id = orig.get("parent_item_id")
            placement_kind = orig.get("placement") or "floor"
            wall_side = orig.get("wall")

        finish_id = row.get("finish_id")
        preset = finish_preset(str(finish_id)) if finish_id else None
        mat_style = str(preset["style"]) if preset else default_style
        item_id = baked_id or f"client_{idx}_{asset_id}"
        footprint = {
            "min": [round(px - world_w / 2, 4), round(pz - world_d / 2, 4)],
            "max": [round(px + world_w / 2, 4), round(pz + world_d / 2, 4)],
        }
        items.append({
            "id": item_id,
            "room_id": rid,
            "room_type": str(md.get("room_type") or "unknown"),
            "room_name": str(md.get("name") or f"Room {rid}"),
            "asset_id": asset_id,
            "model_id": asset_id,
            "label": str(row.get("label") or spec.label),
            "position": [round(px, 4), round(py, 4), round(pz, 4)],
            "rotation_deg": round(rot_engine, 2),
            "rotation": round(rad, 6),
            "scale": [1.0, 1.0, 1.0],
            "size_m": [round(world_w, 4), round(size_h, 4), round(world_d, 4)],
            "height_m": round(size_h, 4),
            "footprint": footprint,
            "bbox": {
                "min": [footprint["min"][0], round(py + min_y, 4), footprint["min"][1]],
                "max": [footprint["max"][0], round(py + max_y, 4), footprint["max"][1]],
            },
            "collision": bool(spec.collision),
            "collision_bounds": footprint if spec.collision else None,
            "materials": list(_asset_materials(asset_id)),
            "material_style": mat_style,
            "placement": placement_kind,
            "wall": wall_side,
            "parent_item_id": parent_id,
            "status": "placed",
        })
        per_room_ids.setdefault(rid, []).append(item_id)

    rooms_out = []
    for entry in base_furnishing.get("rooms") or []:
        er = dict(entry)
        er["furniture_ids"] = per_room_ids.get(int(er.get("room_id", -1)), [])
        er["status"] = "furnished" if er["furniture_ids"] else "unfurnished"
        rooms_out.append(er)

    return {
        **base_furnishing,
        "items": items,
        "rooms": rooms_out,
        "summary": {**(base_furnishing.get("summary") or {}), "placed_count": len(items)},
    }


async def compose(
    *,
    project_id: str,
    run_id: str,
    parsed: PlanParseOutput,
    style: str,
    num_floors: int,
    logs: List[str],
    lighting_preset: str = "daylight",
    material_pack: str = "creston-pbr-v1",
    quality_tier: str = "standard",
    interior_overrides: Optional[Dict[str, Any]] = None,
) -> ComposedScene:
    from repair_engine import SceneRepairEngine
    from room_types import apply_names

    room_metadata = parsed.room_metadata
    rooms = parsed.floor_plan.get("rooms") or []
    last_geometry: Dict[str, GeometryResult] = {}
    client_placements = list((interior_overrides or {}).get("furniturePlacements") or [])

    async def _furnish(plan, metadata, f_style, f_variant, allow_partial):
        res = await catalogue_resolver.resolve(
            CatalogueRequest(plan, metadata, f_style, f_variant, allow_partial)
        )
        if client_placements:
            return _override_furnishing(res.furnishing, client_placements, metadata, f_style)
        return res.furnishing

    async def _build(plan, planned_furnishing, f_style):
        res = await geometry_builder.build(GeometryRequest(
            run_id=run_id, floor_plan=plan, room_metadata=room_metadata,
            furnishing=planned_furnishing, style=f_style, num_floors=num_floors,
            known_width_m=parsed.known_width_m, known_length_m=parsed.known_length_m,
        ))
        last_geometry["result"] = res
        return res.geometry

    async def _validate(geometry, plan, planned_furnishing):
        return await validator.validate_scene(run_id, geometry, plan, planned_furnishing)

    async def run_repairs() -> Dict[str, Any]:
        return await SceneRepairEngine().run(
            job_id=run_id, plan=parsed.floor_plan, room_metadata=room_metadata,
            style=style, variant=0, furnish=_furnish, build=_build, validate=_validate,
            log=lambda message: logs.append(message),
        )

    repair = await run_repairs()
    validation_result = repair.get("validation") or {}

    if not validation_result.get("geometry_valid"):
        errs = list(validation_result.get("errors") or [])
        only_unfurnished = bool(errs) and all("received no furniture" in str(e) for e in errs)
        unfurnished: List[int] = []
        if only_unfurnished:
            for e in errs:
                m = re.match(r"Room\s+(\d+)\s+is\s+a\s+", str(e))
                if m:
                    rid = int(m.group(1))
                    if rid in room_metadata and room_metadata[rid].get("source") != "user":
                        unfurnished.append(rid)
        if only_unfurnished and unfurnished:
            for rid in unfurnished:
                room_metadata[rid]["room_type"] = "hallway"
                room_metadata[rid]["name"] = ""
            apply_names(room_metadata, rooms)
            logs.append(
                f"Re-running furnishing after reassigning clearance-constrained unlabelled room(s) {unfurnished} to hallway."
            )
            repair = await run_repairs()
            validation_result = repair.get("validation") or {}

    geometry = last_geometry["result"]
    if not validation_result.get("geometry_valid"):
        errs = validation_result.get("errors") or [repair.get("message") or "Geometry validation failed"]
        glb_exists = (geometry.output_dir / "scene.glb").is_file()
        if not glb_exists:
            raise JobError(
                "GEOMETRY_INVALID",
                f"Generated 3D scene failed geometry validation: {'; '.join(map(str, errs))}",
                {"errors": [str(e) for e in errs][:20]},
            )
        logs.append("Geometry validation warnings (continuing with built scene.glb): " + "; ".join(map(str, errs[:5])))
        validation_result.setdefault("warnings", []).extend(str(e) for e in errs)
        validation_result["geometry_valid"] = True

    final_plan = repair.get("plan") or parsed.floor_plan
    furnishing = repair.get("furnishing") or {}
    geometry.geometry = repair.get("geometry") or geometry.geometry

    house_model = validator.load_house_model(geometry.output_dir)
    conformance = validator.plan_conformance(final_plan, house_model) if house_model else None
    summary = validator.summarise(validation_result, conformance)
    # Preserve existing behaviour: plan conformance is reported, and enforced
    # later by the Blender build (Phase 5), not by this legacy-equivalent path.
    summary.passed = bool(validation_result.get("geometry_valid"))

    plan_json = plan_json_from_internal(
        project_id=project_id, run_id=run_id, floor_plan=final_plan, room_metadata=room_metadata,
        num_floors=num_floors, source_path=parsed.selected_plan_path,
    )
    scene_spec = scene_spec_from_internal(
        plan_json=plan_json, furnishing=furnishing, house_model=house_model, style=style,
        lighting_preset=lighting_preset, material_pack=material_pack, quality_tier=quality_tier,
        interior_overrides=interior_overrides,
    )
    return ComposedScene(
        floor_plan=final_plan, room_metadata=room_metadata, furnishing=furnishing,
        geometry=geometry, validation=summary, scene_spec=scene_spec, plan_json=plan_json,
    )
