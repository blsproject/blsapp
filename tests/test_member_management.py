"""Member management and export counting.

Runs the real routes, cookie parsing, origin guard, re-auth window and upstream
HTTP client. Two stand-ins replace external systems so nothing live is touched:

* ``FakeDB`` answers the SQL these routes issue, keeps state in memory, and rolls
  back on error like a transaction would. Unknown SQL fails the test.
* ``upstream`` is a real local HTTP server playing Neon Auth. It records each
  request and returns the status a test configures.

Run with: ``uv run pytest tests/test_member_management.py``
"""

from __future__ import annotations

import copy
import json
import re
import socket
import threading
from collections.abc import Callable
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from starlette.requests import Request

import accounts
import admin
import member_artwork

ORIGIN = "http://localhost:3001"
TOKEN_COOKIE = "__Secure-neon-auth.session_token"


class _Row(SimpleNamespace):
    pass


class _Result:
    def __init__(self, rows: list[Any] | None = None, rowcount: int = 1) -> None:
        self._rows = rows or []
        self.rowcount = rowcount

    def fetchone(self) -> Any:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[Any]:
        return self._rows

    def scalar(self) -> Any:
        return next(iter(vars(self._rows[0]).values())) if self._rows else None

    def scalar_one(self) -> Any:
        return self.scalar()


class FakeDB:
    def __init__(self) -> None:
        self.users: dict[str, dict[str, Any]] = {}
        self.sessions: dict[str, tuple[str, datetime]] = {}
        self.admins: set[str] = set()
        self.suspended: set[str] = set()
        self.pending: dict[str, str] = {}
        self.audit: list[dict[str, Any]] = []
        self.exports: dict[tuple[str, str], dict[str, Any]] = {}
        self.part_lines: dict[tuple[str, str, str], int] = {}
        self.stats_overrides: dict[str, dict[str, Any]] = {}
        self.saved: dict[str, set[str]] = {t: set() for t in ("member_state", "member_label_sets", "member_export_events")}
        self.stats_cutoff: str | None = None
        self.stats_limit = 10
        self.new_parts: set[str] = set()
        self.page_content: dict[tuple[str, str], dict[str, Any]] = {}
        self.fail_cleanup = False
        self.engine = _Engine(self)

    # -- seeding -------------------------------------------------------------------

    def add_user(self, user_id: str, email: str, *, verified: bool = True, admin_role: bool = False) -> None:
        self.users[user_id] = {"name": "Owner", "email": email, "email_verified": verified}
        if admin_role:
            self.admins.add(user_id)

    def sign_in(self, token: str, user_id: str, minutes_old: float = 1.0) -> None:
        self.sessions[token] = (user_id, datetime.now(UTC) - timedelta(minutes=minutes_old))

    def remove_account(self, user_id: str) -> None:
        """What Neon Auth does on removal: the sign-in account and its sessions vanish. App tables are untouched."""
        self.users.pop(user_id, None)
        self.sessions = {t: v for t, v in self.sessions.items() if v[0] != user_id}

    # -- transactions ----------------------------------------------------------------

    def snapshot(self) -> dict[str, Any]:
        return copy.deepcopy(
            {
                "users": self.users,
                "admins": self.admins,
                "suspended": self.suspended,
                "pending": self.pending,
                "audit": self.audit,
                "exports": self.exports,
                "part_lines": self.part_lines,
                "stats_overrides": self.stats_overrides,
                "new_parts": self.new_parts,
                "page_content": self.page_content,
                "saved": self.saved,
            }
        )

    def restore(self, snap: dict[str, Any]) -> None:
        self.users, self.admins, self.suspended = snap["users"], snap["admins"], snap["suspended"]
        self.pending, self.audit, self.exports, self.saved = snap["pending"], snap["audit"], snap["exports"], snap["saved"]
        self.part_lines = snap["part_lines"]
        self.stats_overrides = snap["stats_overrides"]
        self.new_parts = snap["new_parts"]
        self.page_content = snap["page_content"]

    # -- SQL dispatch ------------------------------------------------------------------

    def run(self, raw_sql: str, p: dict[str, Any]) -> _Result:
        sql = " ".join(raw_sql.split())
        if "LEFT JOIN LATERAL" in sql:
            return _Result([self._list_row(uid, user) for uid, user in self.users.items()])
        if "FROM neon_auth.session s" in sql:
            entry = self.sessions.get(p["token"])
            if entry is None:
                return _Result()
            uid, created = entry
            user = self.users[uid]
            return _Result(
                [
                    _Row(
                        id=uid,
                        email=user["email"],
                        name=user["name"],
                        email_verified=user["email_verified"],
                        session_created_at=created,
                        suspended=uid in self.suspended,
                    )
                ]
            )
        if sql.startswith("SELECT image_key FROM part_submissions"):
            return _Result()
        if sql.startswith("DELETE FROM part_submissions"):
            return _Result(rowcount=0)

        if sql.startswith("SELECT COUNT(*) FROM neon_auth"):
            return _Result([_Row(count=len(self.users))])
        if "AS email_verified FROM neon_auth" in sql:
            user = self.users.get(p["u"])
            if user is None:
                return _Result()
            return _Result([_Row(id=p["u"], name=user["name"], email=user["email"], email_verified=user["email_verified"])])
        if "u.email FROM neon_auth" in sql:
            user = self.users.get(p["u"])
            return _Result([_Row(id=p["u"], email=user["email"])]) if user else _Result()
        if sql.startswith("SELECT is_admin FROM member_profiles"):
            return _Result([_Row(is_admin=True)]) if p["u"] in self.admins else _Result()
        if sql.startswith("SELECT tier, is_admin FROM member_profiles"):
            return _Result([_Row(tier="free", is_admin=p["u"] in self.admins)])
        if sql.startswith("SELECT email FROM member_deletions"):
            return _Result([_Row(email=self.pending[p["u"]])]) if p["u"] in self.pending else _Result()
        if sql.startswith("INSERT INTO member_deletions"):
            self.pending.setdefault(p["u"], p["e"])
            return _Result()
        if sql.startswith("DELETE FROM member_deletions"):
            self.pending.pop(p["u"], None)
            return _Result()
        if sql.startswith("INSERT INTO member_profiles (user_id, suspended"):
            (self.suspended.add if p["s"] else self.suspended.discard)(p["u"])
            return _Result()
        if sql.startswith("INSERT INTO admin_audit"):
            self.audit.append({"actor": p["a"], "action": p["act"], "target": p["t"], "detail": json.loads(p["d"])})
            return _Result()
        if sql.startswith("SELECT labels_exported FROM stats_overrides"):
            row = self.stats_overrides.get(p["w"])
            return _Result([_Row(labels_exported=row["labels_exported"])]) if row else _Result()
        if sql.startswith("SELECT labels_exported, exports, members, popular_parts FROM stats_overrides"):
            row = self.stats_overrides.get(p["w"])
            return _Result([_Row(**row)]) if row else _Result()
        if sql.startswith("INSERT INTO stats_overrides"):
            self.stats_overrides[p["w"]] = {
                "labels_exported": p["l"], "exports": p["e"], "members": p["m"],
                "popular_parts": json.loads(p["p"]),
            }
            return _Result()
        if sql.startswith("DELETE FROM stats_overrides"):
            if 'WHERE "window" = :w' in sql:
                removed = self.stats_overrides.pop(p["w"], None)
                return _Result(rowcount=1 if removed else 0)
            count = len(self.stats_overrides)
            self.stats_overrides.clear()
            return _Result(rowcount=count)
        if sql.startswith("DELETE FROM member_export_parts"):
            if "WHERE user_id = :u" in sql:
                keys = [key for key in self.part_lines if key[0] == p["u"]]
                for key in keys:
                    self.part_lines.pop(key, None)
                return _Result(rowcount=len(keys))
            count = len(self.part_lines)
            self.part_lines.clear()
            return _Result(rowcount=count)
        if sql.startswith("DELETE FROM member_export_events"):
            if "WHERE user_id = :u" in sql:
                keys = [key for key in self.exports if key[0] == p["u"]]
                for key in keys:
                    self.exports.pop(key, None)
                self.saved["member_export_events"].discard(p["u"])
                self.part_lines = {key: value for key, value in self.part_lines.items() if key[0] != p["u"]}
                return _Result(rowcount=len(keys))
            count = len(self.exports)
            self.exports.clear()
            return _Result(rowcount=count)
        if sql.startswith("DELETE FROM member_"):
            table = sql.split()[2]
            if table == "member_state" and self.fail_cleanup:
                raise SQLAlchemyError("simulated database failure")
            if table == "member_export_events":
                keys = [key for key in self.exports if key[0] == p["u"]]
                for key in keys:
                    self.exports.pop(key, None)
                self.part_lines = {key: value for key, value in self.part_lines.items() if key[0] != p["u"]}
            if table == "member_parts":
                self.part_lines = {key: value for key, value in self.part_lines.items() if key[0] != p["u"]}
            if table == "member_profiles":
                self.admins.discard(p["u"])
                self.suspended.discard(p["u"])
            elif table in self.saved:
                self.saved[table].discard(p["u"])
            return _Result(rowcount=1)
        if sql.startswith("INSERT INTO member_export_events"):
            key = (p["u"], p["e"])
            if key in self.exports:
                return _Result()
            created = datetime.now(UTC)
            self.exports[key] = {"format": p["f"], "label_count": p["n"], "created_at": created}
            return _Result([_Row(created_at=created)])
        if sql.startswith("SELECT format, label_count, created_at FROM member_export_events"):
            found = self.exports.get((p["u"], p["e"]))
            return _Result([_Row(**found)]) if found else _Result()
        if sql.startswith("INSERT INTO member_export_parts"):
            key = (p["u"], p["e"], p["p"])
            self.part_lines.setdefault(key, p["q"])
            return _Result()
        if "FROM member_export_parts p" in sql:
            cutoff = self._cutoff_from_sql(sql)
            agg: dict[str, dict[str, int]] = {}
            for (u, e, part), qty in self.part_lines.items():
                event = self.exports.get((u, e))
                if event is None:
                    continue
                created = event["created_at"]
                if cutoff is not None and created.isoformat() < cutoff:
                    continue
                row = agg.setdefault(part, {"qty": 0, "exports": 0})
                row["qty"] += qty
                row["exports"] += 1
            ordered = sorted(agg.items(), key=lambda kv: (-kv[1]["qty"], kv[0]))[: self.stats_limit]
            return _Result([_Row(part_id=part, qty=v["qty"], exports=v["exports"]) for part, v in ordered])
        if "SUM(e.label_count)" in sql and "COUNT(DISTINCT e.user_id)" in sql:
            cutoff = self._cutoff_from_sql(sql)
            labels = exports = 0
            members: set[str] = set()
            for (u, e), event in self.exports.items():
                if cutoff is not None and event["created_at"].isoformat() < cutoff:
                    continue
                labels += event["label_count"]
                exports += 1
                members.add(u)
            return _Result([_Row(labels=labels, exports=exports, members=len(members))])
        if sql.startswith("SELECT part_id, name, cat, hidden, deleted, image_hidden, is_new FROM part_overrides"):
            rows = [
                _Row(part_id=pid, name=None, cat=None, hidden=False, deleted=False, image_hidden=False, is_new=True)
                for pid in self.new_parts
            ]
            return _Result(rows)
        if sql.startswith("SELECT name, hidden, deleted FROM category_overrides"):
            return _Result()
        if "FROM catalog_artwork WHERE status = 'active'" in sql:
            return _Result()
        if sql.startswith("SELECT key, kind, value, image_key FROM page_content"):
            rows = [
                _Row(key=k, kind=v["kind"], value=v["value"], image_key=v.get("image_key"))
                for (page, k), v in self.page_content.items()
                if page == p["p"]
            ]
            return _Result(rows)
        if sql.startswith("SELECT image_key FROM page_content"):
            row = self.page_content.get((p["p"], p["k"]))
            return _Result([_Row(image_key=row.get("image_key"))]) if row else _Result()
        if sql.startswith("SELECT value FROM page_content"):  # previous text, read before an edit
            row = self.page_content.get((p["p"], p["k"]))
            return _Result([_Row(value=row["value"])]) if row and row["kind"] == "text" else _Result()
        if sql.startswith("INSERT INTO page_content"):
            entry = self.page_content.setdefault((p["p"], p["k"]), {"kind": "text", "value": "", "image_key": None})
            entry["kind"] = "image" if "kind = 'image'" in sql or "'image', ''" in sql else "text"
            if "kind = 'image'" in sql:
                entry["kind"] = "image"
                entry["image_key"] = p.get("ik")
            else:
                entry["value"] = p["v"]
            return _Result()
        if sql.startswith("DELETE FROM page_content"):
            row = self.page_content.pop((p["p"], p["k"]), None)
            return _Result([_Row(image_key=row.get("image_key"))]) if row else _Result()
        raise AssertionError(f"unexpected SQL: {sql[:120]}")

    def _cutoff_from_sql(self, sql: str) -> str | None:
        """Turn ``created_at > NOW() - INTERVAL '7 days'`` into a comparable ISO timestamp."""
        match = re.search(r"INTERVAL '(\d+) days'", sql)
        if not match:
            return self.stats_cutoff
        cutoff = datetime.now(UTC) - timedelta(days=int(match.group(1)))
        return cutoff.isoformat()

    def _list_row(self, uid: str, user: dict[str, Any]) -> _Row:
        exports = [v for (u, _), v in self.exports.items() if u == uid]
        return _Row(
            id=uid,
            name=user["name"],
            email=user["email"],
            created_at=None,
            email_verified=user["email_verified"],
            last_sign_in_at=None,
            tier="free",
            is_admin=uid in self.admins,
            suspended=uid in self.suspended,
            labels_exported=sum(e["label_count"] for e in exports),
            export_count=len(exports),
            last_export_at=max((e["created_at"] for e in exports), default=None),
        )


class _Conn:
    def __init__(self, db: FakeDB) -> None:
        self.db = db

    def execute(self, stmt: Any, params: dict[str, Any] | None = None) -> _Result:
        return self.db.run(str(stmt), params or {})


class _Engine:
    def __init__(self, db: FakeDB) -> None:
        self.db = db

    @contextmanager
    def connect(self):
        yield _Conn(self.db)

    @contextmanager
    def begin(self):
        snap = self.db.snapshot()
        try:
            yield _Conn(self.db)
        except Exception:
            self.db.restore(snap)
            raise


class _Upstream:
    """Neon Auth stand-in. Successful admin/update-user and admin/remove-user calls change ``db`` like Neon would.

    ``respond(..., effect=fn)`` runs ``fn`` before answering, whatever the status, to model
    upstream state changes that do not match the status (for example a 404 for an account that is already gone).
    """

    def __init__(self) -> None:
        self.routes: dict[str, tuple[int, dict[str, Any]]] = {}
        self.effects: dict[str, Callable[[], None]] = {}
        self.calls: list[dict[str, Any]] = []
        self.db: FakeDB | None = None

    def respond(self, path: str, status: int, body: dict[str, Any] | None = None, effect: Callable[[], None] | None = None) -> None:
        self.routes[path] = (status, body or {})
        if effect is None:
            self.effects.pop(path, None)
        else:
            self.effects[path] = effect

    def paths(self) -> list[str]:
        return [c["path"] for c in self.calls]


def _apply_upstream(db: FakeDB, path: str, body: dict[str, Any]) -> None:
    if path == "admin/update-user":
        user = db.users.get(body["userId"])
        if user is not None:
            data = body["data"]
            user["name"] = data.get("name", user["name"])
            user["email"] = data.get("email", user["email"])
            user["email_verified"] = data.get("emailVerified", user["email_verified"])
    elif path == "admin/remove-user":
        db.remove_account(body["userId"])


def _upstream_handler(fake: _Upstream) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def _serve(self, body: Any) -> None:
            path = self.path.split("?", 1)[0].removeprefix("/auth/")
            fake.calls.append(
                {"path": path, "method": self.command, "cookie": self.headers.get("Cookie"), "origin": self.headers.get("Origin"), "body": body}
            )
            status, payload = fake.routes.get(path, (200, {}))
            if path in fake.effects:
                fake.effects[path]()
            elif status < 300 and fake.db is not None:
                _apply_upstream(fake.db, path, body)
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            self._serve(json.loads(self.rfile.read(length) or b"{}"))

        def do_GET(self) -> None:
            self._serve({})

        def log_message(self, *args: Any) -> None:
            return

    return Handler


@pytest.fixture
def db(monkeypatch) -> FakeDB:
    fake = FakeDB()
    monkeypatch.setattr(accounts, "get_engine", lambda: fake.engine)
    monkeypatch.setattr(admin, "_db", lambda: fake.engine)
    # Synced artwork lives in its own table and the bucket: record purges instead of touching either.
    monkeypatch.setattr(member_artwork, "ensure_schema", lambda: None)

    def purge(conn: Any, user_id: str) -> None:
        if fake.fail_art_purge:
            raise member_artwork.StorageError("bucket down")
        fake.art_purged.append(user_id)

    monkeypatch.setattr(member_artwork, "purge_member", purge)
    fake.fail_art_purge = False
    fake.art_purged = []
    monkeypatch.delenv("WORKSHOP_CUSTOM_DOMAIN", raising=False)
    fake.add_user("admin-1", "admin@example.com", admin_role=True)
    fake.sign_in("admin-tok", "admin-1")
    fake.add_user("member-1", "member@example.com")
    fake.sign_in("member-tok", "member-1")
    return fake


@pytest.fixture
def upstream(monkeypatch, db) -> _Upstream:
    fake = _Upstream()
    fake.db = db
    server = ThreadingHTTPServer(("127.0.0.1", 0), _upstream_handler(fake))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("DB05E23778_NEON_AUTH_URL", f"http://127.0.0.1:{server.server_port}/auth")
    yield fake
    server.shutdown()
    server.server_close()


@pytest.fixture
def client() -> TestClient:
    application = FastAPI()
    application.include_router(admin.router)
    application.include_router(admin.public_router)
    application.include_router(accounts.router)
    return TestClient(application)


def _headers(token: str = "admin-tok") -> dict[str, str]:
    return {"Origin": ORIGIN, "Cookie": f"{TOKEN_COOKIE}={token}.sig"}


def _request(cookie: str) -> Request:
    return Request({"type": "http", "headers": [(b"cookie", cookie.encode())]})


# -- auth, origin, re-auth and target guards ---------------------------------------------


def test_signed_out_mutations_are_unauthorized(client, db, upstream):
    res = client.put("/api/admin/users/member-1/account", json={"name": "A", "email": "a@example.com"}, headers={"Origin": ORIGIN})
    assert res.status_code == 401
    assert upstream.calls == []


def test_non_admin_is_forbidden_from_every_mutation(client, db, upstream):
    member = _headers("member-tok")
    calls = [
        ("put", "/api/admin/users/admin-1/account", {"name": "X", "email": "x@example.com"}),
        ("post", "/api/admin/users/member-1/verification-email", {}),
        ("post", "/api/admin/users/member-1/revoke-sessions", {}),
        ("post", "/api/admin/users/member-1/suspension", {"suspended": True}),
    ]
    for method, path, body in calls:
        res = getattr(client, method)(path, json=body, headers=member)
        assert res.status_code == 403, path
        assert res.json()["detail"] == "Admin access required"
    assert upstream.calls == []


def test_stale_session_is_refused_before_any_upstream_call(client, db, upstream):
    db.sign_in("stale-tok", "admin-1", minutes_old=61)
    res = client.post("/api/admin/users/member-1/revoke-sessions", json={}, headers=_headers("stale-tok"))
    assert res.status_code == 403
    assert res.json()["detail"] == "Recent sign-in required"
    assert upstream.calls == []


def test_cross_origin_mutation_is_blocked_before_auth(client, db, upstream):
    res = client.post(
        "/api/admin/users/member-1/revoke-sessions",
        json={},
        headers={"Origin": "https://evil.example", "Cookie": f"{TOKEN_COOKIE}=admin-tok.sig"},
    )
    assert res.status_code == 403
    assert upstream.calls == []


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("put", "/api/admin/users/admin-1/account", {"name": "Owner", "email": "owner@example.com"}),
        ("post", "/api/admin/users/admin-1/revoke-sessions", {}),
        ("post", "/api/admin/users/admin-1/suspension", {"suspended": True}),
    ],
)
def test_admin_cannot_change_own_account(client, db, upstream, method, path, body):
    res = getattr(client, method)(path, json=body, headers=_headers())
    assert res.status_code == 403
    assert "own account" in res.json()["detail"]
    assert upstream.calls == []


def test_admin_cannot_delete_own_account(client, db, upstream):
    res = client.request("DELETE", "/api/admin/users/admin-1", json={"confirmEmail": "admin@example.com"}, headers=_headers())
    assert res.status_code == 403
    assert "admin-1" in db.users and upstream.calls == []


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("put", "/api/admin/users/admin-2/account", {"name": "Other", "email": "other@example.com"}),
        ("post", "/api/admin/users/admin-2/revoke-sessions", {}),
        ("post", "/api/admin/users/admin-2/suspension", {"suspended": True}),
    ],
)
def test_other_app_admin_is_protected(client, db, upstream, method, path, body):
    db.add_user("admin-2", "second@example.com", admin_role=True)
    res = getattr(client, method)(path, json=body, headers=_headers())
    assert res.status_code == 403
    assert "Admin accounts" in res.json()["detail"]
    assert upstream.calls == []
    assert "admin-2" not in db.suspended


def test_other_app_admin_cannot_be_deleted(client, db, upstream):
    db.add_user("admin-2", "second@example.com", admin_role=True)
    res = client.request("DELETE", "/api/admin/users/admin-2", json={"confirmEmail": "second@example.com"}, headers=_headers())
    assert res.status_code == 403
    assert "admin-2" in db.users and upstream.calls == []


def test_unknown_target_is_not_found(client, db, upstream):
    res = client.post("/api/admin/users/ghost/revoke-sessions", json={}, headers=_headers())
    assert res.status_code == 404
    assert upstream.calls == []


# -- account edit ---------------------------------------------------------------------------


def test_email_change_sends_unverified_flag_with_normalised_values(client, db, upstream):
    upstream.respond("admin/update-user", 200, {"user": {}})
    res = client.put(
        "/api/admin/users/member-1/account",
        json={"name": "  Ada   Lovelace ", "email": "  New@Example.COM "},
        headers=_headers(),
    )
    assert res.status_code == 200
    assert res.json() == {"id": "member-1", "name": "Ada Lovelace", "email": "new@example.com", "emailVerified": False}
    assert upstream.calls[0]["path"] == "admin/update-user"
    assert upstream.calls[0]["body"] == {
        "userId": "member-1",
        "data": {"name": "Ada Lovelace", "email": "new@example.com", "emailVerified": False},
    }
    assert db.audit[-1]["action"] == "user.account"
    assert db.audit[-1]["detail"] == {"fields": ["email", "emailVerified", "name"]}


def test_name_only_change_does_not_reset_verification(client, db, upstream):
    upstream.respond("admin/update-user", 200, {})
    res = client.put(
        "/api/admin/users/member-1/account",
        json={"name": "Renamed", "email": "MEMBER@example.com"},
        headers=_headers(),
    )
    assert res.status_code == 200
    assert res.json()["emailVerified"] is True
    assert upstream.calls[0]["body"] == {"userId": "member-1", "data": {"name": "Renamed"}}


@pytest.mark.parametrize("email", ["", "no-at-sign", "a@b", "x" * 250 + "@example.com", "two @example.com"])
def test_invalid_email_is_rejected_without_upstream_call(client, db, upstream, email):
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": email}, headers=_headers())
    assert res.status_code == 422
    assert upstream.calls == []


def test_email_change_reported_success_but_not_applied_fails_clearly(client, db, upstream):
    upstream.respond("admin/update-user", 200, {}, effect=lambda: None)  # Neon says OK, changes nothing
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": "new@example.com"}, headers=_headers())
    assert res.status_code == 502
    assert "Nothing was recorded" in res.json()["detail"]
    assert db.users["member-1"]["email"] == "member@example.com"
    assert db.audit == []


def test_email_change_that_keeps_verified_flag_is_not_recorded(client, db, upstream):
    def name_only() -> None:
        db.users["member-1"]["name"] = "Ada"  # email and verified flag left as they were

    upstream.respond("admin/update-user", 200, {}, effect=name_only)
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": "new@example.com"}, headers=_headers())
    assert res.status_code == 502
    assert db.audit == []


def test_applied_edit_is_reported_from_the_managed_row(client, db, upstream):
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": "new@example.com"}, headers=_headers())
    assert res.status_code == 200
    assert db.users["member-1"] == {"name": "Ada", "email": "new@example.com", "email_verified": False}
    assert res.json() == {"id": "member-1", "name": "Ada", "email": "new@example.com", "emailVerified": False}
    assert db.audit[-1]["action"] == "user.account"


def test_blank_name_is_rejected(client, db, upstream):
    res = client.put("/api/admin/users/member-1/account", json={"name": "   ", "email": "a@example.com"}, headers=_headers())
    assert res.status_code == 422
    assert upstream.calls == []


def test_upstream_403_is_actionable_and_grants_nothing(client, db, upstream):
    upstream.respond("admin/update-user", 403, {"message": "forbidden"})
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": "a@example.com"}, headers=_headers())
    assert res.status_code == 403
    assert "Neon console" in res.json()["detail"]
    assert "Neon Auth admin role" in res.json()["detail"]
    assert upstream.paths() == ["admin/update-user"]
    assert db.audit == []


def test_upstream_server_error_is_sanitised(client, db, upstream):
    upstream.respond("admin/update-user", 500, {"token": "leaked-secret"})
    res = client.put("/api/admin/users/member-1/account", json={"name": "Ada", "email": "a@example.com"}, headers=_headers())
    assert res.status_code == 502
    assert "leaked-secret" not in res.text
    assert db.audit == []


def test_unreachable_upstream_returns_502(client, db, monkeypatch):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        closed_port = probe.getsockname()[1]
    monkeypatch.setenv("DB05E23778_NEON_AUTH_URL", f"http://127.0.0.1:{closed_port}/auth")
    res = client.post("/api/admin/users/member-1/revoke-sessions", json={}, headers=_headers())
    assert res.status_code == 502
    assert "unreachable" in res.json()["detail"]


def test_only_session_cookie_is_forwarded_upstream(client, db, upstream):
    upstream.respond("admin/revoke-user-sessions", 200, {"success": True})
    headers = {"Origin": ORIGIN, "Cookie": f"_ga=1; {TOKEN_COOKIE}=admin-tok.sig; theme=dark"}
    res = client.post("/api/admin/users/member-1/revoke-sessions", json={}, headers=headers)
    assert res.status_code == 200
    assert upstream.calls[0]["cookie"] == f"{TOKEN_COOKIE}=admin-tok.sig"
    assert upstream.calls[0]["origin"] == ORIGIN


def test_cookie_helper_ignores_unrelated_cookies():
    assert accounts.auth_cookie_header(_request("a=1; neon-auth.session_token=t.s; b=2")) == "neon-auth.session_token=t.s"
    assert accounts.auth_cookie_header(_request("a=1")) == ""


# -- browser Neon Auth proxy allowlist ---------------------------------------------------------

ADMIN_BYPASS = [
    "admin/remove-user",
    "admin/update-user",
    "admin/revoke-user-sessions",
    "admin/delete-user",
    "admin/ban-user",
    "admin/list-users",
    "admin/set-user-password",
]

TRAVERSAL_VARIANTS = [
    "sign-in/email/../../admin/remove-user",
    "sign-in/email/..%2F..%2Fadmin%2Fremove-user",
    "sign-in%2Femail%2F..%2F..%2Fadmin%2Fremove-user",
    "sign-in/email%2F..%2F..%2Fadmin/remove-user",
    "admin%2Fremove-user",
    "admin%2fremove-user",
    "admin//remove-user",
    "/admin/remove-user",
    "admin/remove-user/",
    "sign-in/email/",
    "SIGN-IN/EMAIL",
    "sign-in%2Femail",
]


def _proxy_call(client, method: str, path: str):
    headers = {"Origin": ORIGIN, "Cookie": f"{TOKEN_COOKIE}=admin-tok.sig"}
    return client.request(method, f"/api/neon-auth/{path}", json={} if method != "GET" else None, headers=headers)


@pytest.mark.parametrize("method", ["POST", "PUT", "DELETE", "PATCH", "GET"])
@pytest.mark.parametrize("path", ADMIN_BYPASS)
def test_neon_auth_proxy_blocks_admin_endpoints(client, db, upstream, method, path):
    res = _proxy_call(client, method, path)
    assert res.status_code == 404
    assert upstream.calls == []
    assert "admin-1" in db.users and "member-1" in db.users


@pytest.mark.parametrize("path", TRAVERSAL_VARIANTS)
def test_neon_auth_proxy_blocks_traversal_and_encoding_variants(client, db, upstream, path):
    for method in ("POST", "GET", "DELETE"):
        assert _proxy_call(client, method, path).status_code == 404, (method, path)
    assert upstream.calls == []
    assert "member-1" in db.users


@pytest.mark.parametrize(
    "path",
    [
        "/admin/remove-user",
        "admin/remove-user",
        "sign-in/email/../admin/remove-user",
        "admin%2Fremove-user",
        "sign-in%2Femail",
        "sign-in/email/",
        "..",
        "sign-in/../sign-in/email",
    ],
)
def test_route_validator_is_exact_and_rejects_encoded_forms(path):
    assert not accounts.browser_auth_route_allowed("POST", path, path)


def test_route_validator_rejects_method_mismatch():
    assert not accounts.browser_auth_route_allowed("GET", "sign-in/email", "sign-in/email")
    assert not accounts.browser_auth_route_allowed("POST", "get-session", "get-session")


@pytest.mark.parametrize(
    "method,path",
    [
        ("POST", "sign-in/email"),
        ("POST", "sign-up/email"),
        ("POST", "sign-out"),
        ("GET", "get-session"),
        ("POST", "email-otp/send-verification-otp"),
        ("POST", "email-otp/verify-email"),
        ("POST", "send-verification-email"),
    ],
)
def test_browser_auth_routes_still_reach_neon(client, db, upstream, method, path):
    upstream.respond(path, 200, {"ok": True})
    res = client.request(method, f"/api/neon-auth/{path}", json={} if method != "GET" else None, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    assert upstream.calls[-1]["path"] == path
    assert upstream.calls[-1]["body"] == {}


def test_browser_sign_in_body_is_forwarded_unchanged(client, db, upstream):
    upstream.respond("sign-in/email", 200, {"ok": True})
    res = client.post("/api/neon-auth/sign-in/email", json={"email": "member@example.com", "password": "pw"}, headers={"Origin": ORIGIN})
    assert res.status_code == 200
    assert upstream.calls[-1]["body"] == {"email": "member@example.com", "password": "pw"}


def test_otp_verification_is_forwarded_to_neon(client, db, upstream):
    upstream.respond("email-otp/verify-email", 200, {})
    res = client.post(
        "/api/neon-auth/email-otp/verify-email",
        json={"email": "member@example.com", "otp": "123456"},
        headers={"Origin": ORIGIN},
    )
    assert res.status_code == 200
    assert upstream.paths() == ["email-otp/verify-email"]


# -- verification, sessions, suspension ---------------------------------------------------


def test_resend_verification_uses_email_otp_with_target_address(client, db, upstream):
    upstream.respond("email-otp/send-verification-otp", 200, {"success": True})
    res = client.post("/api/admin/users/member-1/verification-email", json={}, headers=_headers())
    assert res.status_code == 200
    assert upstream.calls[0]["body"] == {"email": "member@example.com", "type": "email-verification"}
    assert db.audit[-1]["action"] == "user.verification_email"


def test_admin_may_resend_their_own_verification_email(client, db, upstream):
    res = client.post("/api/admin/users/admin-1/verification-email", json={}, headers=_headers())
    assert res.status_code == 200
    assert upstream.calls[0]["body"]["email"] == "admin@example.com"


def test_revoke_sessions_calls_admin_endpoint(client, db, upstream):
    res = client.post("/api/admin/users/member-1/revoke-sessions", json={}, headers=_headers())
    assert res.status_code == 200
    assert upstream.calls[0]["path"] == "admin/revoke-user-sessions"
    assert upstream.calls[0]["body"] == {"userId": "member-1"}
    assert db.audit[-1]["action"] == "user.revoke_sessions"


def test_suspension_is_reversible_and_audited(client, db, upstream):
    res = client.post("/api/admin/users/member-1/suspension", json={"suspended": True}, headers=_headers())
    assert res.status_code == 200 and res.json() == {"id": "member-1", "suspended": True}
    assert "member-1" in db.suspended
    res = client.post("/api/admin/users/member-1/suspension", json={"suspended": False}, headers=_headers())
    assert res.json()["suspended"] is False
    assert "member-1" not in db.suspended
    assert [e["detail"] for e in db.audit] == [{"suspended": True}, {"suspended": False}]
    assert upstream.calls == []


def test_suspended_member_is_refused_fresh_on_every_request(client, db):
    db.suspended.add("member-1")
    res = client.get("/api/account/me", headers={"Cookie": f"{TOKEN_COOKIE}=member-tok.sig"})
    assert res.status_code == 403
    assert res.json()["detail"] == "This account is suspended"


def test_suspended_member_is_a_guest_not_a_member(db):
    db.suspended.add("member-1")
    assert accounts.optional_member(_request(f"{TOKEN_COOKIE}=member-tok.sig")) is None


def test_active_member_passes_suspension_check(db):
    member = accounts.require_member(_request(f"{TOKEN_COOKIE}=member-tok.sig"))
    assert member["id"] == "member-1"


# -- deletion ----------------------------------------------------------------------------------


def _delete(client, user_id: str, confirm: str, token: str = "admin-tok"):
    return client.request("DELETE", f"/api/admin/users/{user_id}", json={"confirmEmail": confirm}, headers=_headers(token))


def _seed_member_data(db: FakeDB, user_id: str) -> None:
    for table in db.saved:
        db.saved[table].add(user_id)
    db.exports[(user_id, "11111111-1111-1111-1111-111111111111")] = {
        "format": "PDF",
        "label_count": 3,
        "created_at": datetime.now(UTC),
    }


def test_delete_requires_exact_email_confirmation(client, db, upstream):
    _seed_member_data(db, "member-1")
    res = _delete(client, "member-1", "Member@Example.com")
    assert res.status_code == 422
    assert upstream.calls == [] and db.pending == {}
    assert "member-1" in db.users and "member-1" in db.saved["member_state"]


def test_upstream_refusal_keeps_all_local_data(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 403, {})
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 403
    assert "Neon console" in res.json()["detail"]
    assert db.pending == {}
    assert "member-1" in db.users
    assert all("member-1" in db.saved[t] for t in db.saved)
    assert upstream.paths() == ["admin/remove-user"]


def test_upstream_outage_keeps_marker_and_local_data(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 503, {})
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 502
    assert db.pending == {"member-1": "member@example.com"}
    assert all("member-1" in db.saved[t] for t in db.saved)


def test_successful_delete_removes_app_state_and_keeps_audit(client, db, upstream):
    _seed_member_data(db, "member-1")
    db.suspended.add("member-1")
    upstream.respond("admin/remove-user", 200, {"success": True})
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 200 and res.json() == {"id": "member-1", "deleted": True}
    assert upstream.calls[0]["body"] == {"userId": "member-1"}
    assert all("member-1" not in db.saved[t] for t in db.saved)
    assert "member-1" not in db.suspended and db.pending == {}
    assert db.audit[-1] == {
        "actor": "admin-1",
        "action": "user.delete",
        "target": "member-1",
        "detail": {"localCleanup": "complete"},
    }
    assert db.art_purged == ["member-1"]


def test_artwork_storage_failure_keeps_data_for_retry(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 200, {})
    db.fail_art_purge = True
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 503
    assert "member-1" in db.saved["member_state"] and db.pending == {"member-1": "member@example.com"}

    db.fail_art_purge = False
    assert _delete(client, "member-1", "member@example.com").status_code == 200
    assert db.art_purged == ["member-1"] and db.pending == {}


def test_retry_completes_cleanup_after_local_failure(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 200, {})
    db.fail_cleanup = True
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 503
    assert db.pending == {"member-1": "member@example.com"}
    assert "member-1" in db.saved["member_state"]
    assert "member-1" not in db.users  # Neon removed the account; the local failure came after

    db.fail_cleanup = False
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 200
    assert upstream.paths() == ["admin/remove-user"]  # no second upstream call
    assert all("member-1" not in db.saved[t] for t in db.saved)
    assert db.pending == {}


def test_retry_after_unknown_outcome_reruns_upstream(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 500, {})
    assert _delete(client, "member-1", "member@example.com").status_code == 502
    upstream.respond("admin/remove-user", 200, {})
    assert _delete(client, "member-1", "member@example.com").status_code == 200
    assert upstream.paths() == ["admin/remove-user", "admin/remove-user"]


def test_remove_404_while_account_exists_keeps_marker_and_data(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 404, {})  # endpoint missing, account still present
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 502
    assert "Neon console" in res.json()["detail"]
    assert "Nothing was removed locally" in res.json()["detail"]
    assert db.pending == {"member-1": "member@example.com"}
    assert "member-1" in db.users
    assert all("member-1" in db.saved[t] for t in db.saved)
    assert not any(e["action"] == "user.delete" for e in db.audit)


def test_remove_404_when_account_already_gone_finishes_cleanup(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 404, {}, effect=lambda: db.remove_account("member-1"))
    res = _delete(client, "member-1", "member@example.com")
    assert res.status_code == 200 and res.json() == {"id": "member-1", "deleted": True}
    assert all("member-1" not in db.saved[t] for t in db.saved)
    assert db.pending == {}
    assert db.audit[-1]["detail"] == {"localCleanup": "complete"}


def test_remove_404_gone_then_cleanup_failure_retries_without_upstream(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 404, {}, effect=lambda: db.remove_account("member-1"))
    db.fail_cleanup = True
    assert _delete(client, "member-1", "member@example.com").status_code == 503
    assert db.pending == {"member-1": "member@example.com"}
    assert all("member-1" in db.saved[t] for t in db.saved)

    db.fail_cleanup = False
    assert _delete(client, "member-1", "member@example.com").status_code == 200
    assert upstream.paths() == ["admin/remove-user"]
    assert db.pending == {} and all("member-1" not in db.saved[t] for t in db.saved)


def test_remove_404_then_console_removal_then_retry_completes(client, db, upstream):
    _seed_member_data(db, "member-1")
    upstream.respond("admin/remove-user", 404, {})
    assert _delete(client, "member-1", "member@example.com").status_code == 502
    db.remove_account("member-1")  # admin removes the account in the Neon console
    assert _delete(client, "member-1", "member@example.com").status_code == 200
    assert upstream.paths() == ["admin/remove-user"]
    assert db.pending == {} and all("member-1" not in db.saved[t] for t in db.saved)


def test_delete_of_unknown_account_is_not_found(client, db, upstream):
    res = _delete(client, "ghost", "ghost@example.com")
    assert res.status_code == 404
    assert upstream.calls == []


# -- member export counts -------------------------------------------------------------------

EVENT = "22222222-2222-2222-2222-222222222222"


def _export(client, body: dict[str, Any], token: str = "member-tok", origin: str = ORIGIN):
    headers = {"Cookie": f"{TOKEN_COOKIE}={token}.sig"}
    if origin:
        headers["Origin"] = origin
    return client.post("/api/account/exports", json=body, headers=headers)


def test_export_requires_a_member_session(client, db):
    res = client.post("/api/account/exports", json={"eventId": EVENT, "labelCount": 5, "format": "PDF"}, headers={"Origin": ORIGIN})
    assert res.status_code == 401
    assert db.exports == {}


def test_export_rejects_cross_origin_before_recording(client, db):
    res = _export(client, {"eventId": EVENT, "labelCount": 5, "format": "PDF"}, origin="https://evil.example")
    assert res.status_code == 403
    assert db.exports == {}


def test_suspended_member_cannot_record_exports(client, db):
    db.suspended.add("member-1")
    res = _export(client, {"eventId": EVENT, "labelCount": 5, "format": "PDF"})
    assert res.status_code == 403
    assert db.exports == {}


def test_export_is_idempotent_per_event(client, db):
    body = {"eventId": EVENT, "labelCount": 40, "format": "LBX"}
    first = _export(client, body)
    assert first.status_code == 201
    assert first.json()["recorded"] is True
    again = _export(client, body)
    assert again.status_code == 200
    assert again.json()["recorded"] is False
    assert again.json()["createdAt"] == first.json()["createdAt"]
    assert len(db.exports) == 1


def test_export_event_reused_with_other_details_conflicts(client, db):
    assert _export(client, {"eventId": EVENT, "labelCount": 40, "format": "LBX"}).status_code == 201
    res = _export(client, {"eventId": EVENT, "labelCount": 41, "format": "LBX"})
    assert res.status_code == 409
    assert db.exports[("member-1", EVENT)]["label_count"] == 40


def test_same_event_id_is_scoped_per_member(client, db):
    db.add_user("member-2", "other@example.com")
    db.sign_in("other-tok", "member-2")
    assert _export(client, {"eventId": EVENT, "labelCount": 2, "format": "PDF"}).status_code == 201
    assert _export(client, {"eventId": EVENT, "labelCount": 2, "format": "PDF"}, token="other-tok").status_code == 201
    assert len(db.exports) == 2


@pytest.mark.parametrize(
    "body",
    [
        {"eventId": "not-a-uuid", "labelCount": 5, "format": "PDF"},
        {"eventId": EVENT, "labelCount": 0, "format": "PDF"},
        {"eventId": EVENT, "labelCount": 20_000_001, "format": "PDF"},
        {"eventId": EVENT, "labelCount": 5, "format": "PNG"},
        {"eventId": EVENT, "labelCount": 5, "format": "PDF", "userId": "member-2"},
    ],
)
def test_export_payload_is_validated(client, db, body):
    assert _export(client, body).status_code == 422
    assert db.exports == {}


def test_export_accepts_the_maximum_label_count(client, db):
    res = _export(client, {"eventId": EVENT, "labelCount": 20_000_000, "format": "PDF"})
    assert res.status_code == 201


def test_user_list_reports_suspension_and_export_usage(client, db):
    _export(client, {"eventId": EVENT, "labelCount": 40, "format": "PDF"})
    _export(client, {"eventId": "33333333-3333-3333-3333-333333333333", "labelCount": 2, "format": "LBX"})
    db.suspended.add("member-1")
    res = client.get("/api/admin/users", headers=_headers())
    assert res.status_code == 200
    row = next(u for u in res.json()["users"] if u["id"] == "member-1")
    assert row["suspended"] is True
    assert row["labelsExported"] == 42
    assert row["exportCount"] == 2
    assert isinstance(row["lastExportAt"], str)
    untouched = next(u for u in res.json()["users"] if u["id"] == "admin-1")
    assert untouched["labelsExported"] == 0 and untouched["exportCount"] == 0
    assert untouched["lastExportAt"] is None and untouched["suspended"] is False
