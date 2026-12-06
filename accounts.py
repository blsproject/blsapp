"""Member accounts: Neon Auth proxy plus per-user saved preferences and labels.

Sign-in itself is handled by Neon Auth. The browser talks to it through
``/api/neon-auth/*`` so the session cookie is set on this app's domain; the
API below validates that cookie against ``neon_auth.session`` and stores each
member's data in two small tables:

* ``member_state``      - the current preferences and labels (auto-synced)
* ``member_label_sets`` - named snapshots a member saved to reopen later
"""

from __future__ import annotations

import json
import os
import threading
import uuid
from typing import Any
from urllib.parse import unquote

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import SQLAlchemyError

ENV_PREFIX = "DB05E23778_"
SESSION_COOKIES = ("__Secure-neon-auth.session_token", "neon-auth.session_token")
MAX_LABELS = 2000
MAX_SETS = 200
MAX_JSON_BYTES = 512_000

router = APIRouter(prefix="/api")

_engine: Engine | None = None
_engine_lock = threading.Lock()
_schema_ready = False


def _env(name: str) -> str:
    return os.environ.get(ENV_PREFIX + name) or os.environ.get(name) or ""


def accounts_configured() -> bool:
    return bool(_env("DATABASE_URL") and _env("NEON_AUTH_URL"))


SCHEMA = (
    """
    CREATE TABLE IF NOT EXISTS member_state (
        user_id    TEXT PRIMARY KEY,
        settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
        queue      JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS member_label_sets (
        id         TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL,
        name       TEXT NOT NULL,
        settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
        queue      JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    "CREATE INDEX IF NOT EXISTS member_label_sets_user_idx ON member_label_sets (user_id, updated_at DESC)",
    """
    CREATE TABLE IF NOT EXISTS member_profiles (
        user_id    TEXT PRIMARY KEY,
        tier       TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'supporter')),
        is_admin   BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
)


def get_engine() -> Engine:
    """Lazily connect and create tables (env vars may arrive after import)."""
    global _engine, _schema_ready
    if not accounts_configured():
        raise HTTPException(status_code=503, detail="Accounts are not configured")
    with _engine_lock:
        if _engine is None:
            _engine = create_engine(_env("DATABASE_URL"), pool_pre_ping=True, pool_size=5, max_overflow=5)
        if not _schema_ready:
            with _engine.begin() as conn:
                for stmt in SCHEMA:
                    conn.execute(text(stmt))
            _schema_ready = True
    return _engine


def _session_token(request: Request) -> str:
    for name in SESSION_COOKIES:
        raw = request.cookies.get(name, "")
        if raw:
            # Cookie format: <token>.<hmac signature>, possibly URL-encoded.
            return unquote(raw).split(".")[0]
    return ""


def require_member(request: Request) -> dict[str, Any]:
    """The signed-in member. ``sessionCreatedAt`` drives the admin re-auth window."""
    token = _session_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Sign in required")
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT u.id, u.email, u.name, u."emailVerified" AS email_verified,
                       s."createdAt" AS session_created_at
                FROM neon_auth.session s
                JOIN neon_auth."user" u ON s."userId" = u.id
                WHERE s.token = :token AND s."expiresAt" > NOW()
                """
            ),
            {"token": token},
        ).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="Sign in required")
    return {
        "id": str(row.id),
        "email": row.email or "",
        "name": row.name or "",
        "emailVerified": bool(row.email_verified),
        "sessionCreatedAt": row.session_created_at,
    }


def member_flags(user_id: str) -> dict[str, Any]:
    """Admin role and tier for a member, read fresh from ``member_profiles``.

    Fails closed: an unreachable database reads as a free, non-admin member.
    """
    try:
        with get_engine().connect() as conn:
            row = conn.execute(
                text("SELECT tier, is_admin FROM member_profiles WHERE user_id = :u"),
                {"u": user_id},
            ).fetchone()
    except (HTTPException, SQLAlchemyError, OSError):
        return {"admin": False, "tier": "free"}
    if not row:
        return {"admin": False, "tier": "free"}
    return {"admin": bool(row.is_admin), "tier": row.tier}


def optional_member(request: Request) -> dict[str, Any] | None:
    """The signed-in member, or ``None`` for guests (free tier applies).

    Unlike :func:`require_member` this never raises: an invalid session and an
    unreachable accounts database both mean "not a member right now", so the
    free starter catalog keeps working even when accounts are down.
    """
    try:
        return require_member(request)
    except (HTTPException, SQLAlchemyError, OSError):
        return None


# -- validation -----------------------------------------------------------------


class QueueEntry(BaseModel):
    uid: str = Field(max_length=120)
    partId: str = Field(max_length=120)
    qty: int = Field(ge=1, le=9999)
    name: str | None = Field(default=None, max_length=2000)
    number: str | None = Field(default=None, max_length=500)


class StateIn(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)
    queue: list[QueueEntry] = Field(default_factory=list, max_length=MAX_LABELS)


class LabelSetIn(StateIn):
    name: str = Field(min_length=1, max_length=80)


class RenameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


def _dump(value: Any) -> str:
    raw = json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    if len(raw.encode()) > MAX_JSON_BYTES:
        raise HTTPException(status_code=413, detail="Saved data is too large")
    return raw


def _queue(body: StateIn) -> list[dict[str, Any]]:
    return [entry.model_dump(exclude_none=True) for entry in body.queue]


def _iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _clean_name(name: str) -> str:
    cleaned = " ".join(name.split())
    if not cleaned:
        raise HTTPException(status_code=422, detail="Name is required")
    return cleaned


# -- routes -----------------------------------------------------------------------


@router.api_route("/neon-auth/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"])
async def neon_auth_proxy(request: Request, path: str) -> Response:
    base = _env("NEON_AUTH_URL").rstrip("/")
    if not base:
        raise HTTPException(status_code=503, detail="Accounts are not configured")
    skip = {"host", "content-length", "transfer-encoding", "connection", "accept-encoding"}
    headers = {k: v for k, v in request.headers.items() if k.lower() not in skip}
    async with httpx.AsyncClient() as client:
        resp = await client.request(
            method=request.method,
            url=f"{base}/{path}",
            headers=headers,
            content=await request.body(),
            params=list(request.query_params.multi_items()),
            follow_redirects=False,
            timeout=15,
        )
    drop = {"transfer-encoding", "content-encoding", "content-length", "connection"}
    out = Response(content=resp.content, status_code=resp.status_code)
    for key, value in resp.headers.multi_items():
        if key.lower() not in drop:
            out.headers.append(key, value)
    return out


@router.get("/account/config")
def account_config() -> dict[str, bool]:
    return {"enabled": accounts_configured()}


@router.get("/account/me")
def account_me(request: Request) -> dict[str, Any]:
    member = require_member(request)
    return {
        "id": member["id"],
        "email": member["email"],
        "name": member["name"],
        "emailVerified": member["emailVerified"],
        **member_flags(member["id"]),
    }


@router.get("/account/state")
def get_state(request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().connect() as conn:
        row = conn.execute(
            text("SELECT settings, queue, updated_at FROM member_state WHERE user_id = :u"),
            {"u": member["id"]},
        ).fetchone()
    if not row:
        return {"settings": None, "queue": None, "updatedAt": None}
    return {"settings": row.settings, "queue": row.queue, "updatedAt": _iso(row.updated_at)}


@router.put("/account/state")
def put_state(body: StateIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                INSERT INTO member_state (user_id, settings, queue, updated_at)
                VALUES (:u, CAST(:s AS JSONB), CAST(:q AS JSONB), NOW())
                ON CONFLICT (user_id) DO UPDATE
                SET settings = EXCLUDED.settings, queue = EXCLUDED.queue, updated_at = NOW()
                RETURNING updated_at
                """
            ),
            {"u": member["id"], "s": _dump(body.settings), "q": _dump(_queue(body))},
        ).fetchone()
    return {"ok": True, "updatedAt": _iso(row.updated_at)}


def _set_summary(row: Any) -> dict[str, Any]:
    queue = row.queue or []
    return {
        "id": row.id,
        "name": row.name,
        "labels": sum(int(item.get("qty", 1)) for item in queue),
        "parts": len(queue),
        "createdAt": _iso(row.created_at),
        "updatedAt": _iso(row.updated_at),
    }


@router.get("/account/sets")
def list_sets(request: Request) -> list[dict[str, Any]]:
    member = require_member(request)
    with get_engine().connect() as conn:
        rows = conn.execute(
            text(
                "SELECT id, name, queue, created_at, updated_at FROM member_label_sets "
                "WHERE user_id = :u ORDER BY updated_at DESC"
            ),
            {"u": member["id"]},
        ).fetchall()
    return [_set_summary(row) for row in rows]


@router.post("/account/sets", status_code=201)
def create_set(body: LabelSetIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().begin() as conn:
        count = conn.execute(
            text("SELECT COUNT(*) FROM member_label_sets WHERE user_id = :u"), {"u": member["id"]}
        ).scalar_one()
        if count >= MAX_SETS:
            raise HTTPException(status_code=409, detail=f"You can keep up to {MAX_SETS} saved sets")
        row = conn.execute(
            text(
                """
                INSERT INTO member_label_sets (id, user_id, name, settings, queue)
                VALUES (:id, :u, :n, CAST(:s AS JSONB), CAST(:q AS JSONB))
                RETURNING id, name, queue, created_at, updated_at
                """
            ),
            {
                "id": uuid.uuid4().hex,
                "u": member["id"],
                "n": _clean_name(body.name),
                "s": _dump(body.settings),
                "q": _dump(_queue(body)),
            },
        ).fetchone()
    return _set_summary(row)


@router.get("/account/sets/{set_id}")
def get_set(set_id: str, request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().connect() as conn:
        row = conn.execute(
            text(
                "SELECT id, name, settings, queue, created_at, updated_at FROM member_label_sets "
                "WHERE id = :id AND user_id = :u"
            ),
            {"id": set_id, "u": member["id"]},
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Saved set not found")
    return {**_set_summary(row), "settings": row.settings, "queue": row.queue}


@router.put("/account/sets/{set_id}")
def update_set(set_id: str, body: LabelSetIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                UPDATE member_label_sets
                SET name = :n, settings = CAST(:s AS JSONB), queue = CAST(:q AS JSONB), updated_at = NOW()
                WHERE id = :id AND user_id = :u
                RETURNING id, name, queue, created_at, updated_at
                """
            ),
            {
                "id": set_id,
                "u": member["id"],
                "n": _clean_name(body.name),
                "s": _dump(body.settings),
                "q": _dump(_queue(body)),
            },
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Saved set not found")
    return _set_summary(row)


@router.patch("/account/sets/{set_id}")
def rename_set(set_id: str, body: RenameIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                UPDATE member_label_sets SET name = :n, updated_at = NOW()
                WHERE id = :id AND user_id = :u
                RETURNING id, name, queue, created_at, updated_at
                """
            ),
            {"id": set_id, "u": member["id"], "n": _clean_name(body.name)},
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Saved set not found")
    return _set_summary(row)


@router.delete("/account/sets/{set_id}", status_code=204)
def delete_set(set_id: str, request: Request) -> Response:
    member = require_member(request)
    with get_engine().begin() as conn:
        deleted = conn.execute(
            text("DELETE FROM member_label_sets WHERE id = :id AND user_id = :u"),
            {"id": set_id, "u": member["id"]},
        ).rowcount
    if not deleted:
        raise HTTPException(status_code=404, detail="Saved set not found")
    return Response(status_code=204)
