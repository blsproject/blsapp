"""Rebrickable set inventory lookup for the member set-to-label workflow."""

from __future__ import annotations

import os
import re
import threading
import time
from collections import OrderedDict, deque
from typing import Any
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from accounts import optional_member

router = APIRouter(prefix="/api", tags=["set inventory"])
API_ROOT = "https://rebrickable.com/api/v3"
CACHE_TTL = 15 * 60
CACHE_LIMIT = 256
MAX_PAGES = 10
MAX_PART_ROWS = 10_000
MAX_QTY = 1_000_000
COLORS_TTL = 24 * 60 * 60
COLORS_MAX_PAGES = 5
_SET_RE = re.compile(r"^([0-9]{1,8})(?:-([0-9]{1,4}))?$")
_cache: OrderedDict[str, tuple[float, dict[str, Any]]] = OrderedDict()
_colors_cache: tuple[float, dict[str, Any]] | None = None
_cache_lock = threading.Lock()
_request_times: dict[str, deque[float]] = {}
_rate_lock = threading.Lock()


class SetInfo(BaseModel):
    setNum: str
    name: str = Field(max_length=200)
    year: int | None = None
    numParts: int = Field(ge=0)
    imageUrl: str | None = Field(default=None, max_length=1000)


class SetColorVariant(BaseModel):
    colorId: int | None = None
    colorName: str = Field(max_length=100)
    rgb: str | None = Field(default=None, pattern=r"^[0-9A-Fa-f]{6}$")
    quantity: int = Field(ge=0, le=MAX_QTY)
    # Set by file imports when the source color ID has no Rebrickable mapping. colorId stays None.
    unresolved: bool = False
    externalId: str | None = Field(default=None, max_length=40)


class SetPart(BaseModel):
    partId: str = Field(min_length=1, max_length=64)
    name: str = Field(max_length=200)
    quantity: int = Field(ge=1, le=MAX_QTY)
    colors: list[SetColorVariant] = Field(default_factory=list, max_length=100)


class SetInventory(BaseModel):
    set: SetInfo
    parts: list[SetPart]
    source: str = "Rebrickable"


class LegoColor(BaseModel):
    id: int = Field(ge=0)
    name: str = Field(max_length=100)
    hex: str = Field(pattern=r"^#[0-9a-f]{6}$")
    transparent: bool = False


class LegoColorList(BaseModel):
    colors: list[LegoColor]


def normalize_set_number(value: str) -> str:
    value = value.strip()
    match = _SET_RE.fullmatch(value)
    if not match:
        raise HTTPException(422, "Enter a set number such as 31120 or 31120-1.")
    return f"{match.group(1)}-{match.group(2) or '1'}"


def _api_key() -> str:
    return os.environ.get("REBRICKABLE_API_KEY", "").strip()


def _safe_str(value: Any, fallback: str, limit: int) -> str:
    return value[:limit] if isinstance(value, str) and value.strip() else fallback


def _raise_api_error(response: httpx.Response, *, set_lookup: bool = False) -> None:
    if response.status_code == 404 and set_lookup:
        raise HTTPException(404, "That set number was not found in Rebrickable.")
    if response.status_code == 429:
        raise HTTPException(503, "Rebrickable is busy. Wait a moment and try again.")
    if response.status_code in (401, 403):
        raise HTTPException(503, "The Rebrickable connection is not authorized.")
    if response.status_code >= 500:
        raise HTTPException(503, "Rebrickable is temporarily unavailable. Try again shortly.")
    raise HTTPException(502, "Rebrickable returned an unexpected response.")


def _safe_set_image_url(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 1000:
        return None
    parsed = urlparse(value)
    if parsed.scheme != "https" or parsed.hostname not in {"rebrickable.com", "www.rebrickable.com", "cdn.rebrickable.com"}:
        return None
    return value


async def _get_json(client: httpx.AsyncClient, url: str, headers: dict[str, str], *, params: dict[str, str] | None = None, set_lookup: bool = False) -> dict[str, Any]:
    try:
        response = await client.get(url, headers=headers, params=params)
    except httpx.TimeoutException as exc:
        raise HTTPException(504, "Rebrickable took too long to respond. Try again.") from exc
    except httpx.RequestError as exc:
        raise HTTPException(503, "Could not reach Rebrickable. Try again shortly.") from exc
    if not response.is_success:
        _raise_api_error(response, set_lookup=set_lookup)
    try:
        body = response.json()
    except ValueError as exc:
        raise HTTPException(502, "Rebrickable returned invalid data.") from exc
    if not isinstance(body, dict):
        raise HTTPException(502, "Rebrickable returned invalid data.")
    return body


def _same_api_host(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme == "https" and parsed.hostname == "rebrickable.com" and parsed.path.startswith("/api/v3/")


def _aggregate_parts(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    aggregated: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict) or row.get("is_spare"):
            continue
        part = row.get("part")
        color = row.get("color")
        if not isinstance(part, dict):
            continue
        part_id = part.get("part_num")
        if not isinstance(part_id, str) or not part_id or len(part_id) > 64:
            continue
        try:
            quantity = int(row.get("quantity", 0))
        except (TypeError, ValueError):
            continue
        if quantity <= 0 or quantity > MAX_QTY:
            continue
        name = _safe_str(part.get("name"), part_id, 200)
        entry = aggregated.setdefault(part_id, {"partId": part_id, "name": name, "quantity": 0, "colors": {}})
        entry["quantity"] = min(MAX_QTY, entry["quantity"] + quantity)
        if isinstance(color, dict):
            try:
                color_id = int(color.get("id"))
            except (TypeError, ValueError):
                color_id = None
            color_name = _safe_str(color.get("name"), "Unknown color", 100)
            rgb = color.get("rgb")
            if not isinstance(rgb, str) or not re.fullmatch(r"[0-9A-Fa-f]{6}", rgb):
                rgb = None
            color_key = (color_id, color_name)
            variant = entry["colors"].setdefault(color_key, {"colorId": color_id, "colorName": color_name, "rgb": rgb, "quantity": 0})
            variant["quantity"] = min(MAX_QTY, variant["quantity"] + quantity)
    return [
        {"partId": item["partId"], "name": item["name"], "quantity": item["quantity"], "colors": sorted(item["colors"].values(), key=lambda c: (c["colorName"].casefold(), c["colorId"] or -1))}
        for item in sorted(aggregated.values(), key=lambda p: (p["name"].casefold(), p["partId"]))
    ]


async def fetch_set_inventory(set_number: str) -> dict[str, Any]:
    normalized = normalize_set_number(set_number)
    now = time.monotonic()
    with _cache_lock:
        cached = _cache.get(normalized)
        if cached and now - cached[0] < CACHE_TTL:
            _cache.move_to_end(normalized)
            return cached[1]
        if cached:
            del _cache[normalized]

    key = _api_key()
    if not key:
        raise HTTPException(503, "Set lookup is not configured yet.")

    headers = {"Authorization": f"key {key}", "User-Agent": "BrickLabelStudio/1.0"}
    timeout = httpx.Timeout(18.0, connect=5.0)
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        base = f"{API_ROOT}/lego/sets/{normalized}/"
        details = await _get_json(client, base, headers, set_lookup=True)
        parts_url = f"{base}parts/"
        page = 1
        rows: list[dict[str, Any]] = []
        while parts_url:
            if page > MAX_PAGES or len(rows) >= MAX_PART_ROWS:
                raise HTTPException(502, "This set inventory is larger than the supported lookup limit.")
            if not _same_api_host(parts_url):
                raise HTTPException(502, "Rebrickable returned an unsafe pagination link.")
            params = {"page_size": "1000", "inc_spares": "0", "inc_part_details": "1", "inc_color_details": "1"} if page == 1 else None
            payload = await _get_json(client, parts_url, headers, params=params)
            results = payload.get("results")
            if not isinstance(results, list):
                raise HTTPException(502, "Rebrickable returned an invalid parts list.")
            rows.extend(results[: MAX_PART_ROWS - len(rows)])
            next_url = payload.get("next")
            if next_url is None:
                parts_url = ""
            elif isinstance(next_url, str):
                parts_url = next_url
            else:
                raise HTTPException(502, "Rebrickable returned an invalid pagination link.")
            page += 1

    data = SetInventory(
        set=SetInfo(
            setNum=_safe_str(details.get("set_num"), normalized, 16),
            name=_safe_str(details.get("name"), normalized, 200),
            year=details.get("year") if isinstance(details.get("year"), int) else None,
            numParts=max(0, min(MAX_PART_ROWS, int(details.get("num_parts", len(rows)) or 0))),
            imageUrl=_safe_set_image_url(details.get("set_img_url")),
        ),
        parts=_aggregate_parts(rows),
    ).model_dump()
    with _cache_lock:
        _cache[normalized] = (time.monotonic(), data)
        _cache.move_to_end(normalized)
        while len(_cache) > CACHE_LIMIT:
            _cache.popitem(last=False)
    return data


@router.get("/sets/{set_number}/parts", response_model=SetInventory)
async def get_set_parts(set_number: str, request: Request) -> dict[str, Any]:
    if not optional_member(request):
        raise HTTPException(401, "Sign in to load a set's complete parts list.")
    return await fetch_set_inventory(set_number)


def _sanitize_color(row: Any) -> dict[str, Any] | None:
    if not isinstance(row, dict):
        return None
    color_id = row.get("id")
    if not isinstance(color_id, int) or isinstance(color_id, bool) or color_id < 0:
        return None
    external = row.get("external_ids")
    lego = external.get("LEGO") if isinstance(external, dict) else None
    ext_ids = lego.get("ext_ids") if isinstance(lego, dict) else None
    if not isinstance(ext_ids, list) or not ext_ids:
        return None
    rgb = row.get("rgb")
    if not isinstance(rgb, str) or not re.fullmatch(r"[0-9A-Fa-f]{6}", rgb):
        return None
    return {
        "id": color_id,
        "name": _safe_str(row.get("name"), f"Color {color_id}", 100),
        "hex": f"#{rgb.lower()}",
        "transparent": row.get("is_trans") is True,
    }


async def fetch_lego_colors() -> dict[str, Any]:
    global _colors_cache
    with _cache_lock:
        if _colors_cache and time.monotonic() - _colors_cache[0] < COLORS_TTL:
            return _colors_cache[1]

    key = _api_key()
    if not key:
        raise HTTPException(503, "Color lookup is not configured yet.")

    headers = {"Authorization": f"key {key}", "User-Agent": "BrickLabelStudio/1.0"}
    timeout = httpx.Timeout(18.0, connect=5.0)
    colors: dict[int, dict[str, Any]] = {}
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
        url = f"{API_ROOT}/lego/colors/"
        params: dict[str, str] | None = {"page_size": "1000"}
        pages = 0
        while url:
            if pages >= COLORS_MAX_PAGES:
                raise HTTPException(502, "The Rebrickable color list is larger than the supported limit.")
            if not _same_api_host(url):
                raise HTTPException(502, "Rebrickable returned an unsafe pagination link.")
            payload = await _get_json(client, url, headers, params=params)
            results = payload.get("results")
            if not isinstance(results, list):
                raise HTTPException(502, "Rebrickable returned an invalid color list.")
            for row in results:
                color = _sanitize_color(row)
                if color is not None:
                    colors.setdefault(color["id"], color)
            next_url = payload.get("next")
            if next_url is None:
                url = ""
            elif isinstance(next_url, str):
                url = next_url
            else:
                raise HTTPException(502, "Rebrickable returned an invalid pagination link.")
            params = None
            pages += 1

    data = LegoColorList(
        colors=sorted(colors.values(), key=lambda c: (c["name"].casefold(), c["id"])),
    ).model_dump()
    with _cache_lock:
        _colors_cache = (time.monotonic(), data)
    return data


@router.get("/lego/colors", response_model=LegoColorList)
async def get_lego_colors(response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = f"public, max-age={COLORS_TTL}"
    return await fetch_lego_colors()
