"""Admin console backend: member tiers, catalog overrides, artwork and audit log.

Admin routes live under ``/api/admin``. Every route needs an admin role read
fresh from ``member_profiles``; writes also need a Neon session created within
the last 60 minutes and a same-origin ``Origin``/``Referer`` header. Admin
status is never granted over HTTP: :func:`bootstrap_admin` is the only path
and it is run manually.

Catalog edits are an overlay (``catalog_*`` tables) applied when the catalog is
served by :func:`apply_catalog`. The imported Rebrickable/LDraw data is never
rewritten. Replacement artwork is stored in the private storage bucket and
served through short-lived signed URLs.
"""

from __future__ import annotations

import hashlib
import io
import json
import logging
import os
import re
import tempfile
import threading
import time
import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import JSONResponse, RedirectResponse
from PIL import Image, ImageOps
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, text
from sqlalchemy.exc import SQLAlchemyError

import features
import ldraw_updates
import member_artwork
from accounts import (
    _env,
    accounts_configured,
    get_engine,
    member_flags,
    neon_auth_admin_call,
    neon_auth_result,
    optional_member,
    require_member,
)

__all__ = [
    "apply_catalog",
    "artwork_for",
    "assert_part_visible",
    "bootstrap_admin",
    "configure_admin",
    "init_admin",
    "member_flags",
    "part_override",
    "public_router",
    "router",
]

REAUTH_WINDOW = timedelta(minutes=60)
PAGE_SIZE = 40
MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 20_000_000
THUMB_PX = 256
SIGNED_URL_TTL = 300
SNAPSHOT_TTL = 5.0
BASE_INDEX_TTL = 300.0
UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
ARTWORK_FORMATS = {"PNG": "png", "JPEG": "jpg", "WEBP": "webp"}

ADMIN_SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS admin_audit (
        id         BIGSERIAL PRIMARY KEY,
        actor      TEXT NOT NULL,
        action     TEXT NOT NULL,
        target     TEXT NOT NULL,
        detail     JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    "CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit (created_at DESC)",
    """
    CREATE TABLE IF NOT EXISTS member_deletions (
        user_id      TEXT PRIMARY KEY,
        email        TEXT NOT NULL,
        requested_by TEXT NOT NULL,
        requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS part_overrides (
        part_id      TEXT PRIMARY KEY,
        name         TEXT,
        cat          TEXT,
        hidden       BOOLEAN NOT NULL DEFAULT FALSE,
        deleted      BOOLEAN NOT NULL DEFAULT FALSE,
        image_hidden BOOLEAN NOT NULL DEFAULT FALSE,
        is_new       BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by   TEXT NOT NULL DEFAULT ''
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS category_overrides (
        name       TEXT PRIMARY KEY,
        hidden     BOOLEAN NOT NULL DEFAULT FALSE,
        deleted    BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT NOT NULL DEFAULT ''
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS catalog_artwork (
        id            TEXT PRIMARY KEY,
        part_id       TEXT NOT NULL,
        status        TEXT NOT NULL CHECK (status IN ('active', 'replaced', 'discarded')),
        source_key    TEXT NOT NULL,
        screen_key    TEXT NOT NULL,
        print_key     TEXT NOT NULL,
        thumb_key     TEXT NOT NULL,
        width         INTEGER NOT NULL,
        height        INTEGER NOT NULL,
        source_format TEXT NOT NULL,
        created_by    TEXT NOT NULL,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        status_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    "CREATE UNIQUE INDEX IF NOT EXISTS catalog_artwork_active_idx ON catalog_artwork (part_id) WHERE status = 'active'",
    """
    CREATE TABLE IF NOT EXISTS ldraw_update_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT TRUE,
        cadence TEXT NOT NULL DEFAULT 'weekly' CHECK (cadence IN ('daily','weekly','monthly')),
        next_due TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_attempt TIMESTAMPTZ,
        last_success TIMESTAMPTZ, etag TEXT, last_modified TEXT
    )
    """,
    "INSERT INTO ldraw_update_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING",
    """
    CREATE TABLE IF NOT EXISTS ldraw_update_runs (
        id TEXT PRIMARY KEY, status TEXT NOT NULL, trigger TEXT NOT NULL,
        started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ,
        version TEXT, error TEXT, candidate_count INTEGER NOT NULL DEFAULT 0,
        staging_key TEXT, etag TEXT, last_modified TEXT
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ldraw_update_candidates (
        run_id TEXT NOT NULL REFERENCES ldraw_update_runs(id) ON DELETE CASCADE,
        part_id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (run_id, part_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ldraw_active_archive (
        id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL,
        object_key TEXT NOT NULL, sha256 TEXT NOT NULL,
        activated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS ldraw_pulled_parts (
        part_id TEXT PRIMARY KEY, name TEXT NOT NULL, source_version TEXT NOT NULL,
        pulled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS page_content (
        page       TEXT NOT NULL,
        key        TEXT NOT NULL,
        kind       TEXT NOT NULL CHECK (kind IN ('text', 'image')),
        value      TEXT NOT NULL DEFAULT '',
        image_key  TEXT,
        alt        TEXT NOT NULL DEFAULT '',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (page, key)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS stats_overrides (
        "window"      TEXT PRIMARY KEY CHECK ("window" IN ('week', 'month', 'year')),
        labels_exported BIGINT NOT NULL CHECK (labels_exported >= 0),
        exports         BIGINT NOT NULL CHECK (exports >= 0),
        members         BIGINT NOT NULL CHECK (members >= 0),
        popular_parts   JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_by      TEXT NOT NULL DEFAULT ''
    )
    """,
)

_schema_lock = threading.Lock()
_schema_ready = False
_log = logging.getLogger(__name__)


def _db() -> Engine:
    """Engine with the admin tables created once per process."""
    global _schema_ready
    engine = get_engine()
    if not _schema_ready:
        with _schema_lock:
            if not _schema_ready:
                with engine.begin() as conn:
                    for stmt in ADMIN_SCHEMA:
                        conn.execute(text(stmt))
                _schema_ready = True
    return engine


def init_admin() -> bool:
    """Create admin tables at startup. Returns False when accounts are not configured."""
    if not accounts_configured():
        return False
    _db()
    restore_ldraw_archive()
    return True


# -- hooks configured by main.py ------------------------------------------------

_catalog_parts: Callable[[], list[dict[str, Any]]] | None = None
_rerender: Callable[[str], None] | None = None
_starter_ids: Callable[[], frozenset[str]] | None = None
_drawing: Callable[[str], bytes] | None = None


def configure_admin(
    catalog_parts: Callable[[], list[dict[str, Any]]],
    rerender: Callable[[str], None],
    starter_ids: Callable[[], frozenset[str]] | None = None,
    drawing: Callable[[str], bytes] | None = None,
) -> None:
    """Wire the imported catalog in.

    ``catalog_parts`` returns dicts with at least ``id``, ``name`` and ``cat``.
    ``rerender`` is called with a part id after its artwork is discarded.
    ``starter_ids`` returns the ids guests may see.
    ``drawing`` returns the LDraw geometry JSON for a part (admin previews).
    """
    global _catalog_parts, _rerender, _starter_ids, _drawing, _base_cache
    _catalog_parts = catalog_parts
    _rerender = rerender
    _starter_ids = starter_ids
    _drawing = drawing
    _base_cache = None


_base_lock = threading.Lock()
_base_cache: tuple[float, dict[str, dict[str, Any]]] | None = None


def _base_index() -> dict[str, dict[str, Any]]:
    """Imported catalog parts keyed by id, refreshed every few minutes."""
    global _base_cache
    if _catalog_parts is None:
        return {}
    now = time.monotonic()
    with _base_lock:
        if _base_cache is not None and now - _base_cache[0] < BASE_INDEX_TTL:
            return _base_cache[1]
    index = {
        str(part["id"]): {
            "id": str(part["id"]),
            "name": part["name"],
            "cat": part["cat"],
            "drawing": bool(part.get("drawingId")),
        }
        for part in _catalog_parts()
    }
    with _base_lock:
        _base_cache = (now, index)
    return index


def _guest_ids() -> frozenset[str]:
    return _starter_ids() if _starter_ids is not None else frozenset()


# -- overlay snapshot -------------------------------------------------------------


@dataclass(frozen=True)
class _Snapshot:
    parts: dict[str, dict[str, Any]]
    categories: dict[str, dict[str, Any]]
    artwork: dict[str, dict[str, Any]]


_EMPTY = _Snapshot({}, {}, {})
_snap_lock = threading.Lock()
_snap: tuple[float, _Snapshot] | None = None


def _invalidate() -> None:
    global _snap, _base_cache, _digest_memo
    with _snap_lock:
        _snap = None
    with _base_lock:
        _base_cache = None
    _digest_memo = None


def _load_snapshot() -> _Snapshot:
    if not accounts_configured():
        return _EMPTY
    with _db().connect() as conn:
        part_rows = conn.execute(
            text("SELECT part_id, name, cat, hidden, deleted, image_hidden, is_new FROM part_overrides")
        ).fetchall()
        category_rows = conn.execute(text("SELECT name, hidden, deleted FROM category_overrides")).fetchall()
        artwork_rows = conn.execute(
            text(
                """
                SELECT id, part_id, width, height, screen_key, print_key, thumb_key
                FROM catalog_artwork WHERE status = 'active'
                """
            )
        ).fetchall()
    return _Snapshot(
        parts={
            row.part_id: {
                "id": row.part_id,
                "name": row.name,
                "cat": row.cat,
                "hidden": row.hidden,
                "deleted": row.deleted,
                "imageHidden": row.image_hidden,
                "isNew": row.is_new,
            }
            for row in part_rows
        },
        categories={
            row.name: {"name": row.name, "hidden": row.hidden, "deleted": row.deleted} for row in category_rows
        },
        artwork={
            row.part_id: {
                "id": row.id,
                "width": row.width,
                "height": row.height,
                "screenKey": row.screen_key,
                "printKey": row.print_key,
                "thumbKey": row.thumb_key,
            }
            for row in artwork_rows
        },
    )


def _snapshot(force: bool = False) -> _Snapshot:
    """Current overlay. Serves the last good copy if the database is briefly unreachable."""
    global _snap
    now = time.monotonic()
    with _snap_lock:
        if not force and _snap is not None and now - _snap[0] < SNAPSHOT_TTL:
            return _snap[1]
    try:
        snap = _load_snapshot()
    except (SQLAlchemyError, OSError):
        with _snap_lock:
            if _snap is not None:
                return _snap[1]
        raise HTTPException(status_code=503, detail="Catalog overlay is unavailable")
    with _snap_lock:
        _snap = (now, snap)
    return snap


def _effective_cat(base_cat: str, override: dict[str, Any] | None) -> str:
    return override["cat"] if override and override["cat"] else base_cat


def _is_visible(part_id: str, cat: str, snap: _Snapshot) -> bool:
    override = snap.parts.get(part_id)
    if override and (override["hidden"] or override["deleted"]):
        return False
    category = snap.categories.get(cat)
    return not (category and (category["hidden"] or category["deleted"]))


def _artwork_meta(part_id: str, snap: _Snapshot) -> dict[str, Any] | None:
    art = snap.artwork.get(part_id)
    override = snap.parts.get(part_id)
    if art is None or (override and override["imageHidden"]):
        return None
    return {
        "url": f"/api/catalog-artwork/{part_id}",
        "printUrl": f"/api/catalog-artwork/{part_id}?print=true",
        "width": art["width"],
        "height": art["height"],
    }


def _decorate(item: dict[str, Any], part_id: str, snap: _Snapshot) -> dict[str, Any]:
    """Attach admin state to one catalog item.

    Hidden images and replacement artwork clear ``drawingId``. The frontend
    requests geometry by catalog part id so overlay checks cannot be bypassed
    through a moved-part drawing alias.
    """
    override = snap.parts.get(part_id)
    artwork = _artwork_meta(part_id, snap)
    image_hidden = bool(override and override["imageHidden"])
    if artwork:
        item["artwork"] = artwork
    if image_hidden:
        item["imageHidden"] = True
    if image_hidden or artwork:
        item["drawingId"] = None
    if override is not None or item["cat"] in snap.categories:
        item["adminOverride"] = True
    return item


def overlay_snapshot() -> _Snapshot:
    """Current admin overlay (cached for SNAPSHOT_TTL seconds)."""
    return _snapshot()


_digest_memo: tuple[_Snapshot, str] | None = None


def overlay_digest(snap: _Snapshot) -> str:
    """Stable content hash of an overlay.

    The snapshot object is rebuilt every few seconds even when nothing changed;
    the digest only changes when an admin edit does, so the catalog response
    cache (and browser ETags) survive routine refreshes.
    """
    global _digest_memo
    memo = _digest_memo
    if memo is not None and memo[0] is snap:
        return memo[1]
    body = json.dumps(
        {"p": snap.parts, "c": snap.categories, "a": snap.artwork}, sort_keys=True, separators=(",", ":"), default=str
    ).encode()
    digest = hashlib.sha256(body).hexdigest()[:16]
    _digest_memo = (snap, digest)
    return digest


def apply_catalog(payload: dict[str, Any], member: bool, snap: _Snapshot | None = None) -> dict[str, Any]:
    """Overlay admin edits onto a catalog document without mutating it.

    Hidden or deleted parts and parts in hidden or deleted categories are
    dropped. Name and category overrides are applied. Member-only parts are
    appended for members; guests only ever receive the parts already in
    ``payload`` (the starter set). Top-level stats are passed through unchanged.
    Pass ``snap`` to apply a specific overlay (the one a cache key was built from).
    """
    if snap is None:
        snap = _snapshot()
    parts: list[dict[str, Any]] = []
    seen: set[str] = set()
    for base in payload.get("parts", []):
        part_id = base["id"]
        seen.add(part_id)
        override = snap.parts.get(part_id)
        cat = _effective_cat(base["cat"], override)
        if not _is_visible(part_id, cat, snap):
            continue
        item = {**base, "cat": cat}
        if override and override["name"]:
            item["name"] = override["name"]
        parts.append(_decorate(item, part_id, snap))
    if member:
        for part_id, override in snap.parts.items():
            if not override["isNew"] or part_id in seen or override["deleted"]:
                continue
            cat = override["cat"] or ""
            if not _is_visible(part_id, cat, snap):
                continue
            item: dict[str, Any] = {
                "id": part_id,
                "name": override["name"] or part_id,
                "cat": cat,
                "drawingId": None,
                "source": "admin",
            }
            parts.append(_decorate(item, part_id, snap))
    return {**payload, "parts": parts}


def part_override(part_id: str) -> dict[str, Any] | None:
    """Raw override for a part id (camelCase), or ``None`` when untouched."""
    return _snapshot().parts.get(part_id)


def artwork_for(part_id: str) -> dict[str, Any] | None:
    """Public artwork metadata for a part, or ``None`` if no visible image exists."""
    return _artwork_meta(part_id, _snapshot())


def assert_part_visible(part_id: str) -> None:
    """Raise 404 unless the part exists and is visible after overlays."""
    snap = _snapshot()
    override = snap.parts.get(part_id)
    base = _base_index().get(part_id)
    if base is None and not (override and override["isNew"] and not override["deleted"]):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
    cat = _effective_cat(base["cat"] if base else "", override)
    if not _is_visible(part_id, cat, snap):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")


# -- authorization ----------------------------------------------------------------


def _origin_of(value: str) -> str | None:
    parts = urlsplit(value.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname or "@" in parts.netloc:
        return None
    return f"{parts.scheme}://{parts.netloc.lower()}"


LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})
# Our canonical site may be a domain alias, not WORKSHOP_CUSTOM_DOMAIN.
# Explicit trust only: never infer an allowed origin from Host/forwarded headers.
ADMIN_SITE_ORIGINS = frozenset({"https://bricklabelstudio.com"})


def _origin_guard(request: Request) -> None:
    """Unsafe methods must come from the trusted origin, never from a cross-site page.

    The canonical site origin is explicitly trusted. With
    ``WORKSHOP_CUSTOM_DOMAIN`` set, that exact HTTPS origin is also trusted.
    Without it (sandbox), a request is trusted when
    the browser reports ``Sec-Fetch-Site: same-origin`` and ``Origin`` and
    ``Referer`` name the same origin, or when it comes from localhost.
    """
    if request.method not in UNSAFE_METHODS:
        return
    forbidden = HTTPException(status_code=403, detail="Cross-origin request blocked")
    fetch_site = request.headers.get("sec-fetch-site", "").strip().lower()
    if fetch_site == "cross-site":
        raise forbidden
    origin_header = request.headers.get("origin")
    origin = _origin_of(origin_header) if origin_header else None
    if origin_header and origin is None:
        raise forbidden
    referer_header = request.headers.get("referer")
    referer_origin = _origin_of(referer_header) if referer_header else None
    if referer_header and referer_origin is None:
        raise forbidden
    if origin and referer_origin and origin != referer_origin:
        raise forbidden
    seen = origin or referer_origin
    if seen is None:
        raise forbidden
    domain = os.environ.get("WORKSHOP_CUSTOM_DOMAIN", "").strip().lower()
    configured_origins = os.environ.get("ADMIN_WRITE_ALLOWED_ORIGINS")
    if configured_origins is not None:
        write_origins = {
            parsed
            for candidate in configured_origins.split(",")
            if (parsed := _origin_of(candidate))
        }
        allowed = seen in write_origins
    elif domain:
        # A split app deployment must not inherit write access from the canonical
        # marketing-domain alias. Trust only the exact origin this app is published on.
        allowed = seen == f"https://{domain}"
    elif seen in ADMIN_SITE_ORIGINS:
        allowed = True
    else:
        same_origin = fetch_site == "same-origin" and origin is not None and referer_origin is not None
        allowed = same_origin or urlsplit(seen).hostname in LOCAL_HOSTS
    if not allowed:
        raise forbidden


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _is_admin(user_id: str) -> bool:
    with _db().connect() as conn:
        row = conn.execute(
            text("SELECT is_admin FROM member_profiles WHERE user_id = :u"),
            {"u": user_id},
        ).fetchone()
    return bool(row and row.is_admin)


def _is_admin_quiet(user_id: str) -> bool:
    try:
        return _is_admin(user_id)
    except (HTTPException, SQLAlchemyError, OSError):
        return False


def require_admin(request: Request) -> dict[str, Any]:
    """Signed-in member whose admin role is read fresh from the database."""
    member = require_member(request)
    if not _is_admin(member["id"]):
        raise HTTPException(status_code=403, detail="Admin access required")
    return member


def require_admin_write(request: Request) -> dict[str, Any]:
    """Admin plus a session created within the re-auth window."""
    member = require_admin(request)
    created = member.get("sessionCreatedAt")
    if created is None:
        raise HTTPException(status_code=403, detail="Recent sign-in required")
    if created.tzinfo is None:
        created = created.replace(tzinfo=UTC)
    if datetime.now(UTC) - created > REAUTH_WINDOW:
        raise HTTPException(status_code=403, detail="Recent sign-in required")
    return member


# -- validation helpers -------------------------------------------------------------


def _clean_text(value: str, label: str) -> str:
    cleaned = " ".join(value.split())
    if not cleaned:
        raise HTTPException(status_code=422, detail=f"{label} is required")
    return cleaned


def _check_part_id(part_id: str) -> None:
    if not ID_PATTERN.match(part_id):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")


def _ts(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _like(q: str) -> str:
    escaped = q.replace("!", "!!").replace("%", "!%").replace("_", "!_")
    return f"%{escaped}%"


def _lock_part(conn: Any, part_id: str) -> None:
    """Transaction-scoped advisory lock so artwork changes for one part run one at a time."""
    conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:k))"), {"k": f"catalog-artwork:{part_id}"})


def _audit(conn: Any, actor: str, action: str, target: str, detail: dict[str, Any]) -> None:
    conn.execute(
        text(
            """
            INSERT INTO admin_audit (actor, action, target, detail)
            VALUES (:a, :act, :t, CAST(:d AS JSONB))
            """
        ),
        {"a": actor, "act": action, "t": target, "d": json.dumps(detail, separators=(",", ":"))},
    )


def _require_known_part(part_id: str, snap: _Snapshot | None = None) -> None:
    if part_id in _base_index():
        return
    snap = snap if snap is not None else _snapshot(force=True)
    override = snap.parts.get(part_id)
    if not (override and override["isNew"]):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")


def _upsert_part_override(
    conn: Any,
    part_id: str,
    updated_by: str,
    *,
    name: str | None = None,
    cat: str | None = None,
    hidden: bool | None = None,
    deleted: bool | None = None,
    image_hidden: bool | None = None,
) -> None:
    """Write one part override; fields left as None keep their existing value."""
    conn.execute(
        text(
            """
            INSERT INTO part_overrides (part_id, name, cat, hidden, deleted, image_hidden, is_new, updated_at, updated_by)
            VALUES (:p, :name, :cat, COALESCE(:hidden, FALSE), COALESCE(:deleted, FALSE),
                    COALESCE(:image_hidden, FALSE), FALSE, NOW(), :by)
            ON CONFLICT (part_id) DO UPDATE SET
                name = COALESCE(:name, part_overrides.name),
                cat = COALESCE(:cat, part_overrides.cat),
                hidden = COALESCE(:hidden, part_overrides.hidden),
                deleted = COALESCE(:deleted, part_overrides.deleted),
                image_hidden = COALESCE(:image_hidden, part_overrides.image_hidden),
                updated_at = NOW(),
                updated_by = :by
            """
        ),
        {
            "p": part_id,
            "name": name,
            "cat": cat,
            "hidden": hidden,
            "deleted": deleted,
            "image_hidden": image_hidden,
            "by": updated_by,
        },
    )


# Audit actions whose entries carry a "before" snapshot and can be reverted.
REVERTIBLE_ACTIONS = frozenset({"part.update", "category.update", "content.text"})
PART_FIELDS = frozenset({"name", "cat", "hidden", "deleted", "imageHidden"})
CATEGORY_FIELDS = frozenset({"hidden", "deleted"})


def _revertible(action: str, detail: Any) -> bool:
    before = detail.get("before") if isinstance(detail, dict) else None
    return action in REVERTIBLE_ACTIONS and isinstance(before, dict) and bool(before)


def _part_values(conn: Any, part_id: str) -> dict[str, Any]:
    """Stored override values for a part; locks the row for the rest of the transaction."""
    row = conn.execute(
        text("SELECT name, cat, hidden, deleted, image_hidden FROM part_overrides WHERE part_id = :p FOR UPDATE"),
        {"p": part_id},
    ).fetchone()
    if row is None:
        return {"name": None, "cat": None, "hidden": False, "deleted": False, "imageHidden": False}
    return {"name": row.name, "cat": row.cat, "hidden": row.hidden, "deleted": row.deleted, "imageHidden": row.image_hidden}


def _restore_part(conn: Any, part_id: str, fields: dict[str, Any], updated_by: str) -> dict[str, Any]:
    """Write ``fields`` back exactly (None clears a name or category). Returns the values they replaced."""
    current = _part_values(conn, part_id)
    merged = {**current, **fields}
    conn.execute(
        text(
            """
            INSERT INTO part_overrides (part_id, name, cat, hidden, deleted, image_hidden, is_new, updated_at, updated_by)
            VALUES (:p, :name, :cat, :hidden, :deleted, :image_hidden, FALSE, NOW(), :by)
            ON CONFLICT (part_id) DO UPDATE SET
                name = EXCLUDED.name,
                cat = EXCLUDED.cat,
                hidden = EXCLUDED.hidden,
                deleted = EXCLUDED.deleted,
                image_hidden = EXCLUDED.image_hidden,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by
            """
        ),
        {
            "p": part_id,
            "name": merged["name"],
            "cat": merged["cat"],
            "hidden": bool(merged["hidden"]),
            "deleted": bool(merged["deleted"]),
            "image_hidden": bool(merged["imageHidden"]),
            "by": updated_by,
        },
    )
    return {field: current[field] for field in fields}


def _category_values(conn: Any, name: str) -> dict[str, Any]:
    row = conn.execute(
        text("SELECT hidden, deleted FROM category_overrides WHERE name = :n FOR UPDATE"),
        {"n": name},
    ).fetchone()
    if row is None:
        return {"hidden": False, "deleted": False}
    return {"hidden": row.hidden, "deleted": row.deleted}


def _restore_category(conn: Any, name: str, fields: dict[str, Any], updated_by: str) -> dict[str, Any]:
    current = _category_values(conn, name)
    merged = {**current, **fields}
    conn.execute(
        text(
            """
            INSERT INTO category_overrides (name, hidden, deleted, updated_at, updated_by)
            VALUES (:n, :hidden, :deleted, NOW(), :by)
            ON CONFLICT (name) DO UPDATE SET
                hidden = EXCLUDED.hidden,
                deleted = EXCLUDED.deleted,
                updated_at = NOW(),
                updated_by = EXCLUDED.updated_by
            """
        ),
        {"n": name, "hidden": bool(merged["hidden"]), "deleted": bool(merged["deleted"]), "by": updated_by},
    )
    return {field: current[field] for field in fields}


def _content_text(conn: Any, page: str, key: str) -> str | None:
    row = conn.execute(
        text("SELECT value FROM page_content WHERE page = :p AND key = :k AND kind = 'text' FOR UPDATE"),
        {"p": page, "k": key},
    ).fetchone()
    return row.value if row else None


def _restore_content_text(conn: Any, page: str, key: str, value: str | None, updated_by: str) -> None:
    if value is None:
        conn.execute(text("DELETE FROM page_content WHERE page = :p AND key = :k AND kind = 'text'"), {"p": page, "k": key})
        return
    conn.execute(
        text(
            """
            INSERT INTO page_content (page, key, kind, value, updated_at, updated_by)
            VALUES (:p, :k, 'text', :v, NOW(), :by)
            ON CONFLICT (page, key) DO UPDATE SET
                value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
            """
        ),
        {"p": page, "k": key, "v": value, "by": updated_by},
    )


# -- admin view builders ------------------------------------------------------------


def _admin_part(part_id: str, base: dict[str, Any] | None, override: dict[str, Any] | None, snap: _Snapshot) -> dict[str, Any]:
    cat = _effective_cat(base["cat"] if base else "", override)
    item: dict[str, Any] = {
        "id": part_id,
        "name": (override and override["name"]) or (base["name"] if base else part_id),
        "cat": cat,
        "hidden": bool(override and override["hidden"]),
        "deleted": bool(override and override["deleted"]),
        "imageHidden": bool(override and override["imageHidden"]),
    }
    if part_id in snap.artwork:
        item["artworkUrl"] = f"/api/catalog-artwork/{part_id}?thumb=true"
    if override is not None or cat in snap.categories:
        # Mirrors _decorate: the public catalog then skips built-in drawings for LDraw.
        item["adminOverride"] = True
    if base and base.get("drawing"):
        # Original LDraw geometry, previewable even when the part is hidden or deleted.
        item["drawingUrl"] = f"/api/admin/parts/{part_id}/drawing"
    return item


def _admin_part_view(part_id: str) -> dict[str, Any]:
    snap = _snapshot(force=True)
    return _admin_part(part_id, _base_index().get(part_id), snap.parts.get(part_id), snap)


def _iter_parts(snap: _Snapshot) -> Iterator[tuple[str, dict[str, Any] | None, dict[str, Any] | None]]:
    base = _base_index()
    for part_id, base_part in base.items():
        yield part_id, base_part, snap.parts.get(part_id)
    for part_id, override in snap.parts.items():
        if override["isNew"] and part_id not in base:
            yield part_id, None, override


def _category_counts(snap: _Snapshot) -> dict[str, int]:
    counts: dict[str, int] = {}
    for part_id, base_part, override in _iter_parts(snap):
        if override and override["deleted"]:
            continue
        cat = _effective_cat(base_part["cat"] if base_part else "", override)
        counts[cat] = counts.get(cat, 0) + 1
    return counts


# -- artwork processing ------------------------------------------------------------


@dataclass(frozen=True)
class NormalisedArtwork:
    source_format: str
    width: int
    height: int
    screen_png: bytes
    print_jpeg: bytes
    thumb_png: bytes


def _encode_png(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def normalise_artwork(data: bytes) -> NormalisedArtwork:
    """Decode an uploaded raster and re-encode it from pixels only.

    Only PNG, JPEG and WebP are accepted, judged by the decoder rather than the
    declared content type. SVG and other formats fail to decode. Metadata is
    dropped because every output is a fresh encode. Animation keeps the first
    frame.
    """
    if not data:
        raise HTTPException(status_code=422, detail="Upload is empty")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image must be 5 MB or smaller")
    try:
        with Image.open(io.BytesIO(data)) as probe:
            source_format = probe.format or ""
            width, height = probe.size
            if source_format not in ARTWORK_FORMATS:
                raise HTTPException(status_code=415, detail="Upload a PNG, JPEG or WebP image")
            if width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise HTTPException(status_code=413, detail="Image must be 20 megapixels or smaller")
            rgba = ImageOps.exif_transpose(probe).convert("RGBA")
    except HTTPException:
        raise
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=422, detail="Could not read image") from exc

    background = Image.new("RGB", rgba.size, (255, 255, 255))
    background.paste(rgba, mask=rgba.getchannel("A"))
    print_buffer = io.BytesIO()
    background.save(print_buffer, format="JPEG", quality=92)

    thumb = rgba.copy()
    thumb.thumbnail((THUMB_PX, THUMB_PX), Image.Resampling.LANCZOS)
    return NormalisedArtwork(
        source_format=source_format,
        width=rgba.size[0],
        height=rgba.size[1],
        screen_png=_encode_png(rgba),
        print_jpeg=print_buffer.getvalue(),
        thumb_png=_encode_png(thumb),
    )


class _PrivateStore:
    """Private S3 bucket for artwork. Objects are reachable only via presigned URLs."""

    def __init__(self) -> None:
        self._client: Any = None
        self._lock = threading.Lock()

    def _s3(self) -> tuple[Any, str]:
        bucket = _env("STORAGE_BUCKET")
        if not bucket:
            raise HTTPException(status_code=503, detail="Artwork storage is not configured")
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
        client.put_object(Bucket=bucket, Key=key, Body=body, ContentType=content_type)

    def upload_file(self, key: str, path: str, content_type: str) -> None:
        client, bucket = self._s3()
        with open(path, "rb") as body:
            client.upload_fileobj(body, bucket, key, ExtraArgs={"ContentType": content_type})

    def download_file(self, key: str, path: str, max_bytes: int = ldraw_updates.MAX_ARCHIVE_BYTES) -> None:
        client, bucket = self._s3()
        response = client.get_object(Bucket=bucket, Key=key)
        if response.get("ContentLength", max_bytes + 1) > max_bytes:
            response["Body"].close()
            raise ValueError("Stored LDraw archive exceeds the permitted size")
        body = response["Body"]
        total = 0
        try:
            with open(path, "wb") as target:
                while chunk := body.read(1024 * 1024):
                    total += len(chunk)
                    if total > max_bytes:
                        raise ValueError("Stored LDraw archive exceeds the permitted size")
                    target.write(chunk)
        finally:
            body.close()

    def delete(self, key: str) -> None:
        client, bucket = self._s3()
        client.delete_object(Bucket=bucket, Key=key)

    def read(self, key: str) -> bytes:
        client, bucket = self._s3()
        stream = client.get_object(Bucket=bucket, Key=key)["Body"]
        try:
            return stream.read()
        finally:
            stream.close()

    def signed_url(self, key: str) -> str:
        client, bucket = self._s3()
        return client.generate_presigned_url(
            "get_object", Params={"Bucket": bucket, "Key": key}, ExpiresIn=SIGNED_URL_TTL
        )


_storage = _PrivateStore()


# -- bootstrap ------------------------------------------------------------------------


def bootstrap_admin(email: str) -> str:
    """Grant admin to an existing, verified account. Run manually, never on startup.

    Resolves exactly one ``neon_auth.user`` by email, requires ``emailVerified``
    so an unverified sign-up cannot claim the role, and records the grant in the
    audit log. Returns the user id.
    """
    normalised = email.strip().lower()
    if not normalised:
        raise ValueError("email is required")
    with _db().begin() as conn:
        rows = conn.execute(
            text('SELECT CAST(id AS TEXT) AS id, "emailVerified" AS verified FROM neon_auth."user" WHERE lower(email) = :e'),
            {"e": normalised},
        ).fetchall()
        if len(rows) != 1:
            raise ValueError(f"Expected exactly one account for {normalised}, found {len(rows)}")
        if not rows[0].verified:
            raise ValueError("Account email must be verified before it can be made admin")
        user_id = rows[0].id
        conn.execute(
            text(
                """
                INSERT INTO member_profiles (user_id, tier, is_admin, updated_at)
                VALUES (:u, 'free', TRUE, NOW())
                ON CONFLICT (user_id) DO UPDATE SET is_admin = TRUE, updated_at = NOW()
                """
            ),
            {"u": user_id},
        )
        _audit(conn, "bootstrap", "admin.grant", user_id, {"source": "bootstrap_admin"})
    _invalidate()
    return user_id


# -- request models ---------------------------------------------------------------------


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TierIn(_Strict):
    tier: Literal["free", "supporter"]


class PartCreateIn(_Strict):
    id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)
    cat: str = Field(min_length=1, max_length=100)


class PartPatchIn(_Strict):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    cat: str | None = Field(default=None, min_length=1, max_length=100)
    hidden: bool | None = None
    deleted: bool | None = None
    imageHidden: bool | None = None


class BulkPartsIn(_Strict):
    ids: list[str] = Field(min_length=1, max_length=500)
    action: Literal["hide", "unhide", "category"]
    cat: str | None = Field(default=None, min_length=1, max_length=100)


class CategoryPatchIn(_Strict):
    hidden: bool | None = None
    deleted: bool | None = None


class AccountIn(_Strict):
    name: str = Field(min_length=1, max_length=120)
    email: str = Field(min_length=3, max_length=254)


class SuspensionIn(_Strict):
    suspended: bool


class EmptyIn(_Strict):
    pass


class DeleteIn(_Strict):
    confirmEmail: str = Field(min_length=1, max_length=254)



class StatsPopularPartIn(_Strict):
    partId: str = Field(min_length=1, max_length=64)
    qty: int = Field(ge=0, le=2_147_483_647)
    exports: int = Field(ge=0, le=2_147_483_647)


class StatsOverrideIn(_Strict):
    window: Literal["week", "month", "year"]
    labelsExported: int = Field(ge=0, le=2_147_483_647)
    exports: int = Field(ge=0, le=2_147_483_647)
    members: int = Field(ge=0, le=2_147_483_647)
    popularParts: list[StatsPopularPartIn] = Field(default_factory=list, max_length=10)


# -- routers -------------------------------------------------------------------------------

router = APIRouter(
    prefix="/api/admin",
    dependencies=[Depends(_no_store), Depends(_origin_guard)],
)
public_router = APIRouter(prefix="/api")

# -- public export stats (About page banner) ----------------------------------------------
#
# Aggregates over member_export_events / member_export_parts. The tally is
# client-reported and starts when this feature deployed; historical exports do
# not exist. Deleted accounts already lost their events, so the total can
# decrease only through admin deletion, never by normal site use.

STAT_RANGES: dict[str, str] = {"week": "7 days", "month": "30 days", "year": "365 days"}
STAT_TOP = 10
STATS_TTL = 15.0

_stats_lock = threading.Lock()
_stats_cache: dict[str, tuple[float, dict[str, Any]]] = {}

# -- editable page content ---------------------------------------------------------------
#
# Whitelisted plain-text strings and uploaded images only. No HTML: React renders
# values as text nodes, so an edit can never inject markup or script. Images are
# re-encoded PNG/JPEG/WebP stored in the private bucket and served inline from
# this origin, so a page image can never be an arbitrary remote URL.

CONTENT_PAGES: dict[str, dict[str, dict[str, Any]]] = {
    "about": {
        "intro": {"kind": "text", "max": 600},
        "art": {"kind": "image", "alt": "Animated Brick Label Studio logo"},
        "creatorIntro": {"kind": "text", "max": 2000},
        "creatorPhoto": {"kind": "image", "alt": "Joe, the creator of Brick Label Studio"},
        "sortingPhoto": {"kind": "image", "alt": "Sorting drawers for a LEGO parts collection"},
        "supportArt": {"kind": "image", "alt": "Illustration supporting the Studio Tip Jar"},
        "sortingText": {"kind": "text", "max": 2000},
        "feedback": {"kind": "text", "max": 600},
        "basicsStep1": {"kind": "text", "max": 300},
        "basicsStep2": {"kind": "text", "max": 300},
        "basicsStep3": {"kind": "text", "max": 300},
        "basicsStep4": {"kind": "text", "max": 300},
        "basicsStep5": {"kind": "text", "max": 300},
        "basicsNote": {"kind": "text", "max": 600},
        "tuneIntro": {"kind": "text", "max": 600},
        "tuneBullet1": {"kind": "text", "max": 300},
        "tuneBullet2": {"kind": "text", "max": 300},
        "tuneBullet3": {"kind": "text", "max": 300},
        "tuneBullet4": {"kind": "text", "max": 300},
        "tuneBullet5": {"kind": "text", "max": 300},
        "tuneBullet6": {"kind": "text", "max": 300},
        "tuneOutro": {"kind": "text", "max": 600},
        "signupIntro": {"kind": "text", "max": 600},
        "memberBenefit1": {"kind": "text", "max": 300},
        "memberBenefit2": {"kind": "text", "max": 300},
        "memberBenefit3": {"kind": "text", "max": 300},
        "kudosLego": {"kind": "text", "max": 600},
        "kudosBrickArchitect": {"kind": "text", "max": 600},
        "kudosRebrickable": {"kind": "text", "max": 600},
        "kudosLdraw": {"kind": "text", "max": 600},
        "disclaimer": {"kind": "text", "max": 2000},
        "supportP1": {"kind": "text", "max": 1000},
        "supportP2": {"kind": "text", "max": 1000},
    },
    "privacy": {
        "shortVersionHeading": {"kind": "text", "max": 120},
        "shortVersionP1": {"kind": "text", "max": 1000},
        "artworkHeading": {"kind": "text", "max": 160},
        "artworkLocalProcessing": {"kind": "text", "max": 1000},
        "artworkSavedPreferences": {"kind": "text", "max": 1000},
        "donationsHeading": {"kind": "text", "max": 160},
        "donationsPayment": {"kind": "text", "max": 1000},
        "donationsWall": {"kind": "text", "max": 1000},
        "analyticsHeading": {"kind": "text", "max": 160},
        "analyticsMetrics": {"kind": "text", "max": 1000},
        "analyticsCookies": {"kind": "text", "max": 500},
        "thirdPartyHeading": {"kind": "text", "max": 160},
        "thirdPartySources": {"kind": "text", "max": 1000},
        "thirdPartyLinks": {"kind": "text", "max": 1000},
        "contactHeading": {"kind": "text", "max": 160},
        "contactP1": {"kind": "text", "max": 600},
        "privacyHeroEyebrow": {"kind": "text", "max": 100},
        "privacyHeroTitle": {"kind": "text", "max": 160},
        "privacyHeroAccent": {"kind": "text", "max": 120},
        "privacyHeroDescription": {"kind": "text", "max": 500},
    },
    "shop": {
        "intro": {"kind": "text", "max": 500},
        "productCta": {"kind": "text", "max": 120},
        "categoryLabelingTitle": {"kind": "text", "max": 160},
        "categoryLabelingDescription": {"kind": "text", "max": 500},
        "categoryStorageTitle": {"kind": "text", "max": 160},
        "categoryStorageDescription": {"kind": "text", "max": 500},
        "categoryPrintingTitle": {"kind": "text", "max": 160},
        "categoryPrintingDescription": {"kind": "text", "max": 500},
        "affiliateTitle": {"kind": "text", "max": 160},
        "affiliateDisclosure": {"kind": "text", "max": 1000},
        "questions": {"kind": "text", "max": 300},
        "itemArkoMillsName": {"kind": "text", "max": 160},
        "itemArkoMillsBlurb": {"kind": "text", "max": 500},
        "itemBrotherPtouchName": {"kind": "text", "max": 160},
        "itemBrotherPtouchBlurb": {"kind": "text", "max": 500},
        "itemPolyBagsName": {"kind": "text", "max": 160},
        "itemPolyBagsBlurb": {"kind": "text", "max": 500},
        "itemLabelSleevesName": {"kind": "text", "max": 160},
        "itemLabelSleevesBlurb": {"kind": "text", "max": 500},
        "itemCardstockName": {"kind": "text", "max": 160},
        "itemCardstockBlurb": {"kind": "text", "max": 500},
        "itemSortingTraysName": {"kind": "text", "max": 160},
        "itemSortingTraysBlurb": {"kind": "text", "max": 500},
        "itemDrawerOrganizersName": {"kind": "text", "max": 160},
        "itemDrawerOrganizersBlurb": {"kind": "text", "max": 500},
        "itemPickingToolsName": {"kind": "text", "max": 160},
        "itemPickingToolsBlurb": {"kind": "text", "max": 500},
        "itemTzeTapeName": {"kind": "text", "max": 160},
        "itemTzeTapeBlurb": {"kind": "text", "max": 500},
        "itemAverySheetsName": {"kind": "text", "max": 160},
        "itemAverySheetsBlurb": {"kind": "text", "max": 500},
    },
    "header": {
        "logo": {"kind": "image", "alt": "Brick Label Studio"},
    },
}
CONTENT_TEXT_LIMIT = 2000
CONTENT_IMAGE_BYTES = 5 * 1024 * 1024

_content_lock = threading.Lock()
_content_cache: dict[str, tuple[float, dict[str, str]]] = {}
CONTENT_TTL = 5.0


def _content_keys(page: str) -> dict[str, dict[str, Any]] | None:
    return CONTENT_PAGES.get(page)


def _load_content(page: str) -> dict[str, str]:
    """Editable values for one page as ``{key: value}``; text in value, image as ``image:<key>``."""
    rows: list[Any] = []
    try:
        with _db().connect() as conn:
            rows = conn.execute(
                text("SELECT key, kind, value, image_key FROM page_content WHERE page = :p"),
                {"p": page},
            ).fetchall()
    except (SQLAlchemyError, OSError):
        raise HTTPException(status_code=503, detail="Page content is temporarily unavailable") from None
    values: dict[str, str] = {}
    for row in rows:
        if row.kind == "image" and row.image_key:
            values[row.key] = f"image:{row.image_key}"
        elif row.kind == "text":
            values[row.key] = row.value
    return values


def page_content(page: str) -> dict[str, str]:
    """Public override values for a page, cached a few seconds."""
    now = time.monotonic()
    with _content_lock:
        cached = _content_cache.get(page)
        if cached is not None and now - cached[0] < CONTENT_TTL:
            return cached[1]
    values = _load_content(page)
    with _content_lock:
        _content_cache[page] = (now, values)
    return values


def _invalidate_content(page: str | None = None) -> None:
    with _content_lock:
        if page is None:
            _content_cache.clear()
        else:
            _content_cache.pop(page, None)


class ContentTextIn(_Strict):
    value: str = Field(min_length=1, max_length=CONTENT_TEXT_LIMIT)


@router.get("/content/{page}")
def list_content(page: str, actor: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    """Editable keys with their current overrides for the admin editor."""
    spec = _content_keys(page)
    if spec is None:
        raise HTTPException(status_code=404, detail="Unknown page")
    values = page_content(page)
    items: list[dict[str, Any]] = []
    for key, rule in spec.items():
        raw = values.get(key, "")
        item: dict[str, Any] = {"key": key, "kind": rule["kind"]}
        if rule["kind"] == "text":
            item["value"] = raw
        else:
            item["url"] = f"/api/page-content/{page}/{key}" if raw.startswith("image:") else ""
            item["alt"] = rule.get("alt", "")
        items.append(item)
    return {"page": page, "items": items}


@router.put("/content/{page}/{key}")
def set_content_text(
    page: str,
    key: str,
    body: ContentTextIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    spec = _content_keys(page)
    rule = spec.get(key) if spec else None
    if not rule or rule["kind"] != "text":
        raise HTTPException(status_code=404, detail="Unknown content key")
    value = body.value.strip()
    if not value:
        raise HTTPException(status_code=422, detail="Text is required")
    if len(value) > rule["max"]:
        raise HTTPException(status_code=422, detail=f"Text must be {rule['max']} characters or fewer")
    with _db().begin() as conn:
        previous = _content_text(conn, page, key)
        conn.execute(
            text(
                """
                INSERT INTO page_content (page, key, kind, value, updated_at, updated_by)
                VALUES (:p, :k, 'text', :v, NOW(), :by)
                ON CONFLICT (page, key) DO UPDATE SET
                    value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
                """
            ),
            {"p": page, "k": key, "v": value, "by": actor["id"]},
        )
        _audit(
            conn,
            actor["id"],
            "content.text",
            f"{page}/{key}",
            {"length": len(value), "before": {"value": previous}},
        )
    _invalidate_content(page)
    return {"page": page, "key": key, "kind": "text", "value": value}


@router.put("/content/{page}/{key}/image")
def set_content_image(
    page: str,
    key: str,
    file: UploadFile = File(...),
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    spec = _content_keys(page)
    rule = spec.get(key) if spec else None
    if not rule or rule["kind"] != "image":
        raise HTTPException(status_code=404, detail="Unknown content key")
    data = file.file.read(CONTENT_IMAGE_BYTES + 1)
    artwork = normalise_artwork(data)
    image_key = f"page-content/{page}/{key}/{uuid.uuid4().hex}.png"
    # Upload first: a failed upload must not leave a row pointing at a missing object.
    _storage.put(image_key, artwork.screen_png, "image/png")
    try:
        with _db().begin() as conn:
            old = conn.execute(
                text("SELECT image_key FROM page_content WHERE page = :p AND key = :k"),
                {"p": page, "k": key},
            ).fetchone()
            previous = old.image_key if old else None
            conn.execute(
                text(
                    """
                    INSERT INTO page_content (page, key, kind, value, image_key, alt, updated_at, updated_by)
                    VALUES (:p, :k, 'image', '', :ik, :alt, NOW(), :by)
                    ON CONFLICT (page, key) DO UPDATE SET
                        kind = 'image', image_key = EXCLUDED.image_key, alt = EXCLUDED.alt,
                        updated_at = NOW(), updated_by = EXCLUDED.updated_by
                    """
                ),
                {"p": page, "k": key, "ik": image_key, "alt": rule.get("alt", ""), "by": actor["id"]},
            )
            _audit(conn, actor["id"], "content.image", f"{page}/{key}", {"image": image_key.rsplit("/", 1)[-1]})
    except BaseException:
        # The row kept the previous image, so this upload is now an orphan.
        try:
            _storage.delete(image_key)
        except Exception:  # noqa: BLE001 - cleanup failure must not mask the error
            _log.exception("could not remove orphaned page image %s", image_key)
        raise
    if previous and previous != image_key:
        try:
            _storage.delete(previous)
        except Exception:  # noqa: BLE001 - a stale image must not fail the request
            _log.exception("could not remove replaced page image %s", previous)
    _invalidate_content(page)
    return {"page": page, "key": key, "kind": "image", "url": f"/api/page-content/{page}/{key}"}


@router.delete("/content/{page}/{key}")
def reset_content(
    page: str,
    key: str,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Remove an override so the page falls back to its built-in content."""
    spec = _content_keys(page)
    if spec is None or key not in spec:
        raise HTTPException(status_code=404, detail="Unknown content key")
    with _db().begin() as conn:
        row = conn.execute(
            text("DELETE FROM page_content WHERE page = :p AND key = :k RETURNING image_key"),
            {"p": page, "k": key},
        ).fetchone()
        _audit(conn, actor["id"], "content.reset", f"{page}/{key}", {})
    if row and row.image_key:
        try:
            _storage.delete(row.image_key)
        except Exception:  # noqa: BLE001
            _log.exception("could not remove reset page image %s", row.image_key)
    _invalidate_content(page)
    return {"page": page, "key": key, "reset": True}


def _public_content_cors_headers(request: Request) -> dict[str, str]:
    """Allow read-only content fetches from explicitly trusted frontend origins."""
    headers = {"Vary": "Origin"}
    origin_header = request.headers.get("origin", "")
    origin = _origin_of(origin_header) if origin_header else None
    if not origin:
        return headers

    allowed = set(ADMIN_SITE_ORIGINS)
    allowed.update(
        parsed
        for candidate in os.environ.get("PAGE_CONTENT_ALLOWED_ORIGINS", "").split(",")
        if (parsed := _origin_of(candidate))
    )
    custom_domain = os.environ.get("WORKSHOP_CUSTOM_DOMAIN", "").strip().lower()
    if custom_domain:
        allowed.add(f"https://{custom_domain}")
    if origin in allowed:
        headers["Access-Control-Allow-Origin"] = origin
    return headers


def _public_content_preflight(request: Request) -> Response:
    headers = _public_content_cors_headers(request)
    if "Access-Control-Allow-Origin" not in headers:
        raise HTTPException(status_code=403, detail="Origin is not allowed")
    headers.update({"Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Accept"})
    return Response(status_code=204, headers=headers)


@public_router.options("/page-content/{page}")
@public_router.options("/page-content/{page}/{key}")
def public_content_preflight(request: Request, page: str, key: str | None = None) -> Response:
    del page, key
    return _public_content_preflight(request)


@public_router.get("/page-content/{page}")
def get_public_content(request: Request, page: str) -> Response:
    """Current overrides for a page, visible to everyone: edits apply site-wide."""
    if _content_keys(page) is None:
        raise HTTPException(status_code=404, detail="Unknown page")
    try:
        values = page_content(page)
    except HTTPException:
        raise
    items: list[dict[str, Any]] = []
    for key, rule in _content_keys(page).items():  # type: ignore[union-attr]
        raw = values.get(key, "")
        if rule["kind"] == "text":
            if raw:
                items.append({"key": key, "kind": "text", "value": raw})
        elif raw.startswith("image:"):
            items.append({"key": key, "kind": "image", "url": f"/api/page-content/{page}/{key}"})
    return JSONResponse({"page": page, "items": items}, headers=_public_content_cors_headers(request))


@public_router.get("/page-content/{page}/{key}")
def get_content_image(request: Request, page: str, key: str) -> Response:
    """Serve an uploaded page image inline. Public: About/header imagery is site chrome."""
    spec = _content_keys(page)
    if spec is None or key not in spec or spec[key]["kind"] != "image":
        raise HTTPException(status_code=404, detail="Unknown content key")
    values = page_content(page)
    raw = values.get(key, "")
    if not raw.startswith("image:"):
        raise HTTPException(status_code=404, detail="No uploaded image for this key")
    image_key = raw.split(":", 1)[1]
    try:
        data = _storage.read(image_key)
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001 - missing or unreachable object renders as 404
        raise HTTPException(status_code=404, detail="Image is not available") from None
    headers = {"Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff"}
    headers.update(_public_content_cors_headers(request))
    return Response(content=data, media_type="image/png", headers=headers)


def _stat_since(days: str) -> str:
    """SQL interval filter: events created within the window, timezone-aware."""
    return f"created_at > NOW() - INTERVAL '{days}'"


def _invalidate_stats() -> None:
    with _stats_lock:
        _stats_cache.clear()


def _popular_parts(since_sql: str) -> list[dict[str, Any]]:
    """Top catalog parts by exported quantity within a window.

    Joins the authoritative catalog index for names/categories; parts the
    catalog no longer lists (or admin-removed ids) keep counting but render
    as their raw id, never as a name the client invented.
    """
    base = _base_index()
    try:
        snap = _snapshot()
    except HTTPException:
        snap = _EMPTY  # overlay unavailable: parts still rank, without admin renaming
    with _db().connect() as conn:
        rows = conn.execute(
            text(
                f"""
                SELECT p.part_id AS part_id, SUM(p.qty)::BIGINT AS qty, COUNT(DISTINCT p.event_id)::BIGINT AS exports
                FROM member_export_parts p
                JOIN member_export_events e ON e.user_id = p.user_id AND e.event_id = p.event_id
                WHERE e.{since_sql}
                GROUP BY p.part_id
                ORDER BY qty DESC, part_id
                LIMIT :limit
                """
            ),
            {"limit": STAT_TOP},
        ).fetchall()
    parts: list[dict[str, Any]] = []
    for row in rows:
        part_id = str(row.part_id)
        base_row = base.get(part_id)
        override = snap.parts.get(part_id)
        if override and override["deleted"]:
            continue  # admin-removed parts drop out of the public list
        name = (override and override["name"]) or (base_row["name"] if base_row else None)
        cat = _effective_cat(base_row["cat"] if base_row else "", override)
        parts.append(
            {
                "partId": part_id,
                "name": name or part_id,
                "cat": cat or "Parts",
                "qty": int(row.qty),
                "exports": int(row.exports),
            }
        )
    return parts


def _export_stats(window: str) -> dict[str, Any]:
    since_sql = _stat_since(STAT_RANGES[window])
    with _db().connect() as conn:
        totals = conn.execute(
            text(
                f"""
                SELECT COALESCE(SUM(e.label_count), 0)::BIGINT AS labels,
                       COUNT(*)::BIGINT AS exports,
                       COUNT(DISTINCT e.user_id)::BIGINT AS members
                FROM member_export_events e
                WHERE e.{since_sql}
                """
            ),
            {},
        ).fetchone()
        override = conn.execute(
            text('SELECT labels_exported, exports, members, popular_parts FROM stats_overrides WHERE "window" = :w'),
            {"w": window},
        ).fetchone()
    parts = _popular_parts(since_sql)
    result: dict[str, Any] = {
        "window": window,
        "labelsExported": int(totals.labels),
        "exports": int(totals.exports),
        "members": int(totals.members),
        "popularParts": parts,
        "edited": False,
    }
    if override:
        result.update({
            "labelsExported": int(override.labels_exported),
            "exports": int(override.exports),
            "members": int(override.members),
            "edited": True,
        })
        popular_overrides = override.popular_parts or {}
        for part in result["popularParts"]:
            values = popular_overrides.get(part["partId"])
            if isinstance(values, dict):
                part["qty"] = int(values.get("qty", part["qty"]))
                part["exports"] = int(values.get("exports", part["exports"]))

    return result


def _validate_popular_stats(rows: list[StatsPopularPartIn]) -> dict[str, dict[str, int]]:
    result: dict[str, dict[str, int]] = {}
    for row in rows:
        if row.partId in result:
            raise HTTPException(status_code=422, detail="Popular part ids must be unique")
        result[row.partId] = {"qty": row.qty, "exports": row.exports}
    return result


@router.put("/stats/exports")
def update_stats_override(body: StatsOverrideIn, request: Request, member: dict[str, Any] = Depends(require_admin_write)) -> dict[str, Any]:
    """Set the displayed aggregates and popular-part counts for one range."""
    popular = _validate_popular_stats(body.popularParts)
    with _db().begin() as conn:
        previous = conn.execute(
            text('SELECT labels_exported, exports, members, popular_parts FROM stats_overrides WHERE "window" = :w FOR UPDATE'),
            {"w": body.window},
        ).fetchone()
        before = None if not previous else {
            "labelsExported": int(previous.labels_exported),
            "exports": int(previous.exports),
            "members": int(previous.members),
            "popularParts": previous.popular_parts or {},
        }
        after = {
            "labelsExported": body.labelsExported,
            "exports": body.exports,
            "members": body.members,
            "popularParts": popular,
        }
        conn.execute(
            text(
                'INSERT INTO stats_overrides ("window", labels_exported, exports, members, popular_parts, updated_at, updated_by) '
                "VALUES (:w, :l, :e, :m, CAST(:p AS JSONB), NOW(), :by) "
                'ON CONFLICT ("window") DO UPDATE SET labels_exported = :l, exports = :e, members = :m, '
                "popular_parts = CAST(:p AS JSONB), updated_at = NOW(), updated_by = :by"
            ),
            {"w": body.window, "l": body.labelsExported, "e": body.exports, "m": body.members,
             "p": json.dumps(popular, separators=(",", ":")), "by": member["id"]},
        )
        _audit(conn, member["id"], "stats.edit", body.window, {"before": before, "after": after})
    _invalidate_stats()
    return {"ok": True}


@router.delete("/stats/exports")
def reset_export_stats(request: Request, member: dict[str, Any] = Depends(require_admin_write)) -> dict[str, int]:
    """Permanently clear recorded export telemetry and display overrides."""
    with _db().begin() as conn:
        parts = conn.execute(text("DELETE FROM member_export_parts"), {}).rowcount or 0
        events = conn.execute(text("DELETE FROM member_export_events"), {}).rowcount or 0
        conn.execute(text("DELETE FROM stats_overrides"), {})
        _audit(conn, member["id"], "stats.reset", "all", {"events": events, "partLines": parts})
    _invalidate_stats()
    return {"ok": 1, "eventsDeleted": events, "partLinesDeleted": parts}


@router.delete("/stats/exports/{window}")
def clear_stats_override(
    window: Literal["week", "month", "year"],
    request: Request,
    member: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, bool]:
    """Discard one range's manual values and return to recorded telemetry."""
    with _db().begin() as conn:
        previous = conn.execute(
            text('SELECT labels_exported FROM stats_overrides WHERE "window" = :w FOR UPDATE'),
            {"w": window},
        ).fetchone()
        conn.execute(text('DELETE FROM stats_overrides WHERE "window" = :w'), {"w": window})
        _audit(conn, member["id"], "stats.edit.reset", window, {"hadOverride": bool(previous)})
    _invalidate_stats()
    return {"ok": True}


@public_router.get("/stats/exports")
def export_stats(request: Request, window: str = Query("week", pattern="^(week|month|year)$")) -> dict[str, Any]:
    """Running export tally and popular parts, safe for anonymous display."""
    if not accounts_configured():
        return {
            "window": window,
            "labelsExported": 0,
            "exports": 0,
            "members": 0,
            "popularParts": [],
            "available": False,
        }
    now = time.monotonic()
    with _stats_lock:
        cached = _stats_cache.get(window)
        if cached is not None and now - cached[0] < STATS_TTL:
            body = dict(cached[1])
            body["available"] = True
            return body
    try:
        stats = _export_stats(window)
    except (SQLAlchemyError, OSError, HTTPException):
        # Stats are decoration on the About page; the page must render without them.
        raise HTTPException(status_code=503, detail="Usage statistics are temporarily unavailable") from None
    with _stats_lock:
        _stats_cache[window] = (now, stats)
    body = dict(stats)
    body["available"] = True
    return body


@router.get("/users")
def list_users(
    actor: dict[str, Any] = Depends(require_admin),
    q: str = Query("", max_length=100),
    page: int = Query(1, ge=1, le=10_000),
) -> dict[str, Any]:
    pattern = _like(q.strip())
    where = """
        WHERE u.email ILIKE :pat ESCAPE '!' OR u.name ILIKE :pat ESCAPE '!'
    """
    with _db().connect() as conn:
        total = conn.execute(
            text(f'SELECT COUNT(*) FROM neon_auth."user" u {where}'), {"pat": pattern}
        ).scalar_one()
        rows = conn.execute(
            text(
                f"""
                SELECT CAST(u.id AS TEXT) AS id, u.name, u.email,
                       u."createdAt" AS created_at, u."emailVerified" AS email_verified,
                       (SELECT MAX(s."createdAt") FROM neon_auth.session s WHERE s."userId" = u.id) AS last_sign_in_at,
                       COALESCE(p.tier, 'free') AS tier, COALESCE(p.is_admin, FALSE) AS is_admin,
                       COALESCE(p.suspended, FALSE) AS suspended,
                       x.labels AS labels_exported, x.exports AS export_count, x.last_at AS last_export_at
                FROM neon_auth."user" u
                LEFT JOIN member_profiles p ON p.user_id = CAST(u.id AS TEXT)
                LEFT JOIN LATERAL (
                    SELECT COALESCE(SUM(e.label_count), 0)::BIGINT AS labels, COUNT(*)::BIGINT AS exports,
                           MAX(e.created_at) AS last_at
                    FROM member_export_events e WHERE e.user_id = CAST(u.id AS TEXT)
                ) x ON TRUE
                {where}
                ORDER BY u."createdAt" DESC NULLS LAST, u.id
                LIMIT :limit OFFSET :offset
                """
            ),
            {"pat": pattern, "limit": PAGE_SIZE, "offset": (page - 1) * PAGE_SIZE},
        ).fetchall()
    users = [
        {
            "id": row.id,
            "name": row.name or "",
            "email": row.email or "",
            "createdAt": _ts(row.created_at),
            "emailVerified": bool(row.email_verified),
            "lastSignInAt": _ts(row.last_sign_in_at),
            "tier": row.tier,
            "admin": bool(row.is_admin),
            "suspended": bool(row.suspended),
            "labelsExported": int(row.labels_exported or 0),
            "exportCount": int(row.export_count or 0),
            "lastExportAt": _ts(row.last_export_at),
        }
        for row in rows
    ]
    return {"users": users, "total": total, "page": page}


@router.patch("/users/{user_id}")
def set_user_tier(
    user_id: str,
    body: TierIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    if not user_id or len(user_id) > 128:
        raise HTTPException(status_code=404, detail="User not found")
    with _db().begin() as conn:
        exists = conn.execute(
            text('SELECT 1 FROM neon_auth."user" WHERE CAST(id AS TEXT) = :u'), {"u": user_id}
        ).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="User not found")
        conn.execute(
            text(
                """
                INSERT INTO member_profiles (user_id, tier, is_admin, updated_at)
                VALUES (:u, :t, FALSE, NOW())
                ON CONFLICT (user_id) DO UPDATE SET tier = EXCLUDED.tier, updated_at = NOW()
                """
            ),
            {"u": user_id, "t": body.tier},
        )
        is_admin = conn.execute(
            text("SELECT is_admin FROM member_profiles WHERE user_id = :u"), {"u": user_id}
        ).scalar_one()
        _audit(conn, actor["id"], "user.tier", user_id, {"tier": body.tier})
    return {"id": user_id, "tier": body.tier, "admin": bool(is_admin)}


# -- member management ------------------------------------------------------------------
#
# Account fields, sessions and deletion go through Neon Auth's Better Auth admin
# endpoints using the caller's own session cookie; Neon decides whether that user
# holds the Neon Auth admin role. App-owned data (suspension, usage, saved state)
# lives in this database. Admins cannot act on their own account or any other
# app-admin account, so no one can lock the last admin out.

EMAIL_PATTERN = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DELETE_CLEANUP = (
    "DELETE FROM member_label_sets WHERE user_id = :u",
    "DELETE FROM member_label_defaults WHERE user_id = :u",
    "DELETE FROM member_state WHERE user_id = :u",
    "DELETE FROM member_parts WHERE user_id = :u",
    "DELETE FROM member_export_events WHERE user_id = :u",
    "DELETE FROM member_profiles WHERE user_id = :u",
    "DELETE FROM member_deletions WHERE user_id = :u",
)


class SubmissionCleanupError(Exception):
    """A member's private part-submission image could not be removed from storage."""


def _purge_submissions(conn: Any, user_id: str) -> None:
    """Delete a member's private submission images, then their rows, inside the caller's transaction.

    Every object is removed before any row is deleted; a storage failure raises and
    rolls the transaction back, so a retry still finds the keys (deleting a missing
    object succeeds). Approved submissions were copied into catalog artwork, so their
    private originals are not referenced elsewhere.
    """
    rows = conn.execute(
        text("SELECT image_key FROM part_submissions WHERE submitter_id = :u FOR UPDATE"), {"u": user_id}
    ).fetchall()
    for row in rows:
        if row.image_key:
            try:
                _storage.delete(row.image_key)
            except Exception as exc:
                raise SubmissionCleanupError(type(exc).__name__) from exc
    conn.execute(text("DELETE FROM part_submissions WHERE submitter_id = :u"), {"u": user_id})


def _clean_email(value: str) -> str:
    normalised = value.strip().lower()
    if len(normalised) > 254 or not EMAIL_PATTERN.match(normalised):
        raise HTTPException(status_code=422, detail="Enter a valid email address")
    return normalised


def _user_key(user_id: str) -> str:
    if not user_id or len(user_id) > 128:
        raise HTTPException(status_code=404, detail="User not found")
    return user_id


def _require_target(conn: Any, user_id: str) -> Any:
    row = conn.execute(
        text(
            """
            SELECT CAST(u.id AS TEXT) AS id, u.name, u.email, u."emailVerified" AS email_verified
            FROM neon_auth."user" u WHERE CAST(u.id AS TEXT) = :u
            """
        ),
        {"u": user_id},
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="User not found")
    return row


def _neon_user_row(conn: Any, user_id: str) -> Any:
    """The Neon Auth account row, or None. The only place the delete flow reads sign-in state."""
    return conn.execute(
        text('SELECT CAST(u.id AS TEXT) AS id, u.email FROM neon_auth."user" u WHERE CAST(u.id AS TEXT) = :u'),
        {"u": user_id},
    ).fetchone()


def _guard_target(conn: Any, actor_id: str, user_id: str) -> None:
    """Refuse changes to the acting admin or to any other app admin."""
    if user_id == actor_id:
        raise HTTPException(status_code=403, detail="You cannot change your own account from the admin console")
    is_admin = conn.execute(
        text("SELECT is_admin FROM member_profiles WHERE user_id = :u"), {"u": user_id}
    ).scalar()
    if is_admin:
        raise HTTPException(status_code=403, detail="Admin accounts cannot be changed from the admin console")


@router.put("/users/{user_id}/account")
def update_user_account(
    user_id: str,
    body: AccountIn,
    request: Request,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Change name and/or email. An email change also marks the address unverified.

    The name and email change is one upstream call; it is not transactional with
    the audit row written afterwards.
    """
    _user_key(user_id)
    name = _clean_text(body.name, "Name")
    if len(name) > 120:
        raise HTTPException(status_code=422, detail="Name must be 120 characters or fewer")
    email = _clean_email(body.email)
    with _db().begin() as conn:
        target = _require_target(conn, user_id)
        _guard_target(conn, actor["id"], user_id)
    changed = email != (target.email or "").lower()
    data: dict[str, Any] = {"name": name}
    if changed:
        data["email"] = email
        data["emailVerified"] = False
    resp = neon_auth_admin_call(request, "admin/update-user", {"userId": user_id, "data": data})
    neon_auth_result(resp, "admin/update-user")
    # Neon reporting success is not proof: read the managed row back before recording anything.
    with _db().connect() as conn:
        stored = _require_target(conn, user_id)
    applied = stored.name == name and (
        not changed or (stored.email == email and not stored.email_verified)
    )
    if not applied:
        _log.error("Neon Auth reported success for account %s but the change is not visible", user_id)
        raise HTTPException(
            status_code=502,
            detail="Neon Auth reported success, but the account still shows the old values. Nothing was recorded; check the account in the Neon console and try again.",
        )
    with _db().begin() as conn:
        _audit(conn, actor["id"], "user.account", user_id, {"fields": sorted(data)})
    return {
        "id": user_id,
        "name": stored.name,
        "email": stored.email,
        "emailVerified": bool(stored.email_verified),
    }


@router.post("/users/{user_id}/verification-email")
def resend_verification_email(
    user_id: str,
    body: EmptyIn,
    request: Request,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Send a fresh email-verification code to the account's own address."""
    _user_key(user_id)
    with _db().connect() as conn:
        target = _require_target(conn, user_id)
    if not target.email:
        raise HTTPException(status_code=422, detail="This account has no email address")
    path = "email-otp/send-verification-otp"
    resp = neon_auth_admin_call(request, path, {"email": target.email, "type": "email-verification"})
    neon_auth_result(resp, path)
    with _db().begin() as conn:
        _audit(conn, actor["id"], "user.verification_email", user_id, {})
    return {"id": user_id, "sent": True}


@router.post("/users/{user_id}/revoke-sessions")
def revoke_user_sessions(
    user_id: str,
    body: EmptyIn,
    request: Request,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    _user_key(user_id)
    with _db().begin() as conn:
        _require_target(conn, user_id)
        _guard_target(conn, actor["id"], user_id)
    resp = neon_auth_admin_call(request, "admin/revoke-user-sessions", {"userId": user_id})
    neon_auth_result(resp, "admin/revoke-user-sessions")
    with _db().begin() as conn:
        _audit(conn, actor["id"], "user.revoke_sessions", user_id, {})
    return {"id": user_id, "revoked": True}


@router.post("/users/{user_id}/suspension")
def set_user_suspension(
    user_id: str,
    body: SuspensionIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Reversible app-level suspension, enforced on every request by require_member."""
    _user_key(user_id)
    with _db().begin() as conn:
        _require_target(conn, user_id)
        _guard_target(conn, actor["id"], user_id)
        conn.execute(
            text(
                """
                INSERT INTO member_profiles (user_id, suspended, updated_at)
                VALUES (:u, :s, NOW())
                ON CONFLICT (user_id) DO UPDATE SET suspended = EXCLUDED.suspended, updated_at = NOW()
                """
            ),
            {"u": user_id, "s": body.suspended},
        )
        _audit(conn, actor["id"], "user.suspension", user_id, {"suspended": body.suspended})
    return {"id": user_id, "suspended": body.suspended}


@router.delete("/users/{user_id}")
def delete_user_account(
    user_id: str,
    body: DeleteIn,
    request: Request,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Permanently delete an account: Neon Auth first, then saved data.

    Ordering keeps this recoverable. A ``member_deletions`` marker is written
    before the upstream call. Local data is removed only after Neon confirms the
    removal (or the managed row shows the account already gone after a 404). A
    refusal clears the marker and leaves everything in place. A 404 while the
    account still exists is ambiguous (missing endpoint), so the marker is kept
    and the caller is told to remove the account upstream. An unknown outcome
    (5xx or network failure) keeps the marker so a retry can finish safely. If the
    local cleanup fails after Neon removed the account, the marker remains and a
    retry completes it.
    """
    _user_key(user_id)
    with _db().begin() as conn:
        target = _neon_user_row(conn, user_id)
        pending = conn.execute(
            text("SELECT email FROM member_deletions WHERE user_id = :u"), {"u": user_id}
        ).fetchone()
        if target is None and pending is None:
            raise HTTPException(status_code=404, detail="User not found")
        _guard_target(conn, actor["id"], user_id)
    email = target.email if target is not None else pending.email
    if body.confirmEmail != (email or ""):
        raise HTTPException(status_code=422, detail="Type the account's email address exactly to confirm")
    with _db().begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO member_deletions (user_id, email, requested_by)
                VALUES (:u, :e, :a) ON CONFLICT (user_id) DO NOTHING
                """
            ),
            {"u": user_id, "e": email or "", "a": actor["id"]},
        )
    if target is not None:
        try:
            resp = neon_auth_admin_call(request, "admin/remove-user", {"userId": user_id})
        except HTTPException as exc:
            raise HTTPException(
                status_code=502,
                detail="Neon Auth did not confirm the deletion. Nothing was removed locally; retry to finish.",
            ) from exc
        if resp.status_code >= 500:
            raise HTTPException(
                status_code=502,
                detail="Neon Auth did not confirm the deletion. Nothing was removed locally; retry to finish.",
            )
        if resp.status_code == 404:
            # Ambiguous: the account is already gone, or this Neon Auth build has no remove endpoint.
            # Only the managed row tells them apart. The marker stays in both branches.
            with _db().connect() as conn:
                still_there = _neon_user_row(conn, user_id) is not None
            if still_there:
                raise HTTPException(
                    status_code=502,
                    detail=(
                        "Neon Auth could not remove this account (its removal endpoint returned 404). "
                        "Nothing was removed locally. Remove the account in the Neon console, then retry."
                    ),
                )
        elif not resp.is_success:
            # Definitively refused: nothing changed upstream, so drop the marker.
            with _db().begin() as conn:
                conn.execute(text("DELETE FROM member_deletions WHERE user_id = :u"), {"u": user_id})
            neon_auth_result(resp, "admin/remove-user")
    try:
        member_artwork.ensure_schema()
        with _db().begin() as conn:
            # Synced artwork files first: a storage failure rolls everything back so a retry finds the keys.
            member_artwork.purge_member(conn, user_id)
            _purge_submissions(conn, user_id)
            for statement in DELETE_CLEANUP:
                conn.execute(text(statement), {"u": user_id})
            _audit(conn, actor["id"], "user.delete", user_id, {"localCleanup": "complete"})
    except (SQLAlchemyError, member_artwork.StorageError, SubmissionCleanupError):
        _log.error("Local cleanup pending after deleting account %s; retry the delete", user_id)
        raise HTTPException(
            status_code=503,
            detail="The account was removed from sign-in, but its saved data is still pending cleanup. Retry the delete to finish.",
        ) from None
    return {"id": user_id, "deleted": True}


def _lacks_artwork(
    part_id: str,
    base: dict[str, Any] | None,
    override: dict[str, Any] | None,
    snap: _Snapshot,
    starters: frozenset[str],
) -> bool:
    """True when no artwork shows for the part: no upload, no LDraw drawing, not a built-in starter."""
    if part_id in snap.artwork or (override and override["imageHidden"]):
        return False
    return not ((base and base.get("drawing")) or part_id in starters)


@router.get("/parts")
def list_parts(
    actor: dict[str, Any] = Depends(require_admin),
    q: str = Query("", max_length=100),
    page: int = Query(1, ge=1, le=10_000),
    status: str = Query("all", pattern="^(all|visible|hidden|deleted)$"),
    category: str = Query("", max_length=100),
    part_filter: str = Query("all", alias="filter", pattern="^(all|hidden|deleted|imageHidden|edited|uploaded|noArtwork)$"),
) -> dict[str, Any]:
    needle = q.strip().lower()
    snap = _snapshot(force=True)
    starters = _guest_ids()
    matches: list[tuple[str, dict[str, Any] | None, dict[str, Any] | None]] = []
    for part_id, base, override in _iter_parts(snap):
        if needle and needle not in part_id.lower():
            name = ((override and override["name"]) or (base["name"] if base else "")).lower()
            if needle not in name:
                continue
        deleted = bool(override and override["deleted"])
        hidden = bool(override and override["hidden"])
        cat = _effective_cat(base["cat"] if base else "", override)
        if category and cat != category:
            continue
        visible = _is_visible(part_id, cat, snap)
        if status == "visible" and not visible:
            continue
        if status == "hidden" and (not hidden or deleted):
            continue
        if status == "deleted" and not deleted:
            continue
        if part_filter != "all":
            uploaded = part_id in snap.artwork
            image_hidden = bool(override and override["imageHidden"])
            if part_filter == "hidden" and not (hidden and not deleted):
                continue
            if part_filter == "deleted" and not deleted:
                continue
            if part_filter == "imageHidden" and not image_hidden:
                continue
            if part_filter == "edited" and override is None and cat not in snap.categories:
                continue
            if part_filter == "uploaded" and not uploaded:
                continue
            if part_filter == "noArtwork" and not _lacks_artwork(part_id, base, override, snap, starters):
                continue
        matches.append((part_id, base, override))
    start = (page - 1) * PAGE_SIZE
    window = matches[start : start + PAGE_SIZE]
    return {
        "parts": [_admin_part(pid, base, override, snap) for pid, base, override in window],
        "total": len(matches),
        "page": page,
    }


@router.get("/missing-artwork")
def missing_artwork(
    actor: dict[str, Any] = Depends(require_admin),
    limit: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    """Parts with no artwork, most exported by members first (all time).

    Export counts come from member_export_parts. Deleted parts are left out; hidden
    parts stay in, flagged, because exports can still reference them.
    """
    snap = _snapshot(force=True)
    starters = _guest_ids()
    base_index = _base_index()
    with _db().connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT part_id, SUM(qty)::BIGINT AS qty, COUNT(DISTINCT event_id)::BIGINT AS exports
                FROM member_export_parts
                GROUP BY part_id
                ORDER BY exports DESC, qty DESC, part_id
                """
            )
        ).fetchall()
    parts: list[dict[str, Any]] = []
    for row in rows:
        if len(parts) >= limit:
            break
        part_id = str(row.part_id)
        base = base_index.get(part_id)
        override = snap.parts.get(part_id)
        if override and override["deleted"]:
            continue
        if base is None and not (override and override["isNew"]):
            continue  # exported id the catalog no longer lists
        if not _lacks_artwork(part_id, base, override, snap, starters):
            continue
        view = _admin_part(part_id, base, override, snap)
        view["exports"] = int(row.exports)
        view["qty"] = int(row.qty)
        parts.append(view)
    return {"parts": parts, "limit": limit}


@router.post("/parts", status_code=201)
def create_part(body: PartCreateIn, actor: dict[str, Any] = Depends(require_admin_write)) -> dict[str, Any]:
    if not ID_PATTERN.match(body.id):
        raise HTTPException(status_code=422, detail="Invalid part id")
    name = _clean_text(body.name, "Name")
    cat = _clean_text(body.cat, "Category")
    if body.id in _base_index():
        raise HTTPException(status_code=409, detail="Part id already exists")
    with _db().begin() as conn:
        inserted = conn.execute(
            text(
                """
                INSERT INTO part_overrides (part_id, name, cat, is_new, updated_at, updated_by)
                VALUES (:p, :n, :c, TRUE, NOW(), :by)
                ON CONFLICT (part_id) DO NOTHING
                RETURNING part_id
                """
            ),
            {"p": body.id, "n": name, "c": cat, "by": actor["id"]},
        ).fetchone()
        if not inserted:
            raise HTTPException(status_code=409, detail="Part id already exists")
        _audit(conn, actor["id"], "part.create", body.id, {"name": name, "cat": cat})
    _invalidate()
    return _admin_part_view(body.id)


@router.put("/parts/bulk")
def bulk_update_parts(
    body: BulkPartsIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    """Hide, unhide or recategorise several parts in one transaction.

    Each part still gets its own audit entry, so the Activity tab reads the same
    as if the edits had been made one at a time. Declared before ``/parts/{part_id}``
    so "bulk" is never captured as a part id.
    """
    ids = list(dict.fromkeys(body.ids))  # dedupe, keep request order
    changes: dict[str, Any] = {"action": body.action}
    if body.action == "category":
        changes["cat"] = _clean_text(body.cat or "", "Category")
    changed = 0
    missing: list[str] = []
    snap = _snapshot(force=True)
    with _db().begin() as conn:
        for part_id in ids:
            try:
                _require_known_part(part_id, snap)
            except HTTPException:
                missing.append(part_id)
                continue
            field = "cat" if body.action == "category" else "hidden"
            before = {field: _part_values(conn, part_id)[field]}
            if body.action == "category":
                _upsert_part_override(conn, part_id, actor["id"], cat=changes["cat"])
            else:
                hidden = body.action == "hide"
                _upsert_part_override(conn, part_id, actor["id"], hidden=hidden)
            _audit(conn, actor["id"], "part.update", part_id, {**changes, "before": before})
            changed += 1
    _invalidate()
    return {"changed": changed, "missing": missing, "action": body.action}


@router.put("/parts/{part_id}")
def update_part(
    part_id: str,
    body: PartPatchIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    _check_part_id(part_id)
    _require_known_part(part_id)
    changes = body.model_dump(exclude_none=True)
    if "name" in changes:
        changes["name"] = _clean_text(changes["name"], "Name")
    if "cat" in changes:
        changes["cat"] = _clean_text(changes["cat"], "Category")
    with _db().begin() as conn:
        current = _part_values(conn, part_id)
        before = {field: current[field] for field in changes if field in PART_FIELDS}
        _upsert_part_override(
            conn,
            part_id,
            actor["id"],
            name=changes.get("name"),
            cat=changes.get("cat"),
            hidden=changes.get("hidden"),
            deleted=changes.get("deleted"),
            image_hidden=changes.get("imageHidden"),
        )
        _audit(conn, actor["id"], "part.update", part_id, {**changes, "before": before})
    _invalidate()
    return _admin_part_view(part_id)


@router.post("/parts/{part_id}/artwork", status_code=201)
def upload_artwork(
    part_id: str,
    file: UploadFile = File(...),
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    _check_part_id(part_id)
    _require_known_part(part_id)
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    artwork = normalise_artwork(data)
    artwork_id = uuid.uuid4().hex
    prefix = f"catalog-artwork/{part_id}/{artwork_id}"
    source_key = f"{prefix}/source.{ARTWORK_FORMATS[artwork.source_format]}"
    screen_key = f"{prefix}/screen.png"
    print_key = f"{prefix}/print.jpg"
    thumb_key = f"{prefix}/thumb.png"
    _storage.put(source_key, data, f"image/{artwork.source_format.lower()}")
    # Derived objects are registered before each put so a partial failure can still be cleaned up.
    # The original upload (source_key) is deliberately not registered: it is kept for recovery.
    written: list[str] = []
    try:
        for key, body, content_type in (
            (screen_key, artwork.screen_png, "image/png"),
            (print_key, artwork.print_jpeg, "image/jpeg"),
            (thumb_key, artwork.thumb_png, "image/png"),
        ):
            written.append(key)
            _storage.put(key, body, content_type)
        with _db().begin() as conn:
            _lock_part(conn, part_id)
            conn.execute(
                text(
                    """
                    UPDATE catalog_artwork SET status = 'replaced', status_at = NOW()
                    WHERE part_id = :p AND status = 'active'
                    """
                ),
                {"p": part_id},
            )
            conn.execute(
                text(
                    """
                    INSERT INTO catalog_artwork (id, part_id, status, source_key, screen_key, print_key, thumb_key,
                                                 width, height, source_format, created_by)
                    VALUES (:id, :p, 'active', :src, :scr, :prt, :thm, :w, :h, :fmt, :by)
                    """
                ),
                {
                    "id": artwork_id,
                    "p": part_id,
                    "src": source_key,
                    "scr": screen_key,
                    "prt": print_key,
                    "thm": thumb_key,
                    "w": artwork.width,
                    "h": artwork.height,
                    "fmt": artwork.source_format,
                    "by": actor["id"],
                },
            )
            _audit(conn, actor["id"], "artwork.upload", part_id, {"artwork": artwork_id, "format": artwork.source_format})
    except BaseException:
        # The transaction rolled back, so the previous active artwork is still live. Only this
        # attempt's new derived objects are removed; replaced objects are kept on purpose.
        _discard_objects(written)
        raise
    _invalidate()
    return {"partId": part_id, "artwork": artwork_for(part_id)}


def _discard_objects(keys: list[str]) -> None:
    """Best-effort delete of objects written by a failed upload. Never raises, so the original error wins."""
    for key in keys:
        try:
            _storage.delete(key)
        except Exception:  # noqa: BLE001 - cleanup failure must not mask the upload error
            _log.exception("could not remove orphaned artwork object %s", key)


@router.post("/parts/{part_id}/rerender")
def rerender_part(part_id: str, actor: dict[str, Any] = Depends(require_admin_write)) -> dict[str, Any]:
    _check_part_id(part_id)
    _require_known_part(part_id)
    # Re-render first: if the LDraw source is missing, the active artwork must stay live.
    if _rerender is not None:
        _rerender(part_id)
    with _db().begin() as conn:
        _lock_part(conn, part_id)
        conn.execute(text("""
            INSERT INTO part_overrides (part_id, image_hidden, updated_by)
            VALUES (:p, FALSE, :by)
            ON CONFLICT (part_id) DO UPDATE SET image_hidden = FALSE,
                updated_by = EXCLUDED.updated_by, updated_at = NOW()
        """), {"p": part_id, "by": actor["id"]})
        discarded = conn.execute(
            text(
                """
                UPDATE catalog_artwork SET status = 'discarded', status_at = NOW()
                WHERE part_id = :p AND status = 'active'
                """
            ),
            {"p": part_id},
        ).rowcount
        _audit(conn, actor["id"], "part.rerender", part_id, {"discardedArtwork": discarded > 0})
    _invalidate()
    return {"partId": part_id, "discardedArtwork": discarded > 0}


@router.get("/parts/{part_id}/drawing")
def part_drawing(part_id: str, actor: dict[str, Any] = Depends(require_admin)) -> Response:
    """LDraw geometry for the admin preview, including hidden and deleted parts.

    Unlike ``/api/drawings`` this ignores takedowns: admins need to see what they hide.
    """
    _check_part_id(part_id)
    _require_known_part(part_id)
    if _drawing is None:
        raise HTTPException(status_code=503, detail="Drawing previews are not available")
    # A returned Response bypasses the router's _no_store header, so set it here.
    return Response(content=_drawing(part_id), media_type="application/json", headers={"Cache-Control": "no-store"})


@router.get("/categories")
def list_categories(actor: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    snap = _snapshot(force=True)
    counts = _category_counts(snap)
    names = sorted(set(counts) | set(snap.categories))
    return {
        "categories": [
            {
                "name": name,
                "hidden": bool(snap.categories.get(name, {}).get("hidden")),
                "deleted": bool(snap.categories.get(name, {}).get("deleted")),
                "count": counts.get(name, 0),
            }
            for name in names
        ]
    }


@router.put("/categories/{name:path}")
def update_category(
    name: str,
    body: CategoryPatchIn,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    name = _clean_text(name, "Category")
    snap = _snapshot(force=True)
    if name not in _category_counts(snap) and name not in snap.categories:
        raise HTTPException(status_code=404, detail="Category not found")
    changes = body.model_dump(exclude_none=True)
    with _db().begin() as conn:
        current = _category_values(conn, name)
        before = {field: current[field] for field in changes if field in CATEGORY_FIELDS}
        conn.execute(
            text(
                """
                INSERT INTO category_overrides (name, hidden, deleted, updated_at, updated_by)
                VALUES (:n, COALESCE(:hidden, FALSE), COALESCE(:deleted, FALSE), NOW(), :by)
                ON CONFLICT (name) DO UPDATE SET
                    hidden = COALESCE(:hidden, category_overrides.hidden),
                    deleted = COALESCE(:deleted, category_overrides.deleted),
                    updated_at = NOW(),
                    updated_by = :by
                """
            ),
            {"n": name, "hidden": changes.get("hidden"), "deleted": changes.get("deleted"), "by": actor["id"]},
        )
        _audit(conn, actor["id"], "category.update", name, {**changes, "before": before})
    _invalidate()
    snap = _snapshot(force=True)
    counts = _category_counts(snap)
    state = snap.categories.get(name, {})
    return {
        "name": name,
        "hidden": bool(state.get("hidden")),
        "deleted": bool(state.get("deleted")),
        "count": counts.get(name, 0),
    }


@router.get("/audit")
def list_audit(
    actor: dict[str, Any] = Depends(require_admin),
    limit: int = Query(100, ge=1, le=200),
) -> dict[str, Any]:
    with _db().connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT id, actor, action, target, detail, created_at
                FROM admin_audit ORDER BY id DESC LIMIT :limit
                """
            ),
            {"limit": limit},
        ).fetchall()
    return {
        "events": [
            {
                "id": row.id,
                "actor": row.actor,
                "action": row.action,
                "target": row.target,
                "createdAt": _ts(row.created_at),
                "revertible": _revertible(row.action, row.detail),
            }
            for row in rows
        ]
    }


@router.post("/audit/{entry_id}/revert")
def revert_audit(
    entry_id: int,
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, Any]:
    with _db().begin() as conn:
        entry = conn.execute(
            text("SELECT action, target, detail FROM admin_audit WHERE id = :i"),
            {"i": entry_id},
        ).fetchone()
        if entry is None:
            raise HTTPException(status_code=404, detail="Audit entry not found")
        if not _revertible(entry.action, entry.detail):
            raise HTTPException(status_code=409, detail="This entry cannot be reverted")
        before = entry.detail["before"]
        target = entry.target
        # Each revert writes its own entry: the values it replaces become its "before",
        # so a revert can itself be reverted. A later edit does not block a revert.
        if entry.action == "part.update":
            if not set(before) <= PART_FIELDS:
                raise HTTPException(status_code=409, detail="This entry cannot be reverted")
            _require_known_part(target)
            replaced = _restore_part(conn, target, before, actor["id"])
            _audit(conn, actor["id"], "part.update", target, {**before, "before": replaced, "revertOf": entry_id})
            _invalidate()
        elif entry.action == "category.update":
            if not set(before) <= CATEGORY_FIELDS:
                raise HTTPException(status_code=409, detail="This entry cannot be reverted")
            replaced = _restore_category(conn, target, before, actor["id"])
            _audit(conn, actor["id"], "category.update", target, {**before, "before": replaced, "revertOf": entry_id})
            _invalidate()
        else:  # content.text
            page, _, key = target.partition("/")
            spec = _content_keys(page)
            if not spec or key not in spec or spec[key]["kind"] != "text":
                raise HTTPException(status_code=409, detail="This entry cannot be reverted")
            restored = before["value"]
            replaced = _content_text(conn, page, key)
            _restore_content_text(conn, page, key, restored, actor["id"])
            _audit(
                conn,
                actor["id"],
                "content.text",
                target,
                {"length": len(restored or ""), "before": {"value": replaced}, "revertOf": entry_id},
            )
            _invalidate_content(page)
    return {"reverted": entry_id, "action": entry.action, "target": target}



class ArtworkSyncIn(_Strict):
    enabled: bool


@router.get("/artwork-sync")
def get_artwork_sync(actor: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    """Member artwork sync: the on/off switch, per-member limits and storage used."""
    return member_artwork.admin_summary()


@router.put("/artwork-sync")
def put_artwork_sync(
    body: ArtworkSyncIn, actor: dict[str, Any] = Depends(require_admin_write)
) -> dict[str, Any]:
    """Turn artwork sync on or off for every member. Stored artwork is kept either way."""
    member_artwork.ensure_schema()
    with _db().begin() as conn:
        member_artwork.set_sync_enabled(conn, body.enabled, actor["id"])
        action = "artwork-sync.enable" if body.enabled else "artwork-sync.disable"
        _audit(conn, actor["id"], action, "artwork-sync", {})
    return member_artwork.admin_summary()


class ArtworkLimitsIn(_Strict):
    pieces: int = Field(ge=member_artwork.PIECES_RANGE[0], le=member_artwork.PIECES_RANGE[1])
    bytes: int = Field(ge=member_artwork.BYTES_RANGE[0], le=member_artwork.BYTES_RANGE[1])


@router.put("/artwork-limits")
def put_artwork_limits(
    body: ArtworkLimitsIn, actor: dict[str, Any] = Depends(require_admin_write)
) -> dict[str, Any]:
    """Per-member artwork caps. Stored artwork over a lower cap is kept; only new uploads are refused."""
    member_artwork.ensure_schema()
    before = member_artwork.limits(force=True)
    after = member_artwork.Limits(body.pieces, body.bytes)
    with _db().begin() as conn:
        member_artwork.set_limits(conn, after, actor["id"])
        _audit(
            conn,
            actor["id"],
            "artwork-limits.update",
            "artwork-limits",
            {
                "before": {"pieces": before.pieces, "bytes": before.bytes},
                "after": {"pieces": after.pieces, "bytes": after.bytes},
            },
        )
    return member_artwork.admin_summary()


# -- LDraw library updates ----------------------------------------------------------

_ldraw_activate: Callable[[Path, set[str]], None] | None = None
_ldraw_known_ids: Callable[[], frozenset[str]] | None = None
_ldraw_scheduler_started = False
_ldraw_scheduler_guard = threading.Lock()
_ldraw_activate_lock = threading.Lock()
_ldraw_loaded_version: str | None = None
_LDRAW_ARCHIVE_CACHE = Path(tempfile.gettempdir()) / "brick-label-studio-ldraw"


def configure_ldraw_updates(
    activate: Callable[[Path, set[str]], None], known_ids: Callable[[], frozenset[str]]
) -> None:
    global _ldraw_activate, _ldraw_known_ids
    _ldraw_activate = activate
    _ldraw_known_ids = known_ids


def pulled_ldraw_ids() -> frozenset[str]:
    if not accounts_configured():
        return frozenset()
    with _db().connect() as conn:
        rows = conn.execute(text("SELECT part_id FROM ldraw_pulled_parts")).fetchall()
    return frozenset(row.part_id for row in rows)


def _ldraw_due(next_due: datetime | None) -> bool:
    return next_due is None or next_due <= datetime.now(UTC)


def _ldraw_status_payload() -> dict[str, Any]:
    with _db().connect() as conn:
        settings = conn.execute(text("SELECT * FROM ldraw_update_settings WHERE id = 1")).mappings().one()
        run = conn.execute(text("SELECT * FROM ldraw_update_runs ORDER BY started_at DESC LIMIT 1")).mappings().first()
        active = conn.execute(text("SELECT version, activated_at FROM ldraw_active_archive WHERE id = 1")).mappings().first()
        pulled_count = conn.execute(text("SELECT COUNT(*) FROM ldraw_pulled_parts")).scalar_one()
    run_view = None
    if run:
        run_view = {
            "id": run["id"], "status": run["status"], "trigger": run["trigger"],
            "startedAt": run["started_at"].isoformat() if run["started_at"] else None,
            "finishedAt": run["finished_at"].isoformat() if run["finished_at"] else None,
            "version": run["version"], "error": run["error"],
            "candidateCount": int(run["candidate_count"] or 0),
        }
    return {
        "settings": {
            "enabled": settings["enabled"], "cadence": settings["cadence"],
            "nextDue": settings["next_due"].isoformat() if settings["next_due"] else None,
            "lastSuccess": settings["last_success"].isoformat() if settings["last_success"] else None,
        },
        "lastRun": run_view,
        "archiveVersion": active["version"] if active else None,
        "pulledCount": int(pulled_count or 0),
        "schedulerNote": "Automatic scans run opportunistically at startup and while this service is active.",
    }


def _ldraw_run(run_id: str, trigger: str) -> None:
    lock_conn = None
    staging_key = None
    try:
        lock_conn = _db().connect()
        acquired = bool(lock_conn.execute(text("SELECT pg_try_advisory_lock(hashtext('ldraw-updates-scan'))")).scalar())
        if not acquired:
            with _db().begin() as conn:
                conn.execute(text("UPDATE ldraw_update_runs SET status='skipped', finished_at=NOW(), error='Another scan is active' WHERE id=:id"), {"id": run_id})
            return
        with _db().begin() as conn:
            settings = conn.execute(text("SELECT etag, last_modified FROM ldraw_update_settings WHERE id=1")).mappings().one()
            conn.execute(text("UPDATE ldraw_update_runs SET status='running' WHERE id=:id"), {"id": run_id})
            conn.execute(text("UPDATE ldraw_update_settings SET last_attempt=NOW(), next_due=NOW()+CASE cadence WHEN 'daily' THEN interval '1 day' WHEN 'monthly' THEN interval '1 month' ELSE interval '7 days' END WHERE id=1"))
        _LDRAW_ARCHIVE_CACHE.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="ldraw-scan-") as temp_dir:
            archive_path = Path(temp_dir) / "complete.zip"
            headers = ldraw_updates.download_archive(archive_path, settings["etag"], settings["last_modified"])
            if headers.get("unchanged"):
                with _db().begin() as conn:
                    conn.execute(text("UPDATE ldraw_update_runs SET status='unchanged', finished_at=NOW() WHERE id=:id"), {"id": run_id})
                    conn.execute(text("UPDATE ldraw_update_settings SET last_success=NOW() WHERE id=1"))
                return
            archive, _names = ldraw_updates.validate_archive(archive_path)
            try:
                config = archive.read("ldraw/LDConfig.ldr").decode("utf-8", "replace")
            finally:
                archive.close()
            match = re.search(r"^0\s+!LDRAW_ORG\s+Configuration\s+UPDATE\s+(\S+)", config, re.MULTILINE)
            version = match.group(1) if match else "unknown"
            known = set(_ldraw_known_ids() if _ldraw_known_ids else ())
            candidates = ldraw_updates.find_candidates(archive_path, known)
            if candidates:
                staging_key = f"ldraw-updates/staging/{run_id}.zip"
                _storage.upload_file(staging_key, str(archive_path), "application/zip")
            with _db().begin() as conn:
                conn.execute(text("DELETE FROM ldraw_update_candidates WHERE run_id=:id"), {"id": run_id})
                for item in candidates:
                    conn.execute(text("INSERT INTO ldraw_update_candidates (run_id,part_id,name) VALUES (:r,:p,:n)"), {"r": run_id, "p": item["partId"], "n": item["name"]})
                conn.execute(text("UPDATE ldraw_update_runs SET status='complete', finished_at=NOW(), version=:v, candidate_count=:count, staging_key=:key, etag=:etag, last_modified=:modified WHERE id=:id"), {"v": version, "count": len(candidates), "key": staging_key, "etag": headers.get("etag", ""), "modified": headers.get("last_modified", ""), "id": run_id})
                conn.execute(text("UPDATE ldraw_update_settings SET last_success=NOW(), etag=:etag, last_modified=:modified WHERE id=1"), {"etag": headers.get("etag", ""), "modified": headers.get("last_modified", "")})
    except Exception as error:  # noqa: BLE001 - background worker must record any failure on the run row
        if staging_key:
            try:
                _storage.delete(staging_key)
            except Exception:  # noqa: BLE001 - cleanup is best-effort; the run is already marked failed
                _log.warning("Could not remove failed LDraw scan staging object %s", staging_key)
        with _db().begin() as conn:
            conn.execute(text("UPDATE ldraw_update_runs SET status='failed', finished_at=NOW(), error=:e WHERE id=:id"), {"e": str(error)[:500], "id": run_id})
    finally:
        if lock_conn is not None:
            try:
                lock_conn.execute(text("SELECT pg_advisory_unlock(hashtext('ldraw-updates-scan'))"))
            finally:
                lock_conn.close()


def _queue_ldraw_scan(trigger: str) -> str:
    run_id = str(uuid.uuid4())
    with _db().begin() as conn:
        conn.execute(text("INSERT INTO ldraw_update_runs (id,status,trigger) VALUES (:id,'queued',:trigger)"), {"id": run_id, "trigger": trigger})
    threading.Thread(target=_ldraw_run, args=(run_id, trigger), name=f"ldraw-scan-{run_id[:8]}", daemon=True).start()
    return run_id


def _ldraw_scheduler() -> None:
    while True:
        try:
            restore_ldraw_archive()
            with _db().connect() as conn:
                row = conn.execute(text("SELECT enabled,next_due FROM ldraw_update_settings WHERE id=1")).mappings().first()
            if row and row["enabled"] and _ldraw_due(row["next_due"]):
                _queue_ldraw_scan("scheduled")
        except Exception:  # noqa: BLE001 - scheduler thread must survive any failure and keep looping
            _log.exception("LDraw update due check failed")
        time.sleep(900)


def _start_ldraw_scheduler() -> None:
    global _ldraw_scheduler_started
    with _ldraw_scheduler_guard:
        if not _ldraw_scheduler_started:
            threading.Thread(target=_ldraw_scheduler, name="ldraw-update-scheduler", daemon=True).start()
            _ldraw_scheduler_started = True


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def restore_ldraw_archive() -> None:
    global _ldraw_loaded_version
    if _ldraw_activate is None:
        _start_ldraw_scheduler()
        return
    try:
        with _ldraw_activate_lock:
            with _db().connect() as conn:
                active = conn.execute(text("SELECT version,object_key,sha256 FROM ldraw_active_archive WHERE id=1")).mappings().first()
            if active and active["version"] != _ldraw_loaded_version:
                ids = set(pulled_ldraw_ids())
                _LDRAW_ARCHIVE_CACHE.mkdir(parents=True, exist_ok=True)
                local_path = _LDRAW_ARCHIVE_CACHE / f"{active['sha256']}.zip"
                if not local_path.is_file() or _file_sha256(local_path) != active["sha256"]:
                    local_path.unlink(missing_ok=True)
                    _storage.download_file(active["object_key"], str(local_path))
                if _file_sha256(local_path) != active["sha256"]:
                    raise ValueError("Stored LDraw archive checksum does not match its active record")
                archive, _names = ldraw_updates.validate_archive(local_path)
                archive.close()
                _ldraw_activate(local_path, ids)
                _ldraw_loaded_version = active["version"]
    except Exception:  # noqa: BLE001 - startup restore is best-effort; the shipped library remains in use
        _log.exception("Could not restore active LDraw archive; retaining shipped library")
    _start_ldraw_scheduler()


class LDrawSettingsIn(_Strict):
    enabled: bool
    cadence: Literal["daily", "weekly", "monthly"]
@router.get("/ldraw-updates/settings")
def get_ldraw_update_settings(_actor: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    return _ldraw_status_payload()["settings"]



class LDrawPullIn(_Strict):
    runId: str = Field(min_length=1, max_length=64)
    partIds: list[str] = Field(min_length=1, max_length=2000)


@router.get("/ldraw-updates/status")
def get_ldraw_update_status(_actor: dict[str, Any] = Depends(require_admin)) -> dict[str, Any]:
    return _ldraw_status_payload()


@router.get("/ldraw-updates/candidates")
def get_ldraw_update_candidates(
    run_id: str | None = Query(default=None, alias="runId"),
    _actor: dict[str, Any] = Depends(require_admin),
) -> dict[str, Any]:
    with _db().connect() as conn:
        if run_id:
            rows = conn.execute(text("SELECT part_id,name FROM ldraw_update_candidates WHERE run_id=:id ORDER BY part_id"), {"id": run_id}).mappings().all()
        else:
            rows = conn.execute(text("SELECT c.part_id,c.name FROM ldraw_update_candidates c JOIN ldraw_update_runs r ON r.id=c.run_id WHERE r.id=(SELECT id FROM ldraw_update_runs ORDER BY started_at DESC LIMIT 1) ORDER BY c.part_id")).mappings().all()
    return {"candidates": [{"partId": row["part_id"], "name": row["name"]} for row in rows]}


@router.post("/ldraw-updates/scan", status_code=202)
def post_ldraw_update_scan(
    actor: dict[str, Any] = Depends(require_admin_write),
) -> dict[str, str]:
    run_id = _queue_ldraw_scan("manual")
    with _db().begin() as conn:
        _audit(conn, actor["id"], "ldraw.scan", run_id, {})
    return {"runId": run_id}


@router.put("/ldraw-updates/settings")
def put_ldraw_update_settings(
    body: LDrawSettingsIn, actor: dict[str, Any] = Depends(require_admin_write)
) -> dict[str, Any]:
    with _db().begin() as conn:
        before = conn.execute(text("SELECT enabled,cadence FROM ldraw_update_settings WHERE id=1")).mappings().one()
        conn.execute(text("UPDATE ldraw_update_settings SET enabled=:enabled,cadence=:cadence,next_due=NOW()+CASE :cadence WHEN 'daily' THEN interval '1 day' WHEN 'monthly' THEN interval '1 month' ELSE interval '7 days' END WHERE id=1"), {"enabled": body.enabled, "cadence": body.cadence})
        _audit(conn, actor["id"], "ldraw.settings.update", "ldraw-updates", {"before": dict(before), "after": body.model_dump()})
    return _ldraw_status_payload()["settings"]


def _perform_ldraw_update_pull(body: LDrawPullIn, actor: dict[str, Any]) -> dict[str, Any]:
    requested = set(body.partIds)
    if len(requested) != len(body.partIds):
        raise HTTPException(422, "Duplicate part IDs are not allowed")
    with _db().connect() as conn:
        run = conn.execute(text("SELECT status,version,staging_key FROM ldraw_update_runs WHERE id=:id"), {"id": body.runId}).mappings().first()
        all_rows = conn.execute(text("SELECT part_id,name FROM ldraw_update_candidates WHERE run_id=:id"), {"id": body.runId}).mappings().all()
    try:
        requested = ldraw_updates.validate_selection({row["part_id"] for row in all_rows}, body.partIds)
    except ValueError as error:
        raise HTTPException(409, "Selected parts are not candidates from this scan") from error
    rows = [row for row in all_rows if row["part_id"] in requested]
    if not run or run["status"] != "complete" or not run["staging_key"]:
        raise HTTPException(409, "Selected parts are not candidates from a completed scan")
    safe_version = re.sub(r"[^A-Za-z0-9._-]", "-", run["version"] or "unknown")[:50]
    version = f"{safe_version}-{uuid.uuid4().hex}"
    object_key = f"ldraw/archives/{version}.zip"
    _LDRAW_ARCHIVE_CACHE.mkdir(parents=True, exist_ok=True)
    local_path = _LDRAW_ARCHIVE_CACHE / f"{version}.zip"
    uploaded = False
    committed = False
    try:
        _storage.download_file(run["staging_key"], str(local_path))
        archive, _names = ldraw_updates.validate_archive(local_path)
        archive.close()
        visible = {item["partId"] for item in ldraw_updates.find_candidates(local_path, set())}
        if not requested.issubset(visible):
            raise HTTPException(409, "The staged library no longer contains every selected part")
        digest = hashlib.sha256()
        with local_path.open("rb") as source_file:
            for chunk in iter(lambda: source_file.read(1024 * 1024), b""):
                digest.update(chunk)
        _storage.upload_file(object_key, str(local_path), "application/zip")
        uploaded = True
        with _db().begin() as conn:
            conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('ldraw-updates-activate'))"))
            existing = conn.execute(text("SELECT part_id FROM ldraw_pulled_parts")).scalars().all()
            selected_ids = set(existing) | requested
            conn.execute(text("INSERT INTO ldraw_active_archive (id,version,object_key,sha256) VALUES (1,:v,:k,:sha) ON CONFLICT (id) DO UPDATE SET version=EXCLUDED.version,object_key=EXCLUDED.object_key,sha256=EXCLUDED.sha256,activated_at=NOW()"), {"v": version, "k": object_key, "sha": digest.hexdigest()})
            for row in rows:
                conn.execute(text("INSERT INTO ldraw_pulled_parts (part_id,name,source_version) VALUES (:id,:name,:v) ON CONFLICT (part_id) DO UPDATE SET source_version=EXCLUDED.source_version"), {"id": row["part_id"], "name": row["name"], "v": version})
            _audit(conn, actor["id"], "ldraw.parts.pull", body.runId, {"partIds": sorted(requested), "version": version})
        committed = True
        if _ldraw_activate:
            _ldraw_activate(local_path, selected_ids)
        global _ldraw_loaded_version
        _ldraw_loaded_version = version
        try:
            _storage.delete(run["staging_key"])
        except Exception:  # noqa: BLE001 - staging cleanup is best-effort; the activation already succeeded
            _log.warning("Could not remove LDraw scan staging object %s", run["staging_key"])
        return {"version": version, "partIds": sorted(requested), "count": len(requested)}
    except Exception:
        if uploaded and not committed:
            try:
                _storage.delete(object_key)
            except Exception:  # noqa: BLE001 - cleanup is best-effort; the orphan is logged for manual removal
                _log.warning("Could not clean failed LDraw archive object %s", object_key)
        if not committed:
            local_path.unlink(missing_ok=True)
        raise


@router.post("/ldraw-updates/pull")
def post_ldraw_update_pull(
    body: LDrawPullIn, actor: dict[str, Any] = Depends(require_admin_write)
) -> dict[str, Any]:
    with _ldraw_activate_lock:
        return _perform_ldraw_update_pull(body, actor)


@router.put("/brand-label-choice")
def put_brand_label_choice(
    body: ArtworkSyncIn, actor: dict[str, Any] = Depends(require_admin_write)
) -> dict[str, bool]:
    """Let members hide the brand label (on) or always print it (off). Saved choices are kept."""
    member_artwork.ensure_schema()
    with _db().begin() as conn:
        features.set_brand_label_choice(conn, body.enabled, actor["id"])
        action = "brand-label-choice.enable" if body.enabled else "brand-label-choice.disable"
        _audit(conn, actor["id"], action, "brand-label-choice", {})
    return {"enabled": body.enabled}


@router.get("/brand-label-choice")
def get_brand_label_choice(actor: dict[str, Any] = Depends(require_admin)) -> dict[str, bool]:
    """Whether signed-in members may hide the brand label on their exports."""
    return {"enabled": features.brand_label_choice(force=True)}


@public_router.get("/catalog-artwork/{part_id}")
def get_catalog_artwork(
    part_id: str,
    request: Request,
    thumb: bool = False,
    inline: bool = False,
    printable: bool = Query(False, alias="print"),
) -> Response:
    """Redirect to a short-lived signed URL, under the same gates as the catalog."""
    if not ID_PATTERN.match(part_id):
        raise HTTPException(status_code=404, detail="Unknown part id")
    member = optional_member(request)
    if member is None and part_id not in _guest_ids():
        raise HTTPException(status_code=404, detail="Unknown part id")
    try:
        assert_part_visible(part_id)
    except HTTPException:
        # Admins can still preview artwork for parts that are hidden from the catalog.
        if member is None or not _is_admin_quiet(member["id"]):
            raise
    snap = _snapshot()
    art = snap.artwork.get(part_id)
    override = snap.parts.get(part_id)
    if art is None or (override and override["imageHidden"]):
        raise HTTPException(status_code=404, detail="No artwork for this part")
    key = art["thumbKey"] if thumb else art["printKey"] if printable else art["screenKey"]
    if inline:
        return Response(
            content=_storage.read(key),
            media_type="image/jpeg" if printable and not thumb else "image/png",
            headers={"Cache-Control": "private, max-age=60", "Vary": "Cookie", "X-Content-Type-Options": "nosniff"},
        )
    return RedirectResponse(
        _storage.signed_url(key),
        status_code=302,
        headers={"Cache-Control": "private, no-store"},
    )
