"""Private member-submitted parts and admin moderation workflow.

Pending images live in the private object bucket and are only served through
this module's authenticated endpoint. Catalog changes are delegated to the
existing admin overlay tables after explicit moderation decisions.
"""
from __future__ import annotations

import contextlib
import json
import logging
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, text

import admin
from accounts import get_engine, require_member

router = APIRouter(prefix="/api")
log = logging.getLogger(__name__)
DEFAULT_CAPS = {"pendingPerMember": 5, "dailyPerMember": 10, "imageBytes": 5 * 1024 * 1024}
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 20_000_000
RETENTION_DAYS = 30

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS part_submissions (
        id TEXT PRIMARY KEY,
        submitter_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('pending','approved','merged','rejected')),
        submitted_name TEXT NOT NULL,
        submitted_size TEXT NOT NULL,
        submitted_numbers JSONB NOT NULL,
        edited_name TEXT,
        edited_size TEXT,
        edited_numbers JSONB,
        category TEXT,
        image_key TEXT,
        image_format TEXT NOT NULL,
        image_width INTEGER NOT NULL,
        image_height INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        decided_at TIMESTAMPTZ,
        decided_by TEXT,
        target_part_id TEXT,
        rejection_reason TEXT,
        purge_after TIMESTAMPTZ
    )""",
    "CREATE INDEX IF NOT EXISTS part_submissions_submitter_idx ON part_submissions (submitter_id, created_at DESC)",
    "CREATE INDEX IF NOT EXISTS part_submissions_state_idx ON part_submissions (state, created_at)",
    """CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT NOT NULL DEFAULT ''
    )""",
)

_engine_provider: Callable[[], Engine] = get_engine
_schema_lock = threading.Lock()
_schema_ready_for: set[int] = set()
_store: Any = None
_caps_provider: Callable[[], dict[str, int]] | None = None


def configure(*, engine: Callable[[], Engine] | Engine | None = None, storage: Any = None,
              caps_provider: Callable[[], dict[str, int]] | None = None) -> None:
    """Optional dependency hooks for app startup and isolated acceptance tests.

    Storage must implement private ``put(key, bytes, content_type)``, ``read(key)``
    and ``delete(key)`` methods. Engine may be an Engine or zero-argument provider.
    """
    global _engine_provider, _store, _caps_provider
    if engine is not None:
        _engine_provider = engine if callable(engine) else lambda: engine
    if storage is not None:
        _store = storage
    _caps_provider = caps_provider


def _db() -> Engine:
    engine = _engine_provider()
    marker = id(engine)
    if marker not in _schema_ready_for:
        with _schema_lock:
            if marker not in _schema_ready_for:
                with engine.begin() as conn:
                    for statement in SCHEMA:
                        conn.execute(text(statement))
                _schema_ready_for.add(marker)
    return engine


def init_submissions() -> bool:
    """Create submission/settings tables during configured app startup."""
    _db()
    return True


def _storage() -> Any:
    global _store
    if _store is None:
        _store = admin._storage
    return _store


def _setting_caps() -> dict[str, int]:
    if _caps_provider:
        return validate_caps(_caps_provider())
    with _db().connect() as conn:
        row = conn.execute(text("SELECT value FROM app_settings WHERE key = 'part_submission_limits'")).fetchone()
    value = row.value if row and isinstance(row.value, dict) else {}
    return validate_caps({**DEFAULT_CAPS, **value})


def validate_caps(caps: dict[str, Any]) -> dict[str, int]:
    out = {}
    bounds = {"pendingPerMember": (1, 100), "dailyPerMember": (1, 500), "imageBytes": (1024, MAX_IMAGE_BYTES)}
    for key, (low, high) in bounds.items():
        value = caps.get(key, DEFAULT_CAPS[key])
        if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
            raise HTTPException(status_code=422, detail=f"Invalid {key} limit")
        out[key] = value
    return out


def _private_key(submission_id: str, ext: str) -> str:
    return f"part-submissions/{submission_id}/original.{ext}"


def _lock_member(conn: Any, user_id: str) -> None:
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"part-submissions:{user_id}"})


def _clean(value: str, limit: int, label: str) -> str:
    cleaned = " ".join("".join(ch for ch in value if ch.isprintable()).split())
    if not cleaned:
        raise HTTPException(status_code=422, detail=f"{label} is required")
    if len(cleaned) > limit:
        raise HTTPException(status_code=422, detail=f"{label} is too long")
    return cleaned


def _numbers(primary: str, alternates: list[str] | None = None) -> list[str]:
    values = [_clean(primary, 64, "Part number")]
    values.extend(_clean(n, 64, "Alternate part number") for n in (alternates or []))
    deduped = list(dict.fromkeys(values))
    if any(not admin.ID_PATTERN.fullmatch(value) for value in deduped):
        raise HTTPException(status_code=422, detail="Part numbers must use letters, numbers, dot, underscore or hyphen")
    if len(deduped) > 20:
        raise HTTPException(status_code=422, detail="At most 20 part numbers are allowed")
    return deduped


def _validate_image(data: bytes, source_format: str) -> Any:
    import io

    from PIL import Image
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image must be non-empty and 5 MB or smaller")
    try:
        with Image.open(io.BytesIO(data)) as image:
            fmt = (image.format or "").upper()
            width, height = image.size
            if fmt not in {"PNG", "JPEG", "WEBP"}:
                raise HTTPException(status_code=415, detail="Upload a PNG, JPEG or WebP image")
            if width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise HTTPException(status_code=413, detail="Image must be 20 megapixels or smaller")
            return fmt, width, height
    except HTTPException:
        raise
    except Exception as exc:
        from PIL import UnidentifiedImageError
        if isinstance(exc, (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError)):
            status = 413 if isinstance(exc, Image.DecompressionBombError) else 422
            raise HTTPException(status_code=status, detail="Could not read image") from exc
        raise


def _row_dict(row: Any, *, admin_view: bool = False) -> dict[str, Any]:
    item = {
        "id": row.id, "state": row.state, "name": row.edited_name or row.submitted_name,
        "size": row.edited_size or row.submitted_size,
        "partNumbers": row.edited_numbers or row.submitted_numbers,
        "createdAt": row.created_at.isoformat() if row.created_at else None,
        "decidedAt": row.decided_at.isoformat() if row.decided_at else None,
        "targetPartId": row.target_part_id,
    }
    if admin_view:
        item.update({"submitterId": row.submitter_id, "submittedName": row.submitted_name,
                     "submittedSize": row.submitted_size, "submittedPartNumbers": row.submitted_numbers,
                     "category": row.category, "rejectionReason": row.rejection_reason,
                     "imageUrl": f"/api/submissions/{row.id}/image" if row.image_key else None})
    return item


class EditSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=120)
    size: str = Field(min_length=1, max_length=80)
    partNumbers: list[str] = Field(min_length=1, max_length=20)
    category: str = Field(min_length=1, max_length=120)


class RejectSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reason: str = Field(default="", max_length=500)


class MergeSubmission(BaseModel):
    model_config = ConfigDict(extra="forbid")
    targetPartId: str = Field(min_length=1, max_length=64)
    replaceArtwork: bool = False


class LimitsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    pendingPerMember: int
    dailyPerMember: int
    imageBytes: int


member_router = APIRouter(prefix="/submissions", tags=["part submissions"])
admin_router = APIRouter(prefix="/admin/submissions", tags=["admin submissions"])


@member_router.post("")
async def submit_part(request: Request, name: str = Form(...), size: str = Form(...), part_number: str = Form(...),
                      alternate_numbers: str = Form(""), image: UploadFile = File(...)) -> dict[str, Any]:  # noqa: B008
    admin._origin_guard(request)
    member = require_member(request)
    name = _clean(name, 120, "Name")
    size = _clean(size, 80, "Size")
    numbers = _numbers(part_number, [n.strip() for n in alternate_numbers.split(",") if n.strip()])
    caps = _setting_caps()
    cap = caps["imageBytes"]
    data = await image.read(cap + 1)
    if len(data) > cap:
        raise HTTPException(status_code=413, detail=f"Image must be {cap // (1024 * 1024)} MB or smaller")
    fmt, width, height = _validate_image(data, image.content_type or "")
    submission_id = str(uuid.uuid4())
    key = _private_key(submission_id, {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}[fmt])
    store = _storage()
    caps = _setting_caps()
    try:
        with _db().begin() as conn:
            _lock_member(conn, member["id"])
            counts = conn.execute(text("""SELECT COUNT(*) FILTER (WHERE state='pending') AS pending,
                COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '1 day') AS daily
                FROM part_submissions WHERE submitter_id=:u"""), {"u": member["id"]}).one()
            if int(counts.pending) >= caps["pendingPerMember"]:
                raise HTTPException(status_code=429, detail="Pending submission limit reached")
            if int(counts.daily) >= caps["dailyPerMember"]:
                raise HTTPException(status_code=429, detail="Daily submission limit reached")
            conn.execute(text("""INSERT INTO part_submissions
                (id,submitter_id,state,submitted_name,submitted_size,submitted_numbers,image_key,image_format,image_width,image_height)
                VALUES (:id,:u,'pending',:n,:s,CAST(:nums AS JSONB),:key,:fmt,:w,:h)"""),
                {"id": submission_id, "u": member["id"], "n": name, "s": size,
                 "nums": json.dumps(numbers), "key": key, "fmt": fmt.lower(), "w": width, "h": height})
            store.put(key, data, {"PNG": "image/png", "JPEG": "image/jpeg", "WEBP": "image/webp"}[fmt])
            admin._audit(conn, member["id"], "submission.create", submission_id,
                         {"partNumbers": numbers, "imageFormat": fmt.lower(), "imageBytes": len(data)})
    except BaseException:
        with contextlib.suppress(Exception):
            store.delete(key)
        raise
    return {"id": submission_id, "state": "pending"}


@member_router.get("")
def list_mine(request: Request, response: Response) -> dict[str, Any]:
    response.headers["Cache-Control"] = "private, no-store"
    member = require_member(request)
    with _db().connect() as conn:
        rows = conn.execute(text("SELECT * FROM part_submissions WHERE submitter_id=:u ORDER BY created_at DESC"),
                            {"u": member["id"]}).fetchall()
    return {"items": [_row_dict(r) for r in rows]}


def _load_submission(conn: Any, submission_id: str, *, lock: bool = False) -> Any:
    query = "SELECT * FROM part_submissions WHERE id=:id" + (" FOR UPDATE" if lock else "")
    row = conn.execute(text(query), {"id": submission_id}).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Submission not found")
    return row


@member_router.get("/{submission_id}/image")
def submission_image(submission_id: str, request: Request) -> Response:
    member = require_member(request)
    with _db().connect() as conn:
        row = _load_submission(conn, submission_id)
    if row.submitter_id != member["id"] and not admin._is_admin(member["id"]):
        raise HTTPException(status_code=404, detail="Submission not found")
    try:
        body = _storage().read(row.image_key)
    except Exception as exc:
        raise HTTPException(status_code=502, detail="Image storage is unavailable") from exc
    if body is None:
        raise HTTPException(status_code=404, detail="Image not found")
    media = {"png": "image/png", "jpeg": "image/jpeg", "jpg": "image/jpeg", "webp": "image/webp"}.get(row.image_format, "application/octet-stream")
    return Response(body, media_type=media, headers={"Cache-Control": "private, no-store", "Vary": "Cookie", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline"})


def _admin_actor(request: Request, write: bool = False) -> dict[str, Any]:
    return admin.require_admin_write(request) if write else admin.require_admin(request)


@admin_router.get("")
def list_submissions(request: Request, response: Response, state: str = "pending") -> dict[str, Any]:
    _admin_actor(request)
    response.headers["Cache-Control"] = "no-store"
    if state not in {"pending", "rejected", "approved", "merged", "all"}:
        raise HTTPException(status_code=422, detail="Invalid state")
    with _db().connect() as conn:
        rows = conn.execute(text("SELECT * FROM part_submissions WHERE (:state='all' OR state=:state) ORDER BY created_at DESC LIMIT 500"), {"state": state}).fetchall()
        items = []
        for row in rows:
            item = _row_dict(row, admin_view=True)
            numbers = row.edited_numbers or row.submitted_numbers
            item["collisionMatches"] = _collision_matches(numbers, conn, exclude_id=row.id)
            items.append(item)
    return {"items": items}


@admin_router.get("/limits")
def get_limits(request: Request) -> dict[str, int]:
    _admin_actor(request)
    return _setting_caps()


@admin_router.put("/limits")
def set_limits(body: LimitsIn, request: Request) -> dict[str, int]:
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    caps = validate_caps(body.model_dump())
    with _db().begin() as conn:
        conn.execute(text("""INSERT INTO app_settings(key,value,updated_at,updated_by)
            VALUES ('part_submission_limits',CAST(:v AS JSONB),NOW(),:a)
            ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW(),updated_by=EXCLUDED.updated_by"""),
            {"v": json.dumps(caps), "a": actor["id"]})
        admin._audit(conn, actor["id"], "submission.limits", "part-submissions", caps)
    return caps


@admin_router.put("/{submission_id}/edit")
def edit_submission(submission_id: str, body: EditSubmission, request: Request) -> dict[str, Any]:
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    name, size, category = _clean(body.name, 120, "Name"), _clean(body.size, 80, "Size"), _clean(body.category, 120, "Category")
    numbers = _numbers(body.partNumbers[0], body.partNumbers[1:])
    with _db().begin() as conn:
        row = _load_submission(conn, submission_id, lock=True)
        if row.state != "pending":
            raise HTTPException(status_code=409, detail="Only pending submissions can be edited")
        conn.execute(text("UPDATE part_submissions SET edited_name=:n,edited_size=:s,edited_numbers=CAST(:nums AS JSONB),category=:c WHERE id=:id"),
                     {"n": name, "s": size, "nums": json.dumps(numbers), "c": category, "id": submission_id})
        admin._audit(conn, actor["id"], "submission.edit", submission_id, {"name": name, "size": size, "partNumbers": numbers, "category": category})
    return {"id": submission_id, "edited": True}


def _effective(row: Any) -> tuple[str, str, list[str], str]:
    return (row.edited_name or row.submitted_name, row.edited_size or row.submitted_size,
            row.edited_numbers or row.submitted_numbers, row.category or "Uncategorized")


def _catalog_collisions(numbers: list[str], base: dict[str, Any], overlays: dict[str, Any]) -> list[str]:
    """Collisions against imported catalog ids and the current admin overlay."""
    return sorted({number for number in numbers if number in base or number in overlays})


def _collision_matches(numbers: list[str], conn: Any | None = None, exclude_id: str | None = None) -> list[str]:
    base = admin._base_index()
    snap = admin._snapshot(force=True)
    matches = set(_catalog_collisions(numbers, base, snap.parts))
    if conn is None:
        return sorted(matches)
    rows = conn.execute(text("""SELECT DISTINCT candidate.number
        FROM part_submissions s
        CROSS JOIN LATERAL jsonb_array_elements_text(COALESCE(s.edited_numbers,s.submitted_numbers)) AS candidate(number)
        WHERE s.state IN ('pending','approved','merged') AND s.id<>:exclude
          AND candidate.number = ANY(CAST(:numbers AS TEXT[]))"""), {"exclude": exclude_id or "", "numbers": numbers}).fetchall()
    matches.update(str(row.number) for row in rows)
    return sorted(matches)


def _artwork_records(conn: Any, *, submission_id: str, target_id: str, actor_id: str,
                      name: str, category: str, numbers: list[str], is_new: bool,
                      replace_artwork: bool) -> list[str]:
    """Promote a validated private source image into the existing catalog artwork pipeline."""
    row = _load_submission(conn, submission_id, lock=True)
    store = _storage()
    original = store.read(row.image_key)
    if original is None:
        raise HTTPException(status_code=409, detail="Submission image is unavailable")
    art = admin.normalise_artwork(original)
    artwork_id = str(uuid.uuid4())
    prefix = f"catalog-art/{target_id}/{artwork_id}"
    suffix = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}[art.source_format]
    keys = [f"{prefix}/source.{suffix}", f"{prefix}/screen.png", f"{prefix}/print.jpg", f"{prefix}/thumb.png"]
    values = [original, art.screen_png, art.print_jpeg, art.thumb_png]
    types = [f"image/{art.source_format.lower()}", "image/png", "image/jpeg", "image/png"]
    written: list[str] = []
    try:
        for key, value, content_type in zip(keys, values, types, strict=True):
            written.append(key)
            store.put(key, value, content_type)
        admin._lock_part(conn, target_id)
        active = conn.execute(text("SELECT id FROM catalog_artwork WHERE part_id=:p AND status='active' FOR UPDATE"), {"p": target_id}).fetchone()
        if active and not replace_artwork:
            raise HTTPException(status_code=409, detail="Target already has active artwork; explicit replacement confirmation is required")
        if active:
            conn.execute(text("UPDATE catalog_artwork SET status='replaced',status_at=NOW() WHERE part_id=:p AND status='active'"), {"p": target_id})
        if is_new:
            conn.execute(text("""INSERT INTO part_overrides(part_id,name,cat,hidden,deleted,image_hidden,is_new,updated_at,updated_by)
                VALUES(:p,:n,:c,FALSE,FALSE,FALSE,TRUE,NOW(),:by)
                ON CONFLICT(part_id) DO UPDATE SET name=EXCLUDED.name,cat=EXCLUDED.cat,is_new=TRUE,updated_at=NOW(),updated_by=EXCLUDED.updated_by"""),
                {"p": target_id, "n": name, "c": category, "by": actor_id})
        conn.execute(text("""INSERT INTO catalog_artwork(id,part_id,status,source_key,screen_key,print_key,thumb_key,width,height,source_format,created_by)
            VALUES(:id,:p,'active',:src,:scr,:prt,:thm,:w,:h,:fmt,:by)"""),
            {"id": artwork_id, "p": target_id, "src": keys[0], "scr": keys[1], "prt": keys[2], "thm": keys[3],
             "w": art.width, "h": art.height, "fmt": art.source_format, "by": actor_id})
    except BaseException:
        # Uploads can fail before this helper returns its key list. Remove every
        # object attempted by this transaction; the caller handles later DB failures.
        for key in written:
            with contextlib.suppress(Exception):
                store.delete(key)
        raise


def _delete_objects(keys: list[str]) -> None:
    for key in keys:
        with contextlib.suppress(Exception):
            _storage().delete(key)


def _decide_approved(submission_id: str, actor: dict[str, Any], outcome: str,
                      target_id: str, *, replace_artwork: bool) -> dict[str, Any]:
    written: list[str] = []
    try:
        with _db().begin() as conn:
            row = _load_submission(conn, submission_id, lock=True)
            if row.state != "pending":
                raise HTTPException(status_code=409, detail="Submission is no longer pending")
            name, _size, numbers, category = _effective(row)
            if outcome == "approved":
                target_id = numbers[0]
            # Serialize decisions by every submitted alias to prevent concurrent
            # approvals from both passing overlap checks on different parts.
            for number in sorted({*numbers, target_id}):
                admin._lock_part(conn, number)
            overlaps = _collision_matches(numbers, conn, exclude_id=submission_id)
            if outcome == "approved" and overlaps:
                raise HTTPException(status_code=409, detail={"message": "Part number overlaps the catalog or another submission; merge or reject explicitly", "matches": overlaps})
            if outcome == "merged" and target_id not in admin._base_index() and target_id not in admin._snapshot(force=True).parts:
                raise HTTPException(status_code=404, detail="Unknown target part")
            written = _artwork_records(conn, submission_id=submission_id, target_id=target_id,
                actor_id=actor["id"], name=name, category=category, numbers=numbers,
                is_new=outcome == "approved", replace_artwork=replace_artwork)
            conn.execute(text("UPDATE part_submissions SET state=:state,decided_at=NOW(),decided_by=:by,target_part_id=:target WHERE id=:id"),
                         {"state": outcome, "by": actor["id"], "target": target_id, "id": submission_id})
            admin._audit(conn, actor["id"], f"submission.{outcome}", submission_id,
                         {"targetPartId": target_id, "partNumbers": numbers, "replaceArtwork": replace_artwork})
    except BaseException:
        _delete_objects(written)
        raise
    admin._invalidate()
    return {"id": submission_id, "state": outcome, "targetPartId": target_id}


@admin_router.post("/{submission_id}/approve-new")
def approve_new(submission_id: str, request: Request) -> dict[str, Any]:
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    with _db().connect() as conn:
        row = _load_submission(conn, submission_id)
    numbers = row.edited_numbers or row.submitted_numbers
    return _decide_approved(submission_id, actor, "approved", numbers[0], replace_artwork=False)


@admin_router.post("/{submission_id}/merge")
def merge_submission(submission_id: str, body: MergeSubmission, request: Request) -> dict[str, Any]:
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    return _decide_approved(submission_id, actor, "merged", body.targetPartId, replace_artwork=body.replaceArtwork)


@admin_router.post("/{submission_id}/reject")
def reject_submission(submission_id: str, body: RejectSubmission, request: Request) -> dict[str, Any]:
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    reason = " ".join(body.reason.split())
    with _db().begin() as conn:
        row = _load_submission(conn, submission_id, lock=True)
        if row.state != "pending":
            raise HTTPException(status_code=409, detail="Submission is no longer pending")
        conn.execute(text("UPDATE part_submissions SET state='rejected',decided_at=NOW(),decided_by=:by,rejection_reason=:reason,purge_after=NOW()+INTERVAL '30 days' WHERE id=:id"),
                     {"by": actor["id"], "reason": reason, "id": submission_id})
        admin._audit(conn, actor["id"], "submission.reject", submission_id, {"reason": reason})
    return {"id": submission_id, "state": "rejected", "purgeAfter": (datetime.now(UTC) + timedelta(days=30)).isoformat()}


def purge_expired_submissions(actor_id: str = "retention-worker") -> int:
    """Delete up to 100 rejected records past retention and their private assets."""
    removed = 0
    with _db().begin() as conn:
        rows = conn.execute(text("SELECT id,image_key FROM part_submissions WHERE state='rejected' AND purge_after<=NOW() ORDER BY purge_after LIMIT 100 FOR UPDATE SKIP LOCKED")).fetchall()
        for row in rows:
            try:
                if row.image_key:
                    _storage().delete(row.image_key)
            except Exception as exc:  # noqa: BLE001 - retain rows when private object deletion fails
                log.warning("submission image cleanup failed for %s: %s", row.id, type(exc).__name__)
                continue
            conn.execute(text("DELETE FROM part_submissions WHERE id=:id"), {"id": row.id})
            removed += 1
        if removed:
            admin._audit(conn, actor_id, "submission.purge", "part-submissions", {"count": removed})
    return removed


@admin_router.post("/purge-expired")
def purge_expired(request: Request) -> dict[str, int]:
    """Admin trigger for the same bounded cleanup callable used by startup workers."""
    admin._origin_guard(request)
    actor = _admin_actor(request, True)
    return {"removed": purge_expired_submissions(actor["id"])}


router.include_router(member_router)
router.include_router(admin_router)
