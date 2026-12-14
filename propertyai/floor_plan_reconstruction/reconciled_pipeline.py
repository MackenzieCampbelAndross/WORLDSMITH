"""Creston Labs Reconciled Architectural Reconstruction Pipeline.

Unifies the active classical CV + deterministic geometry core
(``ImprovedFloorPlanParser``, ``house_model``, ``furnishing``, ``GeometryBuilder``,
``SceneRepairEngine``, ``SceneValidator``) with multi-PDF sheet classification,
PyMuPDF/OCR dimension & room-label extraction, and optional ``multi_model``
assistive segmentation signals—never fabricating unverified dimensions.
"""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import cv2
import numpy as np

from furnishing import furnish_floor_plan
from furniture_assets import STYLES
from geometry_builder import GeometryBuilder
from improved_floor_plan_parser import ImprovedFloorPlanParser, UNRESOLVED_SCALE_METHODS

OUTPUT_DIR = Path(__file__).resolve().parent / "output"
from multi_model.fusion.document_classifier import DocumentCategory, DocumentClassifier
from multi_model.services.ocr_extraction import parse_dimension, parse_dimension_pair
from repair_engine import SceneRepairEngine
from room_types import apply_names, infer_room_types, normalize_confirmed_types
from scene_validator import SceneValidator

PDF_RASTER_PPI = 300.0

ROOM_LABEL_KEYWORDS: Tuple[Tuple[str, str], ...] = (
    ("master bedroom", "bedroom"),
    ("bedroom", "bedroom"),
    ("bed room", "bedroom"),
    ("living room", "living_room"),
    ("family room", "living_room"),
    ("living", "living_room"),
    ("lounge", "living_room"),
    ("dining room", "dining_room"),
    ("dining area", "dining_room"),
    ("dinning area", "dining_room"),
    ("dining", "dining_room"),
    ("dinning", "dining_room"),
    ("kitchen", "kitchen"),
    ("washroom", "bathroom"),
    ("wash room", "bathroom"),
    ("bathroom", "bathroom"),
    ("powder", "bathroom"),
    ("bath", "bathroom"),
    ("toilet", "bathroom"),
    ("wc", "bathroom"),
    ("study", "unknown"),
    ("office", "unknown"),
    ("foyer", "entrance"),
    ("entry", "entrance"),
    ("entrance", "entrance"),
    ("hallway", "hallway"),
    ("corridor", "hallway"),
    ("pantry", "unknown"),
    ("utility", "unknown"),
    ("laundry", "unknown"),
    ("closet", "unknown"),
    ("wardrobe", "unknown"),
    ("balcony", "balcony"),
    ("terrace", "balcony"),
    ("garage", "unknown"),
)

_OCR_INSTANCE: Any = None


def _match_room_label(text: str) -> Optional[Tuple[str, str]]:
    """Return (clean_display_name, room_type) if text names a room."""
    clean = " ".join(str(text or "").split()).strip(" :.-")
    if not clean or len(clean) > 42:
        return None
    low = clean.lower()
    for kw, rtype in ROOM_LABEL_KEYWORDS:
        if re.search(rf"\b{re.escape(kw)}\b", low):
            # Format display name nicely (e.g. "MASTER BEDROOM" -> "Master Bedroom", "DINNING AREA" -> "Dining Area")
            pretty = clean.title().replace("Dinning", "Dining").replace("Wc", "WC")
            return pretty, rtype
    return None


class ScaleConfirmationError(RuntimeError):
    """Raised when scale could not be verified from Ops input or drawing text.

    ``proposal`` carries whatever the drawing suggested (a single overall
    dimension pair, or nothing) so operations can confirm it explicitly instead
    of the engine adopting it. Geometry is never built on an unconfirmed scale.
    """

    def __init__(self, message: str, proposal: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.proposal: Dict[str, Any] = dict(proposal or {})


@dataclass
class PageTextHint:
    file_name: str
    page_number: int
    sheet_category: str
    text_snippet: str
    dimension_pairs_m: List[Tuple[float, float]] = field(default_factory=list)
    dimensions_m: List[float] = field(default_factory=list)
    room_labels: List[Dict[str, Any]] = field(default_factory=list)
    raster_path: Optional[Path] = None


@dataclass
class ReconciledResult:
    project_id: str
    run_id: str
    output_dir: Path
    assets: Dict[str, Path]
    validation_report: Dict[str, Any]
    document_manifest: Dict[str, Any]
    logs: List[str]


def _classify_page_text(filename: str, full_text: str) -> str:
    combined = f"{filename} {full_text}".lower()
    if any(k in combined for k in ("elevation", "front view", "rear view", "side view")):
        return DocumentCategory.ELEVATION.value
    if any(k in combined for k in ("section", "cross-section", "longitudinal section")):
        return DocumentCategory.SECTION.value
    if any(k in combined for k in ("site plan", "plot plan", "key plan")):
        return DocumentCategory.SITE_PLAN.value
    if any(
        k in combined
        for k in ("floor plan", "ground floor", "first floor", "level 1", "plan", "bedroom", "living", "kitchen")
    ):
        return DocumentCategory.FLOOR_PLAN.value
    cat = DocumentClassifier.classify_file(filename).category.value
    return cat


def _extract_dimension_hints(text: str) -> Tuple[List[Tuple[float, float]], List[float]]:
    pairs: List[Tuple[float, float]] = []
    singles: List[float] = []
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        # The parsers return values with their units: (a, unit, b, unit) for a
        # pair and (value, unit) for a single length. Only metres are kept.
        pair = parse_dimension_pair(line)
        if pair:
            pairs.append((float(pair[0]), float(pair[2])))
            continue
        for token in re.findall(r"\d+(?:\.\d+)?\s*(?:mm|cm|m|ft|'|in|\")", line, re.IGNORECASE):
            parsed = parse_dimension(token)
            val = float(parsed[0]) if parsed is not None else None
            if val is not None and 0.4 <= val <= 100.0:
                singles.append(val)
    return pairs, singles


def _rasterize_pdf_page(pdf_path: Path, page_index: int, target_png: Path) -> Path:
    target_png.parent.mkdir(parents=True, exist_ok=True)
    try:
        import pypdfium2 as pdfium  # type: ignore

        doc = pdfium.PdfDocument(str(pdf_path))
        try:
            page = doc[page_index]
            bitmap = page.render(scale=PDF_RASTER_PPI / 72.0)
            pil_image = bitmap.to_pil().convert("RGB")
            pil_image.save(target_png, format="PNG")
            return target_png
        finally:
            doc.close()
    except ImportError:
        pass

    import pymupdf as fitz  # type: ignore

    doc = fitz.open(str(pdf_path))
    try:
        page = doc[page_index]
        pix = page.get_pixmap(dpi=int(PDF_RASTER_PPI), alpha=False)
        pix.save(str(target_png))
        return target_png
    finally:
        doc.close()


def ingest_document_bundle(
    document_paths: List[Path],
    work_dir: Path,
    logs: List[str],
) -> Tuple[Path, Dict[str, Any], List[PageTextHint]]:
    """Inspect all PDF pages and image inputs, classify sheets, and pick floor plan."""
    sheets_dir = work_dir / "sheets"
    sheets_dir.mkdir(parents=True, exist_ok=True)
    hints: List[PageTextHint] = []
    doc_records: List[Dict[str, Any]] = []

    for doc_path in document_paths:
        ext = doc_path.suffix.lower()
        if ext == ".pdf":
            page_count = 1
            fitz_doc = None
            try:
                import pymupdf as fitz  # type: ignore

                fitz_doc = fitz.open(str(doc_path))
                page_count = max(1, len(fitz_doc))
            except Exception:
                try:
                    import pypdfium2 as pdfium  # type: ignore

                    pdoc = pdfium.PdfDocument(str(doc_path))
                    page_count = max(1, len(pdoc))
                    pdoc.close()
                except Exception:
                    page_count = 1

            logs.append(f"Inspecting PDF '{doc_path.name}' ({page_count} page(s)).")
            pages_info: List[Dict[str, Any]] = []
            for idx in range(page_count):
                full_text = ""
                room_labels: List[Dict[str, Any]] = []
                if fitz_doc is not None and idx < len(fitz_doc):
                    page = fitz_doc[idx]
                    full_text = page.get_text("text") or ""
                    rect = page.rect
                    pw = float(rect.width) or 1.0
                    ph = float(rect.height) or 1.0
                    blocks = page.get_text("blocks") or []
                    for blk in blocks:
                        if len(blk) < 5:
                            continue
                        bx0, by0, bx1, by1, btext = float(blk[0]), float(blk[1]), float(blk[2]), float(blk[3]), str(blk[4])
                        lines = [ln.strip() for ln in btext.splitlines() if ln.strip()]
                        for li, ln in enumerate(lines):
                            matched_lbl = _match_room_label(ln)
                            if matched_lbl:
                                pretty, rtype = matched_lbl
                                frac_y = (li + 0.5) / max(1, len(lines))
                                room_labels.append(
                                    {
                                        "text": ln,
                                        "name": pretty,
                                        "room_type": rtype,
                                        "nx": ((bx0 + bx1) * 0.5) / pw,
                                        "ny": (by0 + (by1 - by0) * frac_y) / ph,
                                    }
                                )

                sheet_cat = _classify_page_text(doc_path.name, full_text)
                pairs, singles = _extract_dimension_hints(full_text)
                raster_png = sheets_dir / f"{doc_path.stem}_p{idx + 1}.png"
                try:
                    from vector_pdf import extract_vector_structural_raster

                    vec_meta = extract_vector_structural_raster(doc_path, idx, raster_png)
                    if vec_meta:
                        logs.append(
                            f"Extracted clean vector structural layer for {doc_path.name} p{idx + 1} "
                            f"({vec_meta['structural_items']}/{vec_meta['vector_drawings']} items)."
                        )
                    else:
                        _rasterize_pdf_page(doc_path, idx, raster_png)
                except Exception as exc:
                    try:
                        _rasterize_pdf_page(doc_path, idx, raster_png)
                    except Exception as exc2:
                        logs.append(f"Warning: could not rasterize {doc_path.name} p{idx + 1}: {exc} / {exc2}")
                        raster_png = None  # type: ignore[assignment]

                hint = PageTextHint(
                    file_name=doc_path.name,
                    page_number=idx + 1,
                    sheet_category=sheet_cat,
                    text_snippet=full_text[:400],
                    dimension_pairs_m=pairs,
                    dimensions_m=singles,
                    room_labels=room_labels,
                    raster_path=raster_png,
                )
                hints.append(hint)
                pages_info.append(
                    {
                        "page": idx + 1,
                        "category": sheet_cat,
                        "dimension_pairs_m": pairs[:10],
                        "dimensions_count": len(singles),
                        "room_label_hits": len(room_labels),
                        "rasterized": raster_png is not None,
                    }
                )
            if fitz_doc is not None:
                fitz_doc.close()
            doc_records.append({"file": doc_path.name, "type": "pdf", "pages": pages_info})
        elif ext in {".png", ".jpg", ".jpeg", ".webp"}:
            cat = DocumentClassifier.classify_file(doc_path).category.value
            hints.append(
                PageTextHint(
                    file_name=doc_path.name,
                    page_number=1,
                    sheet_category=cat,
                    text_snippet="",
                    raster_path=doc_path,
                )
            )
            doc_records.append(
                {
                    "file": doc_path.name,
                    "type": ext.lstrip("."),
                    "pages": [{"page": 1, "category": cat, "rasterized": True}],
                }
            )
        else:
            doc_records.append({"file": doc_path.name, "type": ext.lstrip("."), "pages": []})

    # Prefer verified rasterized FLOOR_PLAN page, fallback to first rasterized page
    plan_hints = [h for h in hints if h.raster_path is not None and h.raster_path.is_file()]
    if not plan_hints:
        raise ValueError("No readable PDF page or image floor plan was found in uploaded documents.")

    floor_plan_candidates = [h for h in plan_hints if h.sheet_category == DocumentCategory.FLOOR_PLAN.value]
    selected = (
        max(
            floor_plan_candidates,
            key=lambda h: (len(h.room_labels) + len(h.dimension_pairs_m), -h.page_number),
        )
        if floor_plan_candidates
        else plan_hints[0]
    )
    assert selected.raster_path is not None

    manifest = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "input_count": len(document_paths),
        "documents": doc_records,
        "selected_floor_plan": {
            "file": selected.file_name,
            "page": selected.page_number,
            "category": selected.sheet_category,
            "raster_path": str(selected.raster_path),
            "room_label_hits": len(selected.room_labels),
            "dimension_pairs_m": selected.dimension_pairs_m[:10],
        },
    }
    return selected.raster_path, manifest, hints


def _render_debug_overlay(image_path: Path, floor_plan_result: Dict[str, Any], target_png: Path) -> Optional[Path]:
    img = cv2.imread(str(image_path))
    if img is None:
        return None
    overlay = img.copy()
    scale = float(floor_plan_result.get("scale_pixels_per_meter") or 100.0)
    origin = floor_plan_result.get("origin_px") or [0.0, 0.0]
    ox, oy = float(origin[0]), float(origin[1])

    for room in floor_plan_result.get("rooms") or []:
        bbox = room.get("bbox_px") or room.get("bounds_px")
        if bbox and len(bbox) == 4:
            x1, y1, x2, y2 = [int(round(v)) for v in bbox]
            cv2.rectangle(overlay, (x1, y1), (x2, y2), (31, 94, 68), 2)
            label = str(room.get("label") or f"Room {room.get('id', '')}")
            cv2.putText(overlay, label, (x1 + 6, y1 + 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (31, 94, 68), 2)

    for wall in floor_plan_result.get("wall_segments") or []:
        s = wall.get("start")
        e = wall.get("end")
        if s and e:
            p1 = (int(round(ox + float(s[0]) * scale)), int(round(oy + float(s[1]) * scale)))
            p2 = (int(round(ox + float(e[0]) * scale)), int(round(oy + float(e[1]) * scale)))
            cv2.line(overlay, p1, p2, (20, 20, 220), 2)

    target_png.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(target_png), overlay)
    return target_png


def _run_paddle_ocr_labels(image_path: Path, logs: List[str]) -> List[Dict[str, Any]]:
    """Run PaddleOCR on a raster floor plan to extract room labels and normalized centers."""
    global _OCR_INSTANCE
    img = cv2.imread(str(image_path))
    if img is None:
        return []
    h, w = img.shape[:2]
    max_side = max(h, w)
    if max_side > 1280:
        scale = 1280.0 / max_side
        ocr_w, ocr_h = max(1, int(round(w * scale))), max(1, int(round(h * scale)))
        ocr_img = cv2.resize(img, (ocr_w, ocr_h), interpolation=cv2.INTER_AREA)
    else:
        ocr_w, ocr_h = w, h
        ocr_img = img
    try:
        os.environ.setdefault("FLAGS_use_mkldnn", "0")
        from paddleocr import PaddleOCR  # type: ignore

        if _OCR_INSTANCE is None:
            _OCR_INSTANCE = PaddleOCR(
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=False,
                lang="en",
                enable_mkldnn=False,
            )
        results = _OCR_INSTANCE.predict(ocr_img)
    except Exception as exc:
        logs.append(f"PaddleOCR room-label pass skipped: {exc}")
        return []

    found: List[Dict[str, Any]] = []
    for res in results or []:
        texts = res.get("rec_texts") if isinstance(res, dict) else getattr(res, "rec_texts", None)
        polys = res.get("rec_polys") if isinstance(res, dict) else getattr(res, "rec_polys", None)
        if not texts or polys is None:
            continue
        for txt, poly in zip(texts, polys):
            matched_lbl = _match_room_label(str(txt))
            if not matched_lbl:
                continue
            pretty, rtype = matched_lbl
            pts = np.asarray(poly, dtype=float)
            if pts.ndim != 2 or len(pts) == 0:
                continue
            cx = float(pts[:, 0].mean()) / max(1, ocr_w)
            cy = float(pts[:, 1].mean()) / max(1, ocr_h)
            found.append({"text": str(txt), "name": pretty, "room_type": rtype, "nx": cx, "ny": cy})
    return found


def _apply_text_room_hints(
    room_metadata: Dict[int, Dict[str, Any]],
    rooms: List[Dict[str, Any]],
    image_path: Path,
    selected_hints: Optional[PageTextHint],
    logs: List[str],
    scale_pixels_per_meter: Optional[float] = None,
) -> None:
    """Enrich heuristic room_types and names with PDF text or PaddleOCR room labels."""
    labels_norm: List[Dict[str, Any]] = list(selected_hints.room_labels) if selected_hints else []

    if not labels_norm and os.environ.get("PROPERTYAI_ENABLE_OCR_HINTS", "1") != "0":
        labels_norm = _run_paddle_ocr_labels(image_path, logs)

    if not labels_norm:
        return

    img = cv2.imread(str(image_path))
    if img is None:
        return
    h, w = img.shape[:2]

    # Priority for open-plan spaces containing multiple labels (e.g. Family Room + Dining + Kitchen)
    _TYPE_PRIORITY = {
        "bedroom": 1,
        "bathroom": 2,
        "kitchen": 3,
        "living_room": 4,
        "dining_room": 5,
        "entrance": 6,
        "hallway": 7,
        "balcony": 8,
        "unknown": 9,
    }

    matched = 0
    for room in rooms:
        rid = int(room.get("id"))
        if rid not in room_metadata:
            continue

        hits_in_room: List[Dict[str, Any]] = []
        bounds = room.get("bounds") or room.get("bounds_px")
        bbox = room.get("bbox_px")
        if bounds and len(bounds) == 4:
            bx, by, bw, bh = [float(v) for v in bounds]
            x1, y1, x2, y2 = bx, by, bx + bw, by + bh
        elif bbox and len(bbox) == 4:
            x1, y1, x2, y2 = [float(v) for v in bbox]
        else:
            x1 = y1 = x2 = y2 = 0.0

        poly_px = room.get("polygon_px") or []
        poly_m = room.get("polygon") or []
        for hint in labels_norm:
            px = float(hint["nx"]) * w
            py = float(hint["ny"]) * h
            inside = False
            if len(poly_px) >= 3:
                try:
                    from shapely.geometry import Point as ShPoint, Polygon as ShPoly
                    if ShPoly(poly_px).contains(ShPoint(px, py)):
                        inside = True
                except Exception:
                    pass
            if not inside and x2 > x1 and y2 > y1 and x1 <= px <= x2 and y1 <= py <= y2:
                inside = True
            elif not inside and scale_pixels_per_meter and len(poly_m) >= 3:
                try:
                    from shapely.geometry import Point as ShPoint, Polygon as ShPoly
                    if ShPoly(poly_m).contains(ShPoint(px / scale_pixels_per_meter, py / scale_pixels_per_meter)):
                        inside = True
                except Exception:
                    pass
            if inside:
                hits_in_room.append(hint)

        if not hits_in_room:
            continue

        # Prefer living_room over kitchen/dining when all three share one open-plan room
        if any(ht["room_type"] == "living_room" for ht in hits_in_room):
            chosen = next(ht for ht in hits_in_room if ht["room_type"] == "living_room")
        else:
            chosen = min(hits_in_room, key=lambda ht: _TYPE_PRIORITY.get(ht["room_type"], 99))

        room_metadata[rid]["room_type"] = chosen["room_type"]
        room_metadata[rid]["name"] = chosen.get("name") or chosen.get("text") or room_metadata[rid].get("name", "")
        room_metadata[rid]["source"] = "document_text"
        matched += 1
    if matched:
        logs.append(f"Matched {matched} room type label(s) from architectural sheet text/OCR.")


async def run_reconciled_reconstruction(
    *,
    project_id: str,
    run_id: str,
    document_paths: List[Path],
    work_dir: Path,
    known_width: Optional[float] = None,
    known_length: Optional[float] = None,
    style: str = "modern",
    num_floors: int = 1,
    progress_cb: Optional[Callable[[str, str, float, str], None]] = None,
) -> ReconciledResult:
    """Execute full multi-doc ingestion, parse, scale check, geometry build, and validation."""
    logs: List[str] = []

    def report(stage: str, label: str, pct: float, msg: str) -> None:
        logs.append(f"{label} ({pct:.0f}%): {msg}")
        if progress_cb:
            progress_cb(stage, label, pct, msg)

    work_dir.mkdir(parents=True, exist_ok=True)
    style = style if style in STYLES else "modern"
    num_floors = max(1, min(5, int(num_floors or 1)))

    report("INGESTING_DOCUMENTS", "Ingesting PDFs & architectural package", 15.0, f"{len(document_paths)} source file(s)")
    selected_plan_path, manifest, hints = await asyncio.to_thread(
        ingest_document_bundle, document_paths, work_dir, logs
    )
    selected_hint = next(
        (h for h in hints if h.raster_path == selected_plan_path),
        None,
    )

    parser = ImprovedFloorPlanParser()
    report("PARSING_FLOOR_PLAN", "Validating floor plan readability", 28.0, selected_plan_path.name)
    validation = await parser.validate_inputs(str(selected_plan_path))
    if validation.get("errors"):
        raise ValueError("; ".join(validation["errors"]))

    # Optional UNet hint pass (fixed resolution alignment) if explicitly enabled
    if os.environ.get("PROPERTYAI_ENABLE_UNET_HINTS", "0") == "1":
        try:
            from multi_model.services.drawing_segmentation import ArchitecturalDrawingSegmentationService

            seg_svc = ArchitecturalDrawingSegmentationService()
            seg_svc.initialize()
            seg_svc.load("cpu")
            img_arr = cv2.imread(str(selected_plan_path))
            if img_arr is not None:
                seg_res = seg_svc.execute(img_arr, source_doc=str(selected_plan_path))
                manifest["unet_segmentation_summary"] = {
                    "walls": len(seg_res.wall_polygons),
                    "doors": len(seg_res.door_polygons),
                    "windows": len(seg_res.window_polygons),
                }
                logs.append(
                    f"UNet hint pass: {len(seg_res.wall_polygons)} wall(s), "
                    f"{len(seg_res.door_polygons)} door(s), {len(seg_res.window_polygons)} window(s)."
                )
            seg_svc.unload()
        except Exception as exc:
            logs.append(f"Optional UNet hint pass skipped: {exc}")

    # Scale resolution: only an explicit client/ops span authorises geometry.
    # A dimension pair printed on the drawing is a proposal for operations to
    # confirm, never an automatic envelope.
    eff_width = known_width
    eff_length = known_length
    if (not eff_width or not eff_length) and selected_hint and len(selected_hint.dimension_pairs_m) == 1:
        pw_m, pl_m = selected_hint.dimension_pairs_m[0]
        if 3.0 <= pw_m <= 120.0 and 3.0 <= pl_m <= 120.0:
            raise ScaleConfirmationError(
                "The drawing states an overall dimension of "
                f"{pw_m:.2f} m x {pl_m:.2f} m. This is a proposal, not a verified "
                "measurement: confirm it in /ops to authorise geometry.",
                proposal={
                    "storey": 0,
                    "file": selected_hint.file_name,
                    "widthMeters": round(pw_m, 2),
                    "lengthMeters": round(pl_m, 2),
                    "source": "drawing_annotation",
                },
            )

    report("DETECTING_ROOMS_OPENINGS", "Extracting walls, rooms, doors & windows", 42.0, "Running CV & sheet envelope analysis")
    floor_plan_result = await parser.parse_floor_plan(
        run_id,
        str(selected_plan_path),
        eff_width,
        eff_length,
    )
    if floor_plan_result.get("status") != "completed":
        raise RuntimeError(floor_plan_result.get("error") or "Floor plan parsing failed.")

    scale_resolved = floor_plan_result.get("scale_resolved")
    if scale_resolved is None:
        scale_resolved = floor_plan_result.get("scale_source") not in UNRESOLVED_SCALE_METHODS
    if not scale_resolved:
        raise ScaleConfirmationError(
            "Scale could not be verified automatically from this drawing. "
            "Open the project in /ops, enter outer Plan Width & Length (m), and re-approve.",
            proposal={
                "storey": 0,
                "file": selected_hint.file_name if selected_hint else None,
                "reason": str(floor_plan_result.get("scale_source") or "unresolved"),
            },
        )

    rooms = floor_plan_result.get("rooms") or []
    report("INFERRING_ROOM_TYPES", "Assigning room semantics", 55.0, f"Detected {len(rooms)} room(s)")
    inferred_review = infer_room_types(
        rooms,
        doorways=floor_plan_result.get("doorways") or (),
        windows=floor_plan_result.get("windows") or (),
        footprint_m=floor_plan_result.get("footprint_m"),
    )
    raw_assignments = [
        {
            "room_id": item["room_id"],
            "room_type": item.get("suggested_type") or item.get("room_type") or "unknown",
            "name": item.get("name") or "",
        }
        for item in (inferred_review.get("rooms") or [])
    ]
    room_metadata = normalize_confirmed_types(
        {"rooms": raw_assignments},
        rooms,
        fallback=inferred_review.get("rooms"),
    )
    _apply_text_room_hints(room_metadata, rooms, selected_plan_path, selected_hint, logs)
    apply_names(room_metadata, rooms)
    for md in room_metadata.values():
        md.setdefault("source", "reconciled_auto")

    geometry_builder = GeometryBuilder()
    validator = SceneValidator()
    out_dir = OUTPUT_DIR / run_id
    out_dir.mkdir(parents=True, exist_ok=True)

    def _furnish_sync(plan, metadata, f_style, f_variant, allow_partial):
        return furnish_floor_plan(
            plan.get("rooms") or [],
            metadata,
            plan.get("doorways") or [],
            plan.get("windows") or [],
            f_style,
            f_variant,
            allow_partial=allow_partial,
        )

    async def _furnish(plan, metadata, f_style, f_variant, allow_partial):
        return await asyncio.to_thread(_furnish_sync, plan, metadata, f_style, f_variant, allow_partial)

    async def _build_scene(plan, planned_furnishing, f_style):
        return await geometry_builder.build_geometry(
            run_id,
            plan,
            {},
            num_floors,
            eff_width,
            eff_length,
            None,
            photo_manifest=None,
            room_metadata=room_metadata,
            use_photo_floor_textures=False,
            furnishing=planned_furnishing,
            style=f_style,
        )

    async def _validate_scene(geometry, plan, planned_furnishing):
        return await validator.validate_scene(
            run_id,
            geometry,
            photo_manifest=None,
            floor_plan_result=plan,
            furnishing=planned_furnishing,
        )

    report("GENERATING_GEOMETRY", "Building deterministic 3D GLB & furnishings", 70.0, f"Style: {style}")
    repair_result = await SceneRepairEngine().run(
        job_id=run_id,
        plan=floor_plan_result,
        room_metadata=room_metadata,
        style=style,
        variant=0,
        furnish=_furnish,
        build=_build_scene,
        validate=_validate_scene,
        log=lambda message: logs.append(message),
    )

    final_plan = repair_result.get("plan") or floor_plan_result
    validation_result = repair_result.get("validation") or {}
    geometry_result = repair_result.get("geometry") or {}

    if not validation_result.get("geometry_valid"):
        err_list = list(validation_result.get("errors") or [])
        unfurnished_rids: List[int] = []
        only_unfurnished = bool(err_list) and all("received no furniture" in str(e) for e in err_list)
        if only_unfurnished:
            for e in err_list:
                m = re.match(r"Room\s+(\d+)\s+is\s+a\s+", str(e))
                if m:
                    rid = int(m.group(1))
                    if rid in room_metadata and room_metadata[rid].get("source") != "user":
                        unfurnished_rids.append(rid)
        if only_unfurnished and unfurnished_rids:
            for rid in unfurnished_rids:
                room_metadata[rid]["room_type"] = "hallway"
                room_metadata[rid]["name"] = ""
            apply_names(room_metadata, rooms)
            logs.append(
                f"Re-running furnishing after reassigning clearance-constrained unlabelled room(s) {unfurnished_rids} to hallway."
            )
            repair_result = await SceneRepairEngine().run(
                job_id=run_id,
                plan=floor_plan_result,
                room_metadata=room_metadata,
                style=style,
                variant=0,
                furnish=_furnish,
                build=_build_scene,
                validate=_validate_scene,
                log=lambda message: logs.append(message),
            )
            final_plan = repair_result.get("plan") or floor_plan_result
            validation_result = repair_result.get("validation") or {}
            geometry_result = repair_result.get("geometry") or {}

    if not validation_result.get("geometry_valid"):
        err_list = validation_result.get("errors") or [repair_result.get("message") or "Geometry validation failed"]
        raise RuntimeError(f"Generated 3D scene failed geometry validation: {'; '.join(map(str, err_list))}")

    report("VALIDATING_OUTPUTS", "Writing validation report & diagnostic overlays", 88.0, "Finalizing output bundle")

    validation_report = {
        "project_id": project_id,
        "run_id": run_id,
        "validated_at": datetime.now(timezone.utc).isoformat(),
        "geometry_valid": bool(validation_result.get("geometry_valid")),
        "navigation_available": bool(validation_result.get("navigation_available")),
        "scale_resolved": True,
        "scale_source": final_plan.get("scale_source"),
        "scale_pixels_per_meter": final_plan.get("scale_pixels_per_meter"),
        "metrics": {
            "rooms": len(final_plan.get("rooms") or []),
            "walls": len(final_plan.get("wall_segments") or []),
            "doorways": len(final_plan.get("doorways") or []),
            "windows": len(final_plan.get("windows") or []),
            "vertices": geometry_result.get("vertices_count"),
            "faces": geometry_result.get("faces_count"),
            "furniture_items": geometry_result.get("furniture_items"),
        },
        "checks": validation_result.get("checks") or {},
        "warnings": validation_result.get("warnings") or [],
        "errors": validation_result.get("errors") or [],
    }
    val_path = out_dir / "validation_report.json"
    val_path.write_text(json.dumps(validation_report, indent=2), encoding="utf-8")

    manifest_path = out_dir / "document_manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

    debug_path = _render_debug_overlay(selected_plan_path, final_plan, out_dir / "floor_plan_debug.png")

    assets: Dict[str, Path] = {}
    for fname in (
        "scene.glb",
        "collision.json",
        "room_graph.json",
        "house_model.json",
        "furniture.json",
        "metadata.json",
        "validation_report.json",
        "document_manifest.json",
        "floor_plan_debug.png",
    ):
        candidate = out_dir / fname
        if candidate.is_file():
            assets[fname] = candidate

    if "scene.glb" not in assets or "collision.json" not in assets:
        raise RuntimeError("Required outputs (scene.glb and collision.json) were not created.")

    # Copy normalized input copy into work_dir backup cleanly
    try:
        shutil.copy2(selected_plan_path, out_dir / f"source_plan{selected_plan_path.suffix}")
    except OSError:
        pass

    return ReconciledResult(
        project_id=project_id,
        run_id=run_id,
        output_dir=out_dir,
        assets=assets,
        validation_report=validation_report,
        document_manifest=manifest,
        logs=logs,
    )
