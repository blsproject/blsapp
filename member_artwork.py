"""Member artwork sync: custom label artwork stored with the member's account.

Artwork is created in the browser (cropped, at most ~1000 px, JPEG) and kept in
localStorage. When sync is on, each piece is also stored here so a member sees
it on every device: one row in ``member_artwork`` plus the files in the private
storage bucket (a print JPEG, and the original SVG for vector uploads).

Limits are per member (pieces and bytes, set by an admin in ``app_settings`` and
defaulting to ``MAX_PIECES`` / ``MAX_BYTES``) and enforced under a per-member
advisory lock. Everything is validated again here, so the
browser is never trusted. An admin switch (``app_settings``) turns the whole
feature on or off: while off, uploads and downloads are refused and the browser
simply keeps working with its own copy. Removing artwork is always allowed.
"""

from __future__ import annotations

import base64
import binascii
import contextlib
import io
import json
import logging
import re
import threading
import time
from typing import Any, NamedTuple

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from PIL import Image
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, text

from accounts import _env, get_engine, require_member

__all__ = [
    "BYTES_RANGE",
    "MAX_BYTES",
    "MAX_PIECES",
    "PIECES_RANGE",
    "Limits",
    "StorageError",
    "admin_summary",
    "limits",
    "purge_member",
    "router",
    "set_limits",
    "set_sync_enabled",
    "sync_enabled",
]

MAX_PIECES = 30
MAX_BYTES = 5_000_000
MAX_PRINT_BYTES = 900_000
MAX_SVG_BYTES = 400_000
MAX_PRINT_PX = 1200
FLAG_KEY = "artwork_sync"
FLAG_TTL = 5.0
LIMITS_KEY = "artwork_limits"
# Bounds for the admin form. A byte cap below one full piece would block every upload.
PIECES_RANGE = (1, 1000)
BYTES_RANGE = (MAX_PRINT_BYTES + MAX_SVG_BYTES, 100_000_000)
ASSET_CACHE = "private, max-age=86400"

ART_ID = re.compile(r"^custom-[a-z0-9][a-z0-9-]{3,63}$")
USER_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
PRINT_URL = re.compile(r"^data:image/jpeg;base64,([A-Za-z0-9+/]+={0,2})$")
SVG_URL = re.compile(r"^data:image/svg\+xml(?:;[A-Za-z0-9=+.-]+)*;base64,([A-Za-z0-9+/]+={0,2})$")
SVG_UNSAFE = re.compile(r"<\s*script|javascript:|\son[a-z]+\s*=", re.IGNORECASE)

SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS member_artwork (
        user_id    TEXT NOT NULL,
        art_id     TEXT NOT NULL,
        name       TEXT NOT NULL,
        file_name  TEXT NOT NULL,
        width      INTEGER NOT NULL,
        height     INTEGER NOT NULL,
        print_key  TEXT NOT NULL,
        svg_key    TEXT,
        size_bytes BIGINT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, art_id)
    )
    """,
    "ALTER TABLE member_artwork ADD COLUMN IF NOT EXISTS target_part_id TEXT",
    """
    CREATE TABLE IF NOT EXISTS app_settings (
        key        TEXT PRIMARY KEY,
        value      JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT NOT NULL DEFAULT ''
    )
    """,
)

_log = logging.getLogger(__name__)
_schema_lock = threading.Lock()
_schema_ready = False


class StorageError(Exception):
    """The artwork bucket could not be reached or refused the request."""


def _db() -> Engine:
    """Engine with this module's tables created once per process."""
    global _schema_ready
    engine = get_engine()
    if not _schema_ready:
        with _schema_lock:
            if not _schema_ready:
                with engine.begin() as conn:
                    for stmt in SCHEMA:
                        conn.execute(text(stmt))
                _schema_ready = True
    return engine


# -- admin switch -------------------------------------------------------------------

_flag_lock = threading.Lock()
_flag_cache: tuple[float, bool] | None = None


def sync_enabled(force: bool = False) -> bool:
    """Whether artwork sync is on. Missing setting means on. Cached for a few seconds."""
    global _flag_cache
    now = time.monotonic()
    with _flag_lock:
        if not force and _flag_cache is not None and now - _flag_cache[0] < FLAG_TTL:
            return _flag_cache[1]
    with _db().connect() as conn:
        row = conn.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": FLAG_KEY}).fetchone()
    value = row.value if row is not None else None
    enabled = bool(value.get("enabled", True)) if isinstance(value, dict) else True
    with _flag_lock:
        _flag_cache = (now, enabled)
    return enabled


def set_sync_enabled(conn: Any, enabled: bool, actor: str) -> None:
    """Persist the switch inside the caller's transaction (so it can be audited with it)."""
    global _flag_cache
    conn.execute(
        text(
            """
            INSERT INTO app_settings (key, value, updated_at, updated_by)
            VALUES (:k, CAST(:v AS JSONB), NOW(), :a)
            ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
            """
        ),
        {"k": FLAG_KEY, "v": '{"enabled":true}' if enabled else '{"enabled":false}', "a": actor},
    )
    with _flag_lock:
        _flag_cache = None


class Limits(NamedTuple):
    pieces: int
    bytes: int


DEFAULT_LIMITS = Limits(MAX_PIECES, MAX_BYTES)
_limits_cache: tuple[float, Limits] | None = None


def limits(force: bool = False) -> Limits:
    """Per-member caps set by an admin. Missing setting means the defaults. Cached like the switch."""
    global _limits_cache
    now = time.monotonic()
    with _flag_lock:
        if not force and _limits_cache is not None and now - _limits_cache[0] < FLAG_TTL:
            return _limits_cache[1]
    with _db().connect() as conn:
        row = conn.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": LIMITS_KEY}).fetchone()
    value = row.value if row is not None else None
    result = DEFAULT_LIMITS
    if isinstance(value, dict):
        result = Limits(int(value.get("pieces", MAX_PIECES)), int(value.get("bytes", MAX_BYTES)))
    with _flag_lock:
        _limits_cache = (now, result)
    return result


def set_limits(conn: Any, value: Limits, actor: str) -> None:
    """Persist the caps inside the caller's transaction (so they are audited with it)."""
    global _limits_cache
    conn.execute(
        text(
            """
            INSERT INTO app_settings (key, value, updated_at, updated_by)
            VALUES (:k, CAST(:v AS JSONB), NOW(), :a)
            ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
            """
        ),
        {"k": LIMITS_KEY, "v": json.dumps({"pieces": value.pieces, "bytes": value.bytes}), "a": actor},
    )
    with _flag_lock:
        _limits_cache = None


# -- bucket ---------------------------------------------------------------------------


class _Store:
    """Private S3 bucket. Files are only ever returned through authenticated routes."""

    def __init__(self) -> None:
        self._client: Any = None
        self._lock = threading.Lock()

    def _s3(self) -> tuple[Any, str]:
        bucket = _env("STORAGE_BUCKET")
        if not bucket:
            raise StorageError("Artwork storage is not configured")
        with self._lock:
            if self._client is None:
                import boto3
                from botocore.config import Config

                self._client = boto3.client(
                    "s3",
                    endpoint_url=_env("STORAGE_ENDPOINT") or None,
                    region_name=_env("STORAGE_REGION") or None,
                    aws_access_key_id=_env("STORAGE_ACCESS_KEY_ID") or None,
                    aws_secret_access_key=_env("STORAGE_SECRET_ACCESS_KEY") or None,
                    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
                )
        return self._client, bucket

    def put(self, key: str, body: bytes, content_type: str) -> None:
        client, bucket = self._s3()
        try:
            client.put_object(Bucket=bucket, Key=key, Body=body, ContentType=content_type, CacheControl=ASSET_CACHE)
        except Exception as exc:  # botocore errors are many; all mean "could not store"
            raise StorageError("Could not store the file") from exc

    def get(self, key: str) -> bytes | None:
        client, bucket = self._s3()
        try:
            stream = client.get_object(Bucket=bucket, Key=key)["Body"]
        except Exception as exc:
            if getattr(exc, "response", {}).get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                return None
            raise StorageError("Could not read the file") from exc
        try:
            return stream.read()
        finally:
            stream.close()

    def delete(self, key: str) -> None:
        client, bucket = self._s3()
        try:
            client.delete_object(Bucket=bucket, Key=key)
        except Exception as exc:
            raise StorageError("Could not remove the file") from exc


store = _Store()


def _key(user_id: str, art_id: str, ext: str) -> str:
    if not USER_ID.match(user_id):
        raise HTTPException(status_code=400, detail="Unsupported account id")
    return f"member-art/{user_id}/{art_id}.{ext}"


# -- validation -------------------------------------------------------------------------


def check_caps(pieces: int, used: int, size: int, caps: Limits) -> None:
    """Refuse a new piece that would pass the per-member limits."""
    if pieces >= caps.pieces:
        raise HTTPException(
            status_code=413,
            detail=f"Your account can sync {caps.pieces} pieces of artwork. Remove one to sync another.",
        )
    if used + size > caps.bytes:
        raise HTTPException(
            status_code=413,
            detail=f"That would pass your {caps.bytes / 1_000_000:g} MB artwork storage limit. Remove some artwork to sync more.",
        )


def _decode(data_url: str, pattern: re.Pattern[str], label: str, limit: int) -> bytes:
    match = pattern.match(data_url)
    if not match:
        raise HTTPException(status_code=422, detail=f"{label} must be a base64 data URL")
    try:
        raw = base64.b64decode(match.group(1), validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=422, detail=f"{label} is not valid base64") from None
    if not raw:
        raise HTTPException(status_code=422, detail=f"{label} is empty")
    if len(raw) > limit:
        raise HTTPException(status_code=413, detail=f"{label} is too large")
    return raw


def _check_jpeg(raw: bytes) -> tuple[int, int]:
    try:
        with Image.open(io.BytesIO(raw)) as img:
            if img.format != "JPEG":
                raise HTTPException(status_code=422, detail="Print image must be a JPEG")
            width, height = img.size
            if not (1 <= width <= MAX_PRINT_PX and 1 <= height <= MAX_PRINT_PX):
                raise HTTPException(status_code=422, detail=f"Print image must be at most {MAX_PRINT_PX} px")
            img.load()
    except HTTPException:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(status_code=422, detail="Could not read the print image") from None
    return width, height


def _check_svg(raw: bytes) -> None:
    try:
        source = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise HTTPException(status_code=422, detail="SVG must be UTF-8 text") from None
    if "<svg" not in source.lower():
        raise HTTPException(status_code=422, detail="That file is not an SVG")
    if SVG_UNSAFE.search(source):
        raise HTTPException(status_code=422, detail="SVG artwork can't contain scripts")


def _clean(value: str, limit: int) -> str:
    return "".join(ch for ch in " ".join(value.split()) if ch.isprintable())[:limit]


# -- repository ----------------------------------------------------------------------------


def _lock(conn: Any, user_id: str) -> None:
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"member-artwork:{user_id}"})


def _usage(conn: Any, user_id: str) -> tuple[int, int]:
    row = conn.execute(
        text("SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS b FROM member_artwork WHERE user_id = :u"),
        {"u": user_id},
    ).one()
    return int(row.n), int(row.b)


class _Repo:
    def items(self, user_id: str) -> tuple[list[dict[str, Any]], int]:
        with _db().connect() as conn:
            rows = conn.execute(
                text(
                    """
                    SELECT art_id, name, file_name, width, height, target_part_id,
                           (svg_key IS NOT NULL) AS has_svg, size_bytes
                    FROM member_artwork WHERE user_id = :u ORDER BY created_at, art_id
                    """
                ),
                {"u": user_id},
            ).fetchall()
        items = [
            {
                "id": r.art_id,
                "name": r.name,
                "fileName": r.file_name,
                "w": int(r.width),
                "h": int(r.height),
                "svg": bool(r.has_svg),
                "bytes": int(r.size_bytes),
                **({"targetPartId": r.target_part_id} if r.target_part_id else {}),
            }
            for r in rows
        ]
        return items, sum(i["bytes"] for i in items)

    def create(
        self,
        user_id: str,
        art_id: str,
        name: str,
        file_name: str,
        size: tuple[int, int],
        print_bytes: bytes,
        svg_bytes: bytes | None,
        caps: Limits,
        target_part_id: str | None = None,
    ) -> tuple[bool, int, int]:
        """Store one piece. Returns (created, pieces, bytes); an existing id is left untouched."""
        print_key = _key(user_id, art_id, "jpg")
        svg_key = _key(user_id, art_id, "svg") if svg_bytes else None
        total = len(print_bytes) + len(svg_bytes or b"")
        written: list[str] = []
        try:
            with _db().begin() as conn:
                _lock(conn, user_id)
                pieces, used = _usage(conn, user_id)
                exists = conn.execute(
                    text("SELECT 1 FROM member_artwork WHERE user_id = :u AND art_id = :a"), {"u": user_id, "a": art_id}
                ).first()
                if exists:
                    if target_part_id:
                        conn.execute(
                            text("UPDATE member_artwork SET target_part_id = :p WHERE user_id = :u AND art_id = :a"),
                            {"p": target_part_id, "u": user_id, "a": art_id},
                        )
                    return False, pieces, used
                check_caps(pieces, used, total, caps)
                conn.execute(
                    text(
                        """
                        INSERT INTO member_artwork
                            (user_id, art_id, name, file_name, width, height, print_key, svg_key, size_bytes, target_part_id)
                        VALUES (:u, :a, :n, :f, :w, :h, :pk, :sk, :s, :target_part_id)
                        """
                    ),
                    {"u": user_id, "a": art_id, "n": name, "f": file_name, "w": size[0], "h": size[1],
                     "pk": print_key, "sk": svg_key, "s": total, "target_part_id": target_part_id},
                )
                written.append(print_key)
                store.put(print_key, print_bytes, "image/jpeg")
                if svg_key and svg_bytes:
                    written.append(svg_key)
                    store.put(svg_key, svg_bytes, "image/svg+xml")
                return True, pieces + 1, used + total
        except Exception:
            for key in written:  # the row rolled back, so nothing else points at these files
                with contextlib.suppress(StorageError):
                    store.delete(key)
            raise

    def asset_key(self, user_id: str, art_id: str, kind: str) -> str | None:
        column = "print_key" if kind == "print" else "svg_key"
        with _db().connect() as conn:
            row = conn.execute(
                text(f"SELECT {column} AS k FROM member_artwork WHERE user_id = :u AND art_id = :a"),
                {"u": user_id, "a": art_id},
            ).fetchone()
        return row.k if row else None

    def delete(self, user_id: str, art_id: str) -> None:
        with _db().begin() as conn:
            _lock(conn, user_id)
            row = conn.execute(
                text("DELETE FROM member_artwork WHERE user_id = :u AND art_id = :a RETURNING print_key, svg_key"),
                {"u": user_id, "a": art_id},
            ).fetchone()
            if row is not None:
                for key in (row.print_key, row.svg_key):
                    if key:
                        store.delete(key)


repo = _Repo()


def purge_member(conn: Any, user_id: str) -> None:
    """Delete all of a member's artwork rows and files inside the caller's transaction.

    A storage failure raises ``StorageError`` so the caller's transaction rolls
    back and a retry still finds the keys (removing a missing file succeeds).
    """
    rows = conn.execute(
        text("DELETE FROM member_artwork WHERE user_id = :u RETURNING print_key, svg_key"), {"u": user_id}
    ).fetchall()
    for row in rows:
        for key in (row.print_key, row.svg_key):
            if key:
                store.delete(key)


def ensure_schema() -> None:
    _db()


def admin_summary() -> dict[str, Any]:
    """Switch state, limits and storage totals for the admin console."""
    with _db().connect() as conn:
        total = conn.execute(
            text(
                "SELECT COUNT(DISTINCT user_id) AS members, COUNT(*) AS pieces, "
                "COALESCE(SUM(size_bytes), 0) AS bytes FROM member_artwork"
            )
        ).one()
        top = conn.execute(
            text(
                """
                SELECT a.user_id, COALESCE(u.email, '') AS email, COUNT(*) AS pieces, SUM(a.size_bytes) AS bytes
                FROM member_artwork a
                LEFT JOIN neon_auth."user" u ON CAST(u.id AS TEXT) = a.user_id
                GROUP BY a.user_id, u.email
                ORDER BY SUM(a.size_bytes) DESC, a.user_id
                LIMIT 5
                """
            )
        ).fetchall()
    caps = limits(force=True)
    return {
        "enabled": sync_enabled(force=True),
        "limits": {"pieces": caps.pieces, "bytes": caps.bytes},
        "usage": {"members": int(total.members), "pieces": int(total.pieces), "bytes": int(total.bytes)},
        "top": [
            {"id": r.user_id, "email": r.email, "pieces": int(r.pieces), "bytes": int(r.bytes)} for r in top
        ],
    }


# -- routes ----------------------------------------------------------------------------------


def _guard(request: Request, response: Response) -> None:
    """Same-origin check for writes (shared with the admin console) and no-store by default."""
    from admin import _origin_guard

    _origin_guard(request)
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Cookie"


router = APIRouter(prefix="/api/account/artwork", dependencies=[Depends(_guard)])


class ArtIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=ART_ID.pattern)
    name: str = Field(min_length=1, max_length=120)
    fileName: str = Field(default="", max_length=255)
    targetPartId: str | None = Field(default=None, max_length=80)
    printData: str = Field(max_length=1_250_000)
    svgData: str | None = Field(default=None, max_length=600_000)


def _require_enabled() -> None:
    if not sync_enabled():
        raise HTTPException(status_code=403, detail="Artwork sync is turned off")


@router.get("")
def list_artwork(request: Request) -> dict[str, Any]:
    member = require_member(request)
    caps = limits()
    base = {"maxPieces": caps.pieces, "maxBytes": caps.bytes}
    if not sync_enabled():
        return {"enabled": False, **base, "usedBytes": 0, "items": []}
    items, used = repo.items(member["id"])
    return {"enabled": True, **base, "usedBytes": used, "items": items}


@router.post("", status_code=201)
def create_artwork(body: ArtIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    _require_enabled()
    name = _clean(body.name, 60)
    if not name:
        raise HTTPException(status_code=422, detail="Artwork needs a name")
    print_bytes = _decode(body.printData, PRINT_URL, "Print image", MAX_PRINT_BYTES)
    size = _check_jpeg(print_bytes)
    svg_bytes: bytes | None = None
    if body.svgData is not None:
        svg_bytes = _decode(body.svgData, SVG_URL, "SVG", MAX_SVG_BYTES)
        _check_svg(svg_bytes)
    caps = limits()
    try:
        created, pieces, used = repo.create(
            member["id"], body.id, name, _clean(body.fileName, 255), size, print_bytes, svg_bytes, caps,
            _clean(body.targetPartId, 80) if body.targetPartId else None,
        )
    except StorageError:
        raise HTTPException(status_code=502, detail="Artwork storage is unavailable. Try again later.") from None
    return {"id": body.id, "created": created, "pieces": pieces, "usedBytes": used}


@router.get("/{art_id}/{kind}")
def get_artwork_file(art_id: str, kind: str, request: Request) -> Response:
    member = require_member(request)
    if not ART_ID.match(art_id) or kind not in ("print", "svg"):
        raise HTTPException(status_code=404, detail="Artwork not found")
    _require_enabled()
    key = repo.asset_key(member["id"], art_id, kind)
    if key is None:
        raise HTTPException(status_code=404, detail="Artwork not found")
    try:
        body = store.get(key)
    except StorageError:
        raise HTTPException(status_code=502, detail="Artwork storage is unavailable. Try again later.") from None
    if body is None:
        raise HTTPException(status_code=404, detail="Artwork not found")
    # This route returns its own Response, so the router-level no-store does not apply: set headers here.
    # Files never change once stored (ids are unique), so the browser may keep them; Vary keeps accounts apart.
    return Response(
        content=body,
        media_type="image/jpeg" if kind == "print" else "image/svg+xml",
        headers={
            "Cache-Control": ASSET_CACHE,
            "Vary": "Cookie",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": "inline" if kind == "print" else "attachment",
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
    )


@router.delete("/{art_id}", status_code=204)
def delete_artwork(art_id: str, request: Request) -> Response:
    """Always allowed, even while sync is off, so members can remove what they stored."""
    member = require_member(request)
    if not ART_ID.match(art_id):
        raise HTTPException(status_code=404, detail="Artwork not found")
    try:
        repo.delete(member["id"], art_id)
    except StorageError:
        raise HTTPException(status_code=502, detail="Artwork storage is unavailable. Try again later.") from None
    return Response(status_code=204, headers={"Cache-Control": "private, no-store"})
