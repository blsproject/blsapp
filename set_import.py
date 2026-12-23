"""Set and list import from BrickLink XML, BrickStore BSX, and LEGO Pick-a-Brick CSV files.

The upload is parsed in memory and resolved against Rebrickable CDN files that
``prepare_data.sh`` bundles. Nothing is stored. Quantities are summed per part
for display only; labels print one per distinct part number.
"""

from __future__ import annotations

import asyncio
import csv
import functools
import gzip
import io
import os
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from pydantic import BaseModel, Field

from accounts import optional_member
from rebrickable_sets import MAX_QTY, SetColorVariant, SetInfo, SetPart

router = APIRouter(prefix="/api", tags=["set import"])

DATA_DIR = Path(os.environ.get("REBRICKABLE_DIR", Path(__file__).resolve().parent / "data"))
REBRICKABLE_PARTS = DATA_DIR / "rebrickable-parts.csv.gz"
REBRICKABLE_ELEMENTS = DATA_DIR / "rebrickable-elements.csv.gz"
REBRICKABLE_PART_MAPPINGS = DATA_DIR / "rebrickable-part-mappings.csv.gz"
REBRICKABLE_COLORS = DATA_DIR / "rebrickable-colors.csv.gz"

MAX_IMPORT_BYTES = 2 * 1024 * 1024
REPORTED_UNMATCHED = 50
SOURCE_LABEL = "File import"
UNSUPPORTED = (
    "Unrecognized file. Expected a BrickLink XML, BrickStore BSX, "
    "LEGO Pick-a-Brick CSV, or Rebrickable inventory CSV."
)
_TRUE_FLAGS = {"Y", "YES", "TRUE", "1"}
_BL_ID = re.compile(r"[A-Za-z0-9._-]{1,40}")
_ELEMENT_ID = re.compile(r"[0-9]{1,12}")
_QTY = re.compile(r"[0-9]{1,7}")
_RGB = re.compile(r"[0-9A-Fa-f]{6}")
_MAX_VARIANTS = 100


class ImportFormatError(Exception):
    """The file is not a supported format or is malformed."""


class ImportDataError(Exception):
    """Resolution data bundled by prepare_data.sh is missing."""


class ImportReport(BaseModel):
    format: str
    rowCount: int = Field(ge=0)
    spareRowsSkipped: int = Field(ge=0)
    nonPartRowsSkipped: int = Field(ge=0)
    invalidRows: int = Field(ge=0)
    unmatchedCount: int = Field(ge=0)
    unmatchedIds: list[str] = Field(default_factory=list, max_length=REPORTED_UNMATCHED)
    unresolvedColorRows: int = Field(default=0, ge=0)


class ImportResponse(BaseModel):
    source: str = SOURCE_LABEL
    set: SetInfo
    parts: list[SetPart]
    report: ImportReport


@dataclass(frozen=True)
class _Line:
    item_id: str  # BrickLink item ID, or LEGO element ID for Pick-a-Brick
    color: str | None  # BrickLink color ID as written in the file; None when absent or 0 (N/A)
    quantity: int


@dataclass
class _Parsed:
    format_name: str
    id_kind: str  # "bricklink" or "element"
    lines: list[_Line] = field(default_factory=list)
    row_count: int = 0
    spare_skipped: int = 0
    non_part_skipped: int = 0
    invalid: int = 0


# Color key for a variant: ("rb", Rebrickable color ID) when resolved, ("ext", BrickLink color ID) when not.
_ColorKey = tuple[str, int | str]


def _quantity(text: str) -> int | None:
    if not _QTY.fullmatch(text):
        return None
    value = int(text)
    return value if 1 <= value <= MAX_QTY else None


def _bl_color(text: str) -> str | None:
    if text in ("", "0") or not _BL_ID.fullmatch(text):
        return None
    return text


def _parse_xml(text: str) -> _Parsed:
    if re.search(r"<!\s*(DOCTYPE|ENTITY)", text, re.IGNORECASE):
        raise ImportFormatError("XML files with DOCTYPE or ENTITY declarations are not accepted.")
    try:
        root = ET.fromstring(text.encode("utf-8"))
    except ET.ParseError as exc:
        raise ImportFormatError("That XML file could not be read.") from exc
    root_name = root.tag.upper()
    if root_name == "INVENTORY":
        parsed = _Parsed("BrickLink XML", "bricklink")
    elif root_name == "BRICKSTOREXML":
        parsed = _Parsed("BrickStore BSX", "bricklink")
    else:
        raise ImportFormatError(UNSUPPORTED)

    for item in root.iter():
        if item.tag.upper() != "ITEM":
            continue
        parsed.row_count += 1
        fields = {child.tag.upper(): (child.text or "").strip() for child in item}
        if (fields.get("ITEMTYPE") or fields.get("ITEMTYPEID") or "").upper() != "P":
            parsed.non_part_skipped += 1
            continue
        if any(fields.get(flag, "").upper() in _TRUE_FLAGS for flag in ("ALTERNATE", "COUNTERPART", "EXTRA")):
            parsed.spare_skipped += 1
            continue
        item_id = fields.get("ITEMID", "")
        quantity = _quantity(fields.get("MINQTY") or fields.get("QTY") or "1")
        if not _BL_ID.fullmatch(item_id) or quantity is None:
            parsed.invalid += 1
            continue
        color = _bl_color(fields.get("COLOR") or fields.get("COLORID") or "")
        parsed.lines.append(_Line(item_id, color, quantity))
    return parsed


def _parse_pick_a_brick(text: str) -> _Parsed:
    reader = csv.DictReader(io.StringIO(text))
    headers = {(name or "").strip().lower(): name for name in (reader.fieldnames or [])}
    if "elementid" not in headers or "quantity" not in headers:
        if "part" in headers and "color" in headers:
            raise ImportFormatError("Rebrickable inventory CSVs are read in the browser. Use the import dialog again.")
        raise ImportFormatError(UNSUPPORTED)
    parsed = _Parsed("LEGO Pick-a-Brick CSV", "element")
    for row in reader:
        parsed.row_count += 1
        element_id = (row.get(headers["elementid"]) or "").strip()
        quantity = _quantity((row.get(headers["quantity"]) or "").strip())
        if not _ELEMENT_ID.fullmatch(element_id) or quantity is None:
            parsed.invalid += 1
            continue
        parsed.lines.append(_Line(element_id, None, quantity))
    return parsed


def _parse(text: str) -> _Parsed:
    stripped = text.lstrip()
    if stripped.startswith("<"):
        return _parse_xml(stripped)
    return _parse_pick_a_brick(text)


def _require(path: Path) -> Path:
    if not path.is_file():
        raise ImportDataError("Set import data is not available yet. Try again after the next data refresh.")
    return path


@functools.lru_cache(maxsize=1)
def _bricklink_map() -> dict[str, tuple[tuple[str, bool], ...]]:
    entries: dict[str, list[tuple[str, bool]]] = {}
    with gzip.open(_require(REBRICKABLE_PART_MAPPINGS), "rt", encoding="utf-8", newline="") as handle:
        for row in csv.DictReader(handle):
            if row.get("ext_system") != "BL":
                continue
            flagged = (row.get("is_import_id") or "").strip().lower() == "true"
            entries.setdefault(row["ext_id"].strip(), []).append((row["part_num"].strip(), flagged))
    return {key: tuple(value) for key, value in entries.items()}


@functools.lru_cache(maxsize=1)
def _element_map() -> dict[str, tuple[str, _ColorKey | None]]:
    with gzip.open(_require(REBRICKABLE_ELEMENTS), "rt", encoding="utf-8", newline="") as handle:
        result: dict[str, tuple[str, _ColorKey | None]] = {}
        for row in csv.DictReader(handle):
            color_text = (row.get("color_id") or "").strip()
            color: _ColorKey | None = ("rb", int(color_text)) if color_text.isdigit() else None
            result[row["element_id"].strip()] = (row["part_num"].strip(), color)
        return result


@functools.lru_cache(maxsize=1)
def _color_map() -> dict[int, tuple[str, str | None]]:
    """Rebrickable color ID -> (name, rgb). Optional: without the file, colors are named by ID."""
    if not REBRICKABLE_COLORS.is_file():
        return {}
    with gzip.open(REBRICKABLE_COLORS, "rt", encoding="utf-8", newline="") as handle:
        result: dict[int, tuple[str, str | None]] = {}
        for row in csv.DictReader(handle):
            text = (row.get("id") or "").strip()
            if not text.isdigit():
                continue
            rgb = (row.get("rgb") or "").strip()
            result[int(text)] = ((row.get("name") or "").strip()[:100] or f"Color {text}", rgb if _RGB.fullmatch(rgb) else None)
        return result


@functools.lru_cache(maxsize=1)
def _part_names() -> dict[str, str]:
    with gzip.open(_require(REBRICKABLE_PARTS), "rt", encoding="utf-8", newline="") as handle:
        return {row["part_num"].strip(): (row.get("name") or "").strip() for row in csv.DictReader(handle)}


def warm_import_maps() -> None:
    """Load the three lookup maps ahead of the first import. Missing data is left for the request to report."""
    for loader in (_bricklink_map, _element_map, _part_names, _color_map):
        try:
            loader()
        except ImportDataError:
            return


def _resolve_bricklink(item_id: str) -> str | None:
    entries = _bricklink_map().get(item_id, ())
    # Prefer the mapping Rebrickable flags as the import ID. Otherwise accept only an unambiguous single mapping.
    pool = {part for part, flagged in entries if flagged} or {part for part, _ in entries}
    return pool.pop() if len(pool) == 1 else None


def build_import(text: str, filename: str) -> dict[str, Any]:
    parsed = _parse(text)
    if parsed.row_count == 0:
        raise ImportFormatError("No inventory rows were found in that file.")

    elements = _element_map() if parsed.id_kind == "element" else {}
    totals: dict[str, int] = {}
    variants: dict[str, dict[_ColorKey, int]] = {}
    unmatched: dict[str, None] = {}
    unresolved_color_rows = 0
    for line in parsed.lines:
        if parsed.id_kind == "element":
            hit = elements.get(line.item_id)
            if hit is None:
                unmatched[line.item_id] = None
                continue
            part_num, key = hit
        else:
            found = _resolve_bricklink(line.item_id)
            if found is None:
                unmatched[line.item_id] = None
                continue
            part_num = found
            key = ("ext", line.color) if line.color is not None else None
        totals[part_num] = min(MAX_QTY, totals.get(part_num, 0) + line.quantity)
        if key is not None:
            if key[0] == "ext":
                unresolved_color_rows += 1
            bucket = variants.setdefault(part_num, {})
            bucket[key] = min(MAX_QTY, bucket.get(key, 0) + line.quantity)

    names = _part_names()
    colors = _color_map()
    ordered = sorted(totals.items(), key=lambda kv: ((names.get(kv[0]) or kv[0]).casefold(), kv[0]))
    parts = [
        SetPart(
            partId=part_num,
            name=(names.get(part_num) or part_num)[:200],
            quantity=quantity,
            colors=_variants(variants.get(part_num, {}), colors),
        )
        for part_num, quantity in ordered
    ]
    unmatched_ids = list(unmatched)
    return ImportResponse(
        source=SOURCE_LABEL,
        set=SetInfo(
            setNum=SOURCE_LABEL,
            name=(filename or SOURCE_LABEL)[:200],
            year=None,
            numParts=sum(totals.values()),
            imageUrl=None,
        ),
        parts=parts,
        report=ImportReport(
            format=parsed.format_name,
            rowCount=parsed.row_count,
            spareRowsSkipped=parsed.spare_skipped,
            nonPartRowsSkipped=parsed.non_part_skipped,
            invalidRows=parsed.invalid,
            unmatchedCount=len(unmatched_ids),
            unmatchedIds=unmatched_ids[:REPORTED_UNMATCHED],
            unresolvedColorRows=unresolved_color_rows,
        ),
    ).model_dump()


def _variants(bucket: dict[_ColorKey, int], colors: dict[int, tuple[str, str | None]]) -> list[SetColorVariant]:
    result: list[SetColorVariant] = []
    for (kind, value), quantity in bucket.items():
        if kind == "rb":
            name, rgb = colors.get(int(value), (f"Color {value}", None))
            result.append(SetColorVariant(colorId=int(value), colorName=name, rgb=rgb, quantity=quantity))
        else:
            # No reliable BrickLink -> Rebrickable color mapping is bundled. Keep the source ID, never a palette ID.
            result.append(
                SetColorVariant(
                    colorId=None,
                    colorName=f"Unmapped BrickLink color {value}"[:100],
                    quantity=quantity,
                    unresolved=True,
                    externalId=str(value),
                )
            )
    result.sort(key=lambda c: (c.unresolved, c.colorName.casefold(), c.colorId or -1, c.externalId or ""))
    return result[:_MAX_VARIANTS]


@router.post("/sets/import", response_model=ImportResponse)
async def import_set_file(request: Request, file: Annotated[UploadFile, File()]) -> dict[str, Any]:
    if not optional_member(request):
        raise HTTPException(401, "Sign in to import a set or list.")
    data = await file.read(MAX_IMPORT_BYTES + 1)
    if len(data) > MAX_IMPORT_BYTES:
        raise HTTPException(413, "That file is larger than 2 MB.")
    if not data.strip():
        raise HTTPException(422, "That file is empty.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "That file isn’t UTF-8 text.") from exc
    try:
        return await asyncio.to_thread(build_import, text, file.filename or SOURCE_LABEL)
    except ImportFormatError as exc:
        raise HTTPException(422, str(exc)) from exc
    except ImportDataError as exc:
        raise HTTPException(503, str(exc)) from exc
