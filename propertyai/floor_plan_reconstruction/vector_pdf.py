"""Vector PDF structural extraction for CAD-exported floor plans.

When an architectural PDF contains vector paths (drawings), rendering a
structural-only raster (walls, doors, windows) without text clutter, hatching,
colored site/dimension lines, or title blocks gives the CV wall/room extractor a
clean input while preserving the PDF's exact text layer for room labels.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Optional

import cv2
import numpy as np

_TITLE_BLOCK_KWS = (
    "CONSULTANT",
    "CLIENT",
    "DWG NO",
    "DRAWING",
    "SCALE",
    "NORTH",
    "DATE",
    "SITE",
    "PROJECT",
)


def extract_vector_structural_raster(
    pdf_path: Path,
    page_index: int,
    out_png: Path,
    dpi: int = 200,
) -> Optional[Dict[str, Any]]:
    """Render a clean structural raster from a vector PDF page, or return None.

    Returns None when the page has fewer than 30 vector drawing items (i.e. a
    scanned/raster PDF), letting the caller fall back to normal rasterization.
    """
    try:
        import pymupdf as fitz  # type: ignore
    except Exception:
        return None

    doc = fitz.open(str(pdf_path))
    try:
        if page_index < 0 or page_index >= len(doc):
            return None
        page = doc[page_index]
        drawings = page.get_drawings() or []
        if len(drawings) < 30:
            return None

        mbox = page.mediabox
        mw = float(mbox.width)
        mh = float(mbox.height)
        if mw <= 0 or mh <= 0:
            return None

        scale = dpi / 72.0
        img_w = max(64, int(round(mw * scale)))
        img_h = max(64, int(round(mh * scale)))
        longest = max(img_w, img_h)
        if longest > 3200:
            scale *= 3200.0 / longest
            img_w = max(64, int(round(mw * scale)))
            img_h = max(64, int(round(mh * scale)))

        canvas = np.full((img_h, img_w, 3), 255, dtype=np.uint8)
        kept = 0

        def pt(p) -> tuple[int, int]:
            return (
                int(round((float(p.x) - float(mbox.x0)) * scale)),
                int(round((float(p.y) - float(mbox.y0)) * scale)),
            )

        def _is_neutral_dark(rgb_seq) -> bool:
            if not rgb_seq:
                return False
            vals = [float(c) for c in rgb_seq[:3]]
            if len(vals) == 1:
                return vals[0] < 0.45
            return max(vals) < 0.45 and (max(vals) - min(vals)) < 0.18

        for d in drawings:
            fill = d.get("fill")
            color = d.get("color")
            stroke_w = float(d.get("width") or 0.0)
            dashes = d.get("dashes") or ""
            if dashes and "[" in str(dashes) and "[]" not in str(dashes):
                continue

            # Skip tiny vector glyphs (AutoCAD SHX text, dimension ticks, arrowheads).
            d_rect = d.get("rect")
            if d_rect is not None:
                rw = abs(float(d_rect.x1) - float(d_rect.x0))
                rh = abs(float(d_rect.y1) - float(d_rect.y0))
                if max(rw, rh) < 18.0:
                    continue

            is_dark_fill = _is_neutral_dark(fill)
            is_dark_stroke = stroke_w > 0 and _is_neutral_dark(color)
            if not is_dark_fill and not is_dark_stroke:
                continue

            items = d.get("items") or []
            if not items:
                continue

            if is_dark_fill:
                pts_list = []
                for item in items:
                    op = item[0]
                    if op == "l":
                        pts_list.extend([pt(item[1]), pt(item[2])])
                    elif op == "re":
                        r = item[1]
                        x0, y0 = pt(fitz.Point(r.x0, r.y0))
                        x1, y1 = pt(fitz.Point(r.x1, r.y1))
                        cv2.rectangle(canvas, (min(x0, x1), min(y0, y1)), (max(x0, x1), max(y0, y1)), (0, 0, 0), thickness=-1)
                        kept += 1
                    elif op == "qu":
                        q = item[1]
                        poly = np.array([pt(q.ul), pt(q.ur), pt(q.lr), pt(q.ll)], dtype=np.int32)
                        cv2.fillPoly(canvas, [poly], (0, 0, 0))
                        kept += 1
                if len(pts_list) >= 3:
                    poly = np.array(pts_list, dtype=np.int32)
                    cv2.fillPoly(canvas, [poly], (0, 0, 0))
                    kept += 1
            elif is_dark_stroke and stroke_w >= 0.35:
                px_w = max(1, int(round(stroke_w * scale)))
                for item in items:
                    op = item[0]
                    if op == "l":
                        p0, p1 = pt(item[1]), pt(item[2])
                        if max(abs(p1[0] - p0[0]), abs(p1[1] - p0[1])) < int(round(10.0 * scale)):
                            continue
                        cv2.line(canvas, p0, p1, (0, 0, 0), thickness=px_w)
                        kept += 1
                    elif op == "re":
                        r = item[1]
                        x0, y0 = pt(fitz.Point(r.x0, r.y0))
                        x1, y1 = pt(fitz.Point(r.x1, r.y1))
                        cv2.rectangle(canvas, (min(x0, x1), min(y0, y1)), (max(x0, x1), max(y0, y1)), (0, 0, 0), thickness=px_w)
                        kept += 1
                    elif op == "c":
                        p0, p1, p2, p3 = item[1], item[2], item[3], item[4]
                        prev = pt(p0)
                        for step in range(1, 9):
                            t = step / 8.0
                            mt = 1.0 - t
                            bx = (mt**3) * p0.x + 3 * (mt**2) * t * p1.x + 3 * mt * (t**2) * p2.x + (t**3) * p3.x
                            by = (mt**3) * p0.y + 3 * (mt**2) * t * p1.y + 3 * mt * (t**2) * p2.y + (t**3) * p3.y
                            cur = pt(fitz.Point(bx, by))
                            cv2.line(canvas, prev, cur, (0, 0, 0), thickness=max(1, px_w))
                            prev = cur
                        kept += 1

        if kept < 12:
            return None

        rot = int(getattr(page, "rotation", 0) or 0) % 360
        if rot == 90:
            canvas = cv2.rotate(canvas, cv2.ROTATE_90_CLOCKWISE)
        elif rot == 180:
            canvas = cv2.rotate(canvas, cv2.ROTATE_180)
        elif rot == 270:
            canvas = cv2.rotate(canvas, cv2.ROTATE_90_COUNTERCLOCKWISE)

        rh, rw = canvas.shape[:2]
        # Clear outer sheet border margin (2.5%) so page frames don't act as walls.
        mx, my = max(4, int(rw * 0.025)), max(4, int(rh * 0.025))
        canvas[:my, :] = 255
        canvas[rh - my:, :] = 255
        canvas[:, :mx] = 255
        canvas[:, rw - mx:] = 255

        # Clear CAD title block at bottom if title-block keywords appear in bottom 20%.
        prect = page.rect
        ph = float(prect.height) or 1.0
        tb_hits = 0
        tb_min_ny = 1.0
        for blk in page.get_text("blocks") or []:
            if len(blk) < 5:
                continue
            ny = float(blk[1]) / ph
            txt = str(blk[4]).upper()
            if ny >= 0.78 and any(kw in txt for kw in _TITLE_BLOCK_KWS):
                tb_hits += 1
                tb_min_ny = min(tb_min_ny, ny)
        if tb_hits >= 2:
            cut_y = max(int(rh * 0.75), int(rh * (tb_min_ny - 0.03)))
            canvas[cut_y:, :] = 255
        else:
            # Fallback: detect a wide horizontal CAD title-block divider in the bottom 25% of the sheet.
            bottom_start = int(rh * 0.75)
            row_ink = (canvas[bottom_start:, :] < 128).any(axis=2).sum(axis=1)
            wide_rows = np.where(row_ink > int(rw * 0.72))[0]
            if wide_rows.size > 0:
                divider_y = bottom_start + int(wide_rows[0])
                # Also clear the sheet title (e.g. "FIRST FLOOR") sitting just above the divider.
                canvas[max(bottom_start, divider_y - int(rh * 0.08)):, :] = 255

        out_png.parent.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(out_png), canvas)
        return {"vector_drawings": len(drawings), "structural_items": kept}
    except Exception:
        return None
    finally:
        doc.close()
