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
import logging
import os
import threading
import uuid
from typing import Annotated, Any, Literal
from urllib.parse import unquote, urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import SQLAlchemyError

ENV_PREFIX = "DB05E23778_"
SESSION_COOKIES = ("__Secure-neon-auth.session_token", "neon-auth.session_token")
MAX_LABELS = 2000
MAX_SETS = 200
MAX_JSON_BYTES = 512_000

router = APIRouter(prefix="/api")
_log = logging.getLogger(__name__)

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
    CREATE TABLE IF NOT EXISTS member_label_defaults (
        user_id    TEXT PRIMARY KEY,
        settings   JSONB NOT NULL DEFAULT '{}'::jsonb,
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
    CREATE TABLE IF NOT EXISTS member_parts (
        user_id   TEXT NOT NULL,
        kind      TEXT NOT NULL CHECK (kind IN ('favorite', 'recent')),
        part_id   TEXT NOT NULL,
        position  INTEGER NOT NULL,
        PRIMARY KEY (user_id, kind, part_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS member_profiles (
        user_id    TEXT PRIMARY KEY,
        tier       TEXT NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'supporter')),
        is_admin   BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
    """,
    "ALTER TABLE member_profiles ADD COLUMN IF NOT EXISTS suspended BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE member_profiles ADD COLUMN IF NOT EXISTS supporter_hide_brand_label BOOLEAN NOT NULL DEFAULT FALSE",
    "ALTER TABLE member_profiles ADD COLUMN IF NOT EXISTS supporter_hide_thanks BOOLEAN NOT NULL DEFAULT FALSE",
    """
    CREATE TABLE IF NOT EXISTS member_export_events (
        user_id     TEXT NOT NULL,
        event_id    TEXT NOT NULL,
        format      TEXT NOT NULL CHECK (format IN ('PDF', 'LBX')),
        label_count INTEGER NOT NULL CHECK (label_count BETWEEN 1 AND 20000000),
        created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, event_id)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS member_export_parts (
        user_id     TEXT NOT NULL,
        event_id    TEXT NOT NULL,
        part_id     TEXT NOT NULL,
        qty         INTEGER NOT NULL CHECK (qty BETWEEN 1 AND 9999),
        PRIMARY KEY (user_id, event_id, part_id)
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
                       s."createdAt" AS session_created_at,
                       COALESCE(p.suspended, FALSE) AS suspended
                FROM neon_auth.session s
                JOIN neon_auth."user" u ON s."userId" = u.id
                LEFT JOIN member_profiles p ON p.user_id = CAST(u.id AS TEXT)
                WHERE s.token = :token AND s."expiresAt" > NOW()
                """
            ),
            {"token": token},
        ).fetchone()
    if not row:
        raise HTTPException(status_code=401, detail="Sign in required")
    if row.suspended:
        # Fail closed: a suspended account is never treated as a member (see optional_member).
        raise HTTPException(status_code=403, detail="This account is suspended")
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
                text("SELECT tier, is_admin, supporter_hide_brand_label, supporter_hide_thanks FROM member_profiles WHERE user_id = :u"),
                {"u": user_id},
            ).fetchone()
    except (HTTPException, SQLAlchemyError, OSError):
        return {"admin": False, "tier": "free", "supporterHideBrandLabel": False, "supporterHideThanks": False}
    if not row:
        return {"admin": False, "tier": "free", "supporterHideBrandLabel": False, "supporterHideThanks": False}
    supporter = row.tier == "supporter"
    return {
        "admin": bool(row.is_admin),
        "tier": row.tier,
        "supporterHideBrandLabel": supporter and bool(row.supporter_hide_brand_label),
        "supporterHideThanks": supporter and bool(row.supporter_hide_thanks),
    }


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


# -- Neon Auth admin calls --------------------------------------------------------------


def auth_cookie_header(request: Request) -> str:
    """Only the Neon Auth session cookies from the browser, raw and untouched.

    Every other cookie is dropped so app or analytics cookies never reach Neon.
    """
    pairs: list[str] = []
    for chunk in request.headers.get("cookie", "").split(";"):
        name, sep, value = chunk.strip().partition("=")
        if sep and name in SESSION_COOKIES and value:
            pairs.append(f"{name}={value}")
    return "; ".join(pairs)


def app_origin(request: Request) -> str:
    """Origin Neon Auth should see: the trusted app domain, else the caller's origin.

    Callers must already have passed the origin guard, so the request's Origin
    is same-origin or localhost. ``WORKSHOP_CUSTOM_DOMAIN`` wins when set.
    """
    domain = os.environ.get("WORKSHOP_CUSTOM_DOMAIN", "").strip().lower()
    if domain:
        return f"https://{domain}"
    parts = urlsplit(request.headers.get("origin", "").strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise HTTPException(status_code=403, detail="Cross-origin request blocked")
    return f"{parts.scheme}://{parts.netloc.lower()}"


def neon_auth_admin_call(request: Request, path: str, payload: dict[str, Any]) -> httpx.Response:
    """POST to a Better Auth endpoint on Neon Auth with the caller's session cookie.

    Only transport failures raise here (502). Status codes are returned to the
    caller, which decides what each outcome means. Tokens and bodies are never logged.
    """
    base = _env("NEON_AUTH_URL").rstrip("/")
    if not base:
        raise HTTPException(status_code=503, detail="Accounts are not configured")
    cookie = auth_cookie_header(request)
    if not cookie:
        raise HTTPException(status_code=401, detail="Sign in required")
    headers = {"Accept": "application/json", "Origin": app_origin(request), "Cookie": cookie}
    try:
        with httpx.Client(timeout=15, follow_redirects=False) as client:
            return client.post(f"{base}/{path}", headers=headers, json=payload)
    except httpx.HTTPError as exc:
        _log.warning("Neon Auth call %s failed: %s", path, type(exc).__name__)
        raise HTTPException(status_code=502, detail="Neon Auth is unreachable. Try again.") from None


def neon_auth_result(resp: httpx.Response, path: str) -> dict[str, Any]:
    """Return the upstream JSON body on success, else raise a sanitised HTTPException."""
    if resp.is_success:
        try:
            body = resp.json()
        except ValueError:
            return {}
        return body if isinstance(body, dict) else {}
    _log.warning("Neon Auth call %s returned HTTP %s", path, resp.status_code)
    status = resp.status_code
    if status == 401:
        raise HTTPException(status_code=401, detail="Your sign-in expired. Sign in again.")
    if status == 403:
        raise HTTPException(
            status_code=403,
            detail=(
                "Neon Auth refused this action. Member administration needs the Neon Auth admin role "
                "on your account, which is separate from the app admin role. Grant it in the Neon "
                "console, then sign out and sign back in."
            ),
        )
    if status == 404:
        raise HTTPException(status_code=404, detail="Account not found in Neon Auth")
    if status in (400, 409, 422):
        raise HTTPException(
            status_code=422,
            detail="Neon Auth rejected the change. Check the values; the email may already be in use.",
        )
    raise HTTPException(status_code=502, detail=f"Neon Auth error (HTTP {status}). Try again.")


# -- validation -----------------------------------------------------------------


class PartColorIn(BaseModel):
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    name: str = Field(default="", max_length=80)
    customName: str = Field(default="", max_length=80)
    swatch: bool = False
    swatchShape: Literal["square", "circle", "rectangle"] = "square"
    bold: bool = False
    underline: bool = False


class QueueEntry(BaseModel):
    uid: str = Field(max_length=120)
    partId: str = Field(max_length=120)
    qty: int = Field(ge=1, le=9999)
    name: str | None = Field(default=None, max_length=2000)
    number: str | None = Field(default=None, max_length=500)
    partColor: PartColorIn | None = None


class SupporterPreferencesIn(BaseModel):
    hideBrandLabel: bool = False
    hideThanks: bool = False


class StateIn(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)
    queue: list[QueueEntry] = Field(default_factory=list, max_length=MAX_LABELS)


class LabelSetIn(StateIn):
    name: str = Field(min_length=1, max_length=80)


PART_ID_PATTERN = r"^[A-Za-z0-9_.\-]{1,120}$"
MAX_FAVORITES = 200
MAX_RECENTS = 20


class PartsIn(BaseModel):
    """Member favorites and recent parts. Each list replaces the stored list in full."""

    favorites: list[Annotated[str, Field(pattern=PART_ID_PATTERN)]] = Field(
        default_factory=list, max_length=MAX_FAVORITES
    )
    recents: list[Annotated[str, Field(pattern=PART_ID_PATTERN)]] = Field(
        default_factory=list, max_length=MAX_RECENTS
    )


class RenameIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class ExportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    eventId: uuid.UUID
    labelCount: int = Field(ge=1, le=20_000_000)
    format: Literal["PDF", "LBX"]
    """Per-part breakdown for popularity stats. Optional so pre-existing clients still record."""
    partLines: list[ExportPartLine] = Field(default_factory=list, max_length=500)


class ExportPartLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    partId: str = Field(min_length=1, max_length=120)
    """Catalog part id; uploaded custom artwork (``custom-…``) never reports a line."""
    qty: int = Field(ge=1, le=9999)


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


# Every Neon Auth route the browser uses (src/lib/account.ts). Anything else under
# /api/neon-auth, including admin/* and user-management endpoints, is a 404 here:
# those must go through the app's guarded routes so the admin checks, audit rows
# and local cleanup always run.
BROWSER_AUTH_ROUTES = frozenset(
    {
        ("POST", "sign-in/email"),
        ("POST", "sign-up/email"),
        ("POST", "sign-out"),
        ("GET", "get-session"),
        ("POST", "email-otp/send-verification-otp"),
        ("POST", "email-otp/verify-email"),
        ("POST", "send-verification-email"),
    }
)


def browser_auth_route_allowed(method: str, path: str, raw_path: str) -> bool:
    """Exact match on an allowlisted (method, path). Traversal and encoding variants never match."""
    if any(marker in path for marker in ("..", "//", "\\", "\x00")) or path.startswith("/") or path.endswith("/"):
        return False
    if any(marker in raw_path for marker in ("%", "..", "//", "\\")):
        return False
    return (method.upper(), path) in BROWSER_AUTH_ROUTES


@router.api_route("/neon-auth/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH", "HEAD"])
async def neon_auth_proxy(request: Request, path: str) -> Response:
    raw_path = request.scope.get("raw_path", b"").decode("latin-1")
    if not browser_auth_route_allowed(request.method, path, raw_path):
        raise HTTPException(status_code=404, detail="Not found")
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
    from features import (
        brand_label_choice,  # lazy: features -> member_artwork -> accounts
    )

    return {
        "id": member["id"],
        "email": member["email"],
        "name": member["name"],
        "emailVerified": member["emailVerified"],
        "brandLabelChoice": brand_label_choice(),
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


@router.put("/account/supporter-preferences")
def put_supporter_preferences(body: SupporterPreferencesIn, request: Request) -> dict[str, bool]:
    member = require_member(request)
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                UPDATE member_profiles
                SET supporter_hide_brand_label = :brand, supporter_hide_thanks = :thanks, updated_at = NOW()
                WHERE user_id = :u AND tier = 'supporter'
                RETURNING supporter_hide_brand_label, supporter_hide_thanks
                """
            ),
            {"u": member["id"], "brand": body.hideBrandLabel, "thanks": body.hideThanks},
        ).fetchone()
    if not row:
        raise HTTPException(status_code=403, detail="Supporter membership required")
    return {"hideBrandLabel": bool(row.supporter_hide_brand_label), "hideThanks": bool(row.supporter_hide_thanks)}


def _unique(ids: list[str]) -> list[str]:
    return list(dict.fromkeys(ids))


@router.get("/account/parts")
def get_parts(request: Request) -> dict[str, Any]:
    member = require_member(request)
    with get_engine().connect() as conn:
        rows = conn.execute(
            text(
                "SELECT kind, part_id FROM member_parts WHERE user_id = :u ORDER BY kind, position"
            ),
            {"u": member["id"]},
        ).fetchall()
    favorites = [r.part_id for r in rows if r.kind == "favorite"]
    recents = [r.part_id for r in rows if r.kind == "recent"]
    return {"favorites": favorites, "recents": recents}


@router.put("/account/parts")
def put_parts(body: PartsIn, request: Request) -> dict[str, Any]:
    member = require_member(request)
    rows = [
        {"u": member["id"], "k": kind, "p": part_id, "i": position}
        for kind, ids in (("favorite", _unique(body.favorites)), ("recent", _unique(body.recents)))
        for position, part_id in enumerate(ids)
    ]
    with get_engine().begin() as conn:
        conn.execute(text("DELETE FROM member_parts WHERE user_id = :u"), {"u": member["id"]})
        if rows:
            conn.execute(
                text(
                    "INSERT INTO member_parts (user_id, kind, part_id, position) "
                    "VALUES (:u, :k, :p, :i)"
                ),
                rows,
            )
    return {
        "ok": True,
        "favorites": _unique(body.favorites),
        "recents": _unique(body.recents),
    }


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


@router.get("/account/defaults")
def get_default(request: Request) -> dict[str, Any]:
    """The member's saved default label settings, or ``settings: null`` when none is saved."""
    member = require_member(request)
    with get_engine().connect() as conn:
        row = conn.execute(
            text("SELECT settings, updated_at FROM member_label_defaults WHERE user_id = :u"),
            {"u": member["id"]},
        ).fetchone()
    if not row:
        return {"settings": None, "updatedAt": None}
    return {"settings": row.settings, "updatedAt": _iso(row.updated_at)}


class DefaultIn(BaseModel):
    settings: dict[str, Any] = Field(default_factory=dict)


@router.put("/account/defaults")
def put_default(body: DefaultIn, request: Request) -> dict[str, Any]:
    """Save (replace) the member's single default. Settings only; the queue is never saved as a default."""
    member = require_member(request)
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                INSERT INTO member_label_defaults (user_id, settings, updated_at)
                VALUES (:u, CAST(:s AS JSONB), NOW())
                ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings, updated_at = NOW()
                RETURNING updated_at
                """
            ),
            {"u": member["id"], "s": _dump(body.settings)},
        ).fetchone()
    return {"ok": True, "updatedAt": _iso(row.updated_at)}


@router.delete("/account/defaults", status_code=204)
def delete_default(request: Request) -> Response:
    """Reset: remove the saved default so the built-in defaults apply again."""
    member = require_member(request)
    with get_engine().begin() as conn:
        conn.execute(text("DELETE FROM member_label_defaults WHERE user_id = :u"), {"u": member["id"]})
    return Response(status_code=204)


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


@router.post("/account/exports")
def record_export(body: ExportIn, request: Request, response: Response) -> dict[str, Any]:
    """Best-effort count of a label export the member reports, one per event id.

    Counts are client-reported: they record that the member exported, not that
    anything was physically printed. Re-posting the same event is a no-op
    (200, ``recorded: false``); reusing an event id with different details is a conflict.
    Per-part lines land in ``member_export_parts`` for the popularity banner.
    """
    from admin import _origin_guard  # local import: admin imports this module

    _origin_guard(request)
    member = require_member(request)
    event_id = str(body.eventId)
    # Skip a custom-artwork line that slipped through: popularity counts catalog parts only.
    lines = [(line.partId[:120], line.qty) for line in body.partLines if line.partId and not line.partId.startswith("custom-")]
    seen: set[str] = set()
    deduped: list[tuple[str, int]] = []
    for part_id, qty in lines:
        if part_id in seen:
            continue
        seen.add(part_id)
        deduped.append((part_id, qty))
    with get_engine().begin() as conn:
        row = conn.execute(
            text(
                """
                INSERT INTO member_export_events (user_id, event_id, format, label_count)
                VALUES (:u, :e, :f, :n)
                ON CONFLICT (user_id, event_id) DO NOTHING
                RETURNING created_at
                """
            ),
            {"u": member["id"], "e": event_id, "f": body.format, "n": body.labelCount},
        ).fetchone()
        if row is None:
            existing = conn.execute(
                text(
                    "SELECT format, label_count, created_at FROM member_export_events "
                    "WHERE user_id = :u AND event_id = :e"
                ),
                {"u": member["id"], "e": event_id},
            ).fetchone()
            if existing is None or existing.format != body.format or existing.label_count != body.labelCount:
                raise HTTPException(status_code=409, detail="This export was already recorded with other details")
            response.status_code = 200
            return {"recorded": False, "eventId": event_id, "createdAt": _iso(existing.created_at)}
        for part_id, qty in deduped:
            conn.execute(
                text(
                    """
                    INSERT INTO member_export_parts (user_id, event_id, part_id, qty)
                    VALUES (:u, :e, :p, :q)
                    ON CONFLICT (user_id, event_id, part_id) DO NOTHING
                    """
                ),
                {"u": member["id"], "e": event_id, "p": part_id, "q": qty},
            )
    response.status_code = 201
    return {"recorded": True, "eventId": event_id, "createdAt": _iso(row.created_at)}
