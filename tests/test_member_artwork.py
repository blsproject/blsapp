"""Member artwork sync: routes, validation, caps, cleanup and the admin switch.

Route tests replace the session, the switch, the repository and the bucket with
in-process fakes, so they run without a database. The repository cleanup test
drives the real ``_Repo.create`` against a scripted connection. A live round trip
against the real database and bucket is opt-in: ``MEMBER_ARTWORK_LIVE=1``.
Run with: ``uv run pytest tests/test_member_artwork.py``
"""

from __future__ import annotations

import base64
import io
import os
import uuid
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from PIL import Image

import admin
import features
import member_artwork as m

LOCAL = {"Origin": "http://localhost:3001"}
MEMBER = {"id": "member-1", "email": "m@example.com", "name": "M"}
SVG = b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 3"><rect width="4" height="3"/></svg>'


def _jpeg(width: int = 40, height: int = 30, fmt: str = "JPEG") -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), "red").save(buf, fmt)
    return buf.getvalue()


def _url(raw: bytes, mime: str = "image/jpeg") -> str:
    return f"data:{mime};base64,{base64.b64encode(raw).decode()}"


def _body(**fields) -> dict:
    body = {"id": "custom-abc123", "name": "My art", "fileName": "art.png", "printData": _url(_jpeg())}
    body.update(fields)
    return body


class FakeRepo:
    def __init__(self) -> None:
        self.created: list[tuple] = []
        self.deleted: list[tuple] = []
        self.keys: dict[tuple, str] = {}
        self.fail: Exception | None = None

    def items(self, user_id):
        return [{"id": "custom-abc123", "name": "A", "fileName": "", "w": 1, "h": 1, "svg": False, "bytes": 9}], 9

    def create(self, *args):
        if self.fail:
            raise self.fail
        self.created.append(args)
        return True, 1, len(args[5]) + len(args[6] or b"")

    def asset_key(self, user_id, art_id, kind):
        return self.keys.get((user_id, art_id, kind))

    def delete(self, user_id, art_id):
        if self.fail:
            raise self.fail
        self.deleted.append((user_id, art_id))


class FakeStore:
    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.deleted: list[str] = []
        self.fail_on: str | None = None

    def put(self, key, body, content_type):
        if self.fail_on and key.endswith(self.fail_on):
            raise m.StorageError("boom")
        self.files[key] = body

    def get(self, key):
        return self.files.get(key)

    def delete(self, key):
        self.deleted.append(key)
        self.files.pop(key, None)


@pytest.fixture
def state(monkeypatch):
    repo, store = FakeRepo(), FakeStore()
    flag = {"on": True}
    caps = {"v": m.DEFAULT_LIMITS}
    monkeypatch.setattr(m, "repo", repo)
    monkeypatch.setattr(m, "store", store)
    monkeypatch.setattr(m, "require_member", lambda request: MEMBER)
    monkeypatch.setattr(m, "sync_enabled", lambda force=False: flag["on"])
    monkeypatch.setattr(m, "limits", lambda force=False: caps["v"])
    return {"repo": repo, "store": store, "flag": flag, "caps": caps}


@pytest.fixture
def client() -> TestClient:
    application = FastAPI()
    application.include_router(m.router)
    application.include_router(admin.router)
    return TestClient(application)


# -- member routes ------------------------------------------------------------------------


def test_list_reports_items_limits_and_no_store(state, client):
    res = client.get("/api/account/artwork")
    assert res.status_code == 200
    data = res.json()
    assert data["enabled"] is True
    assert data["maxPieces"] == 30 and data["maxBytes"] == 5_000_000
    assert data["usedBytes"] == 9 and data["items"][0]["id"] == "custom-abc123"
    assert res.headers["cache-control"] == "private, no-store"


def test_list_while_off_hides_items(state, client):
    state["flag"]["on"] = False
    data = client.get("/api/account/artwork").json()
    assert data["enabled"] is False and data["items"] == []


def test_list_reports_admin_set_caps(state, client):
    state["caps"]["v"] = m.Limits(12, 2_000_000)
    data = client.get("/api/account/artwork").json()
    assert data["maxPieces"] == 12 and data["maxBytes"] == 2_000_000


def test_check_caps_uses_the_given_limits():
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as piece_cap:
        m.check_caps(2, 0, 10, m.Limits(2, 100))
    assert piece_cap.value.status_code == 413
    with pytest.raises(HTTPException) as byte_cap:
        m.check_caps(0, 95, 10, m.Limits(30, 100))
    assert byte_cap.value.status_code == 413
    m.check_caps(1, 80, 10, m.Limits(2, 100))  # exactly at the byte cap is allowed


def test_create_requires_same_origin(state, client):
    assert client.post("/api/account/artwork", json=_body()).status_code == 403
    assert not state["repo"].created


def test_create_stores_measured_jpeg_and_svg(state, client):
    res = client.post("/api/account/artwork", json=_body(svgData=_url(SVG, "image/svg+xml")), headers=LOCAL)
    assert res.status_code == 201, res.text
    user, art_id, name, file_name, size, print_bytes, svg_bytes, caps, target = state["repo"].created[0]
    assert caps == m.DEFAULT_LIMITS
    assert (user, art_id, name, file_name, size) == ("member-1", "custom-abc123", "My art", "art.png", (40, 30))
    assert print_bytes[:2] == b"\xff\xd8" and svg_bytes == SVG
    assert target is None
    assert res.json()["created"] is True


def test_create_stores_target_part_association(state, client):
    res = client.post("/api/account/artwork", json=_body(targetPartId="3001"), headers=LOCAL)
    assert res.status_code == 201, res.text
    assert state["repo"].created[0][8] == "3001"


def test_create_while_off_is_refused(state, client):
    state["flag"]["on"] = False
    res = client.post("/api/account/artwork", json=_body(), headers=LOCAL)
    assert res.status_code == 403 and "turned off" in res.json()["detail"]


@pytest.mark.parametrize(
    ("fields", "status"),
    [
        ({"id": "not-custom"}, 422),
        ({"id": "custom-AB"}, 422),
        ({"printData": _url(_jpeg(fmt="PNG"))}, 422),  # PNG bytes behind a JPEG label
        ({"printData": "data:image/png;base64,AAAA"}, 422),
        ({"printData": "data:image/jpeg;base64,!!!"}, 422),
        ({"printData": _url(_jpeg(1300, 10))}, 422),
        ({"printData": _url(b"\xff\xd8not really")}, 422),
        ({"svgData": _url(b"<svg><script>alert(1)</script></svg>", "image/svg+xml")}, 422),
        ({"svgData": _url(b'<svg onload="x()"></svg>', "image/svg+xml")}, 422),
        ({"svgData": _url(b"<html></html>", "image/svg+xml")}, 422),
        ({"name": "   "}, 422),
        ({"extra": 1}, 422),
    ],
)
def test_create_rejects_bad_input(state, client, fields, status):
    res = client.post("/api/account/artwork", json=_body(**fields), headers=LOCAL)
    assert res.status_code == status, res.text
    assert not state["repo"].created


def test_create_reports_storage_outage(state, client):
    state["repo"].fail = m.StorageError("down")
    res = client.post("/api/account/artwork", json=_body(), headers=LOCAL)
    assert res.status_code == 502


def test_print_file_is_served_privately_with_safe_headers(state, client):
    state["repo"].keys[("member-1", "custom-abc123", "print")] = "k.jpg"
    state["store"].files["k.jpg"] = b"jpegbytes"
    res = client.get("/api/account/artwork/custom-abc123/print")
    assert res.status_code == 200 and res.content == b"jpegbytes"
    assert res.headers["content-type"] == "image/jpeg"
    assert res.headers["cache-control"] == "private, max-age=86400"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert "Cookie" in res.headers["vary"]


def test_svg_file_is_sandboxed_attachment(state, client):
    state["repo"].keys[("member-1", "custom-abc123", "svg")] = "k.svg"
    state["store"].files["k.svg"] = SVG
    res = client.get("/api/account/artwork/custom-abc123/svg")
    assert res.headers["content-disposition"] == "attachment"
    assert "sandbox" in res.headers["content-security-policy"]


@pytest.mark.parametrize("path", ["custom-abc123/thumb", "custom-zzz999/print", "../etc/print"])
def test_unknown_files_are_404(state, client, path):
    assert client.get(f"/api/account/artwork/{path}").status_code == 404


def test_files_are_refused_while_off(state, client):
    state["repo"].keys[("member-1", "custom-abc123", "print")] = "k.jpg"
    state["flag"]["on"] = False
    assert client.get("/api/account/artwork/custom-abc123/print").status_code == 403


def test_delete_is_allowed_while_off(state, client):
    state["flag"]["on"] = False
    res = client.delete("/api/account/artwork/custom-abc123", headers=LOCAL)
    assert res.status_code == 204
    assert state["repo"].deleted == [("member-1", "custom-abc123")]


def test_delete_requires_same_origin(state, client):
    assert client.delete("/api/account/artwork/custom-abc123").status_code == 403
    assert not state["repo"].deleted


# -- caps and repository ------------------------------------------------------------------------


def test_caps():
    caps = m.DEFAULT_LIMITS
    m.check_caps(29, 0, 1, caps)
    m.check_caps(0, 4_000_000, 1_000_000, caps)
    with pytest.raises(HTTPException) as pieces:
        m.check_caps(30, 0, 1, caps)
    assert pieces.value.status_code == 413 and "30 pieces" in pieces.value.detail
    with pytest.raises(HTTPException) as size:
        m.check_caps(1, 4_900_000, 200_000, caps)
    assert size.value.status_code == 413 and "5 MB" in size.value.detail


class _Row:
    def __init__(self, **kw) -> None:
        self.__dict__.update(kw)


class ScriptedConn:
    """Answers the handful of statements ``_Repo.create`` runs."""

    def __init__(self, pieces: int, used: int, exists: bool = False) -> None:
        self.pieces, self.used, self.exists = pieces, used, exists
        self.inserted = False

    def execute(self, statement, params=None):
        sql = str(statement)
        conn = self

        class Result:
            def one(self):
                return _Row(n=conn.pieces, b=conn.used)

            def first(self):
                return (1,) if conn.exists else None

        if "INSERT INTO member_artwork" in sql:
            conn.inserted = True
        return Result()


def _engine(conn):
    class Engine:
        @contextmanager
        def begin(self):
            yield conn

    return Engine()


def test_repo_removes_written_files_when_a_later_put_fails(monkeypatch):
    store = FakeStore()
    store.fail_on = ".svg"
    conn = ScriptedConn(pieces=0, used=0)
    monkeypatch.setattr(m, "store", store)
    monkeypatch.setattr(m, "_db", lambda: _engine(conn))
    with pytest.raises(m.StorageError):
        m._Repo().create("u1", "custom-abc123", "A", "", (1, 1), b"jpg", b"<svg/>", m.DEFAULT_LIMITS)
    # Both keys: each is recorded before its PUT, because a PUT can land and still raise.
    assert store.deleted == ["member-art/u1/custom-abc123.jpg", "member-art/u1/custom-abc123.svg"]
    assert store.files == {}


def test_repo_enforces_caps_before_storing(monkeypatch):
    store = FakeStore()
    conn = ScriptedConn(pieces=30, used=10)
    monkeypatch.setattr(m, "store", store)
    monkeypatch.setattr(m, "_db", lambda: _engine(conn))
    with pytest.raises(HTTPException) as exc:
        m._Repo().create("u1", "custom-abc123", "A", "", (1, 1), b"jpg", None, m.DEFAULT_LIMITS)
    assert exc.value.status_code == 413
    assert not conn.inserted and store.files == {}


def test_repo_leaves_existing_id_untouched(monkeypatch):
    store = FakeStore()
    conn = ScriptedConn(pieces=30, used=10, exists=True)  # at the cap, but a resend is not a new piece
    monkeypatch.setattr(m, "store", store)
    monkeypatch.setattr(m, "_db", lambda: _engine(conn))
    assert m._Repo().create("u1", "custom-abc123", "A", "", (1, 1), b"jpg", None, m.DEFAULT_LIMITS) == (False, 30, 10)
    assert not conn.inserted and store.files == {}


def test_storage_keys_reject_odd_account_ids():
    with pytest.raises(HTTPException):
        m._key("../x", "custom-abc123", "jpg")


# -- admin switch ----------------------------------------------------------------------------


def _sign_in(monkeypatch, *, admin_role: bool = True, minutes_old: float = 1) -> None:
    member = {"id": "admin-1", "email": "o@example.com", "name": "O",
              "sessionCreatedAt": datetime.now(UTC) - timedelta(minutes=minutes_old)}
    monkeypatch.setattr(admin, "require_member", lambda request: member)
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: admin_role)


SUMMARY = {"enabled": True, "brandChoiceEnabled": True, "limits": {"pieces": 30, "bytes": 5_000_000},
           "usage": {"members": 2, "pieces": 3, "bytes": 1234}, "top": []}


@pytest.fixture
def switch(monkeypatch):
    calls: dict[str, list] = {"set": [], "audit": []}
    monkeypatch.setattr(m, "admin_summary", lambda: SUMMARY)
    monkeypatch.setattr(m, "ensure_schema", lambda: None)
    monkeypatch.setattr(m, "set_sync_enabled", lambda conn, enabled, actor: calls["set"].append((enabled, actor)))
    monkeypatch.setattr(admin, "_audit", lambda conn, actor, action, target, detail: calls["audit"].append(action))
    monkeypatch.setattr(admin, "_db", lambda: _engine(object()))
    return calls


def test_admin_reads_switch_and_usage(monkeypatch, switch, client):
    _sign_in(monkeypatch)
    res = client.get("/api/admin/artwork-sync")
    assert res.status_code == 200 and res.json() == SUMMARY
    assert res.headers["cache-control"] == "no-store"


def test_non_admin_cannot_read_or_flip(monkeypatch, switch, client):
    _sign_in(monkeypatch, admin_role=False)
    assert client.get("/api/admin/artwork-sync").status_code == 403
    assert client.put("/api/admin/artwork-sync", json={"enabled": False}, headers=LOCAL).status_code == 403
    assert switch["set"] == []


def test_admin_turns_sync_off_with_audit(monkeypatch, switch, client):
    _sign_in(monkeypatch)
    res = client.put("/api/admin/artwork-sync", json={"enabled": False}, headers=LOCAL)
    assert res.status_code == 200, res.text
    assert switch["set"] == [(False, "admin-1")]
    assert switch["audit"] == ["artwork-sync.disable"]


def test_switch_needs_fresh_session_origin_and_strict_body(monkeypatch, switch, client):
    _sign_in(monkeypatch, minutes_old=61)
    assert client.put("/api/admin/artwork-sync", json={"enabled": True}, headers=LOCAL).status_code == 403
    _sign_in(monkeypatch)
    assert client.put("/api/admin/artwork-sync", json={"enabled": True}).status_code == 403
    assert client.put("/api/admin/artwork-sync", json={"enabled": True, "x": 1}, headers=LOCAL).status_code == 422
    assert switch["set"] == []


# -- admin artwork caps ---------------------------------------------------------------------


@pytest.fixture
def caps(monkeypatch):
    saved: list[tuple] = []
    monkeypatch.setattr(m, "limits", lambda force=False: m.Limits(30, 5_000_000))
    monkeypatch.setattr(m, "set_limits", lambda conn, value, actor: saved.append((value, actor)))
    return saved


def test_admin_sets_artwork_caps_with_audit(monkeypatch, switch, caps, client):
    _sign_in(monkeypatch)
    res = client.put("/api/admin/artwork-limits", json={"pieces": 50, "bytes": 8_000_000}, headers=LOCAL)
    assert res.status_code == 200, res.text
    assert caps == [(m.Limits(50, 8_000_000), "admin-1")]
    assert switch["audit"] == ["artwork-limits.update"]


def test_artwork_caps_are_admin_only_and_bounded(monkeypatch, switch, caps, client):
    _sign_in(monkeypatch, admin_role=False)
    assert client.put("/api/admin/artwork-limits", json={"pieces": 50, "bytes": 8_000_000}, headers=LOCAL).status_code == 403
    _sign_in(monkeypatch)
    bad_bodies = (
        {"pieces": 0, "bytes": 5_000_000},  # no pieces at all
        {"pieces": 1001, "bytes": 5_000_000},
        {"pieces": 30, "bytes": 1_000},  # below one full piece
        {"pieces": 30, "bytes": 500_000_000},
        {"pieces": 30},
        {"pieces": 30, "bytes": 5_000_000, "x": 1},
    )
    for body in bad_bodies:
        assert client.put("/api/admin/artwork-limits", json=body, headers=LOCAL).status_code == 422, body
    assert caps == [] and switch["audit"] == []


# -- brand label choice switch (features.py, shares app_settings) -----------------------------


@pytest.fixture
def brand(monkeypatch, switch):
    calls: list = []
    monkeypatch.setattr(features, "set_brand_label_choice", lambda conn, enabled, actor: calls.append((enabled, actor)))
    monkeypatch.setattr(features, "brand_label_choice", lambda force=False: False)
    return calls


def test_admin_reads_brand_switch(monkeypatch, brand, client):
    _sign_in(monkeypatch)
    res = client.get("/api/admin/brand-label-choice")
    assert res.status_code == 200 and res.json() == {"enabled": False}
    assert res.headers["cache-control"] == "no-store"


def test_admin_turns_brand_choice_on_with_audit(monkeypatch, brand, switch, client):
    _sign_in(monkeypatch)
    res = client.put("/api/admin/brand-label-choice", json={"enabled": True}, headers=LOCAL)
    assert res.status_code == 200 and res.json() == {"enabled": True}
    assert brand == [(True, "admin-1")]
    assert switch["audit"] == ["brand-label-choice.enable"]
    client.put("/api/admin/brand-label-choice", json={"enabled": False}, headers=LOCAL)
    assert switch["audit"][-1] == "brand-label-choice.disable"


def test_brand_switch_guards(monkeypatch, brand, client):
    _sign_in(monkeypatch, admin_role=False)
    assert client.get("/api/admin/brand-label-choice").status_code == 403
    assert client.put("/api/admin/brand-label-choice", json={"enabled": True}, headers=LOCAL).status_code == 403
    _sign_in(monkeypatch, minutes_old=61)
    assert client.put("/api/admin/brand-label-choice", json={"enabled": True}, headers=LOCAL).status_code == 403
    _sign_in(monkeypatch)
    assert client.put("/api/admin/brand-label-choice", json={"enabled": True}).status_code == 403
    assert client.put("/api/admin/brand-label-choice", json={"enabled": True, "x": 1}, headers=LOCAL).status_code == 422
    assert brand == []


def test_brand_choice_defaults_off(monkeypatch):
    class Conn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, *a, **k):
            class R:
                def fetchone(self):
                    return None

            return R()

    class Engine:
        def connect(self):
            return Conn()

    monkeypatch.setattr(features, "_cache", None)
    monkeypatch.setattr(m, "_db", lambda: Engine())
    assert features.brand_label_choice(force=True) is False


# -- live round trip (opt-in) ------------------------------------------------------------------


@pytest.mark.skipif(os.environ.get("MEMBER_ARTWORK_LIVE") != "1", reason="set MEMBER_ARTWORK_LIVE=1 to use the real DB and bucket")
def test_live_round_trip():
    from accounts import get_engine

    uid = "pytest-" + uuid.uuid4().hex[:12]
    try:
        assert m.repo.create(uid, "custom-live-1", "Live", "", (40, 30), _jpeg(), SVG, m.DEFAULT_LIMITS)[0] is True
        assert m.repo.create(uid, "custom-live-1", "Live", "", (40, 30), _jpeg(), SVG, m.DEFAULT_LIMITS)[0] is False
        items, used = m.repo.items(uid)
        assert [i["id"] for i in items] == ["custom-live-1"] and used > 0
        key = m.repo.asset_key(uid, "custom-live-1", "svg")
        assert m.store.get(key) == SVG
        m.repo.delete(uid, "custom-live-1")
        assert m.repo.items(uid) == ([], 0) and m.store.get(key) is None
    finally:
        with get_engine().begin() as conn:
            m.purge_member(conn, uid)
