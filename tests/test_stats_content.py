"""Export stats banner and admin page-content editing.

Reuses the FakeDB/upstream harness from test_member_management so the real
routes, origin guard, and admin gating are exercised without a database.
Stats run through the public router (no auth, like the About page); content
mutations must pass every admin guard.

Run with: ``uv run pytest tests/test_stats_content.py``
"""

from __future__ import annotations

import copy
import io
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

import admin
import accounts

ORIGIN = "http://localhost:3001"
TOKEN_COOKIE = "__Secure-neon-auth.session_token"


class FakeStore:
    """In-memory stand-in for the private bucket; records keys it holds."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.fail_delete: set[str] = set()

    def put(self, key: str, body: bytes, content_type: str) -> None:
        self.objects[key] = body

    def delete(self, key: str) -> None:
        if key in self.fail_delete:
            raise OSError("simulated storage outage")
        self.objects.pop(key, None)

    def read(self, key: str) -> bytes:
        if key not in self.objects:
            raise KeyError(key)
        return self.objects[key]

    def signed_url(self, key: str) -> str:
        return f"https://signed.example/{key}"


@pytest.fixture
def db(monkeypatch):
    """Fresh FakeDB per test via the shared harness in test_member_management."""
    from test_member_management import FakeDB

    fake = FakeDB()
    monkeypatch.setattr(accounts, "get_engine", lambda: fake.engine)
    monkeypatch.setattr(admin, "_db", lambda: fake.engine)
    monkeypatch.delenv("WORKSHOP_CUSTOM_DOMAIN", raising=False)
    return fake


@pytest.fixture
def client(db, monkeypatch) -> TestClient:
    from test_member_management import _headers  # noqa: F401

    monkeypatch.setattr(admin, "_catalog_parts", lambda: [
        {"id": "3001", "name": "Brick 2 x 4", "cat": "Bricks"},
        {"id": "3002", "name": "Brick 2 x 3", "cat": "Bricks"},
        {"id": "3710", "name": "Plate 4 x 6", "cat": "Plates"},
    ])
    monkeypatch.setattr(admin, "_base_cache", None)
    monkeypatch.setattr(admin, "_snap", None)
    monkeypatch.setattr(admin, "_content_cache", {})
    monkeypatch.setattr(admin, "_stats_cache", {})
    monkeypatch.setattr(admin, "accounts_configured", lambda: True)
    application = FastAPI()
    application.include_router(admin.router)
    application.include_router(admin.public_router)
    application.include_router(accounts.router)
    return TestClient(application)


def _sign_in(db, monkeypatch, *, minutes_old: float = 1) -> None:
    from datetime import datetime as _dt

    created = _dt.now(UTC) - timedelta(minutes=minutes_old)
    member = {"id": "admin-1", "email": "admin@example.com", "name": "Owner", "sessionCreatedAt": created}
    db.add_user("admin-1", "admin@example.com", admin_role=True)
    db.sign_in("admin-tok", "admin-1", minutes_old=minutes_old)
    monkeypatch.setattr(admin, "require_member", lambda request: member)
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: user_id == "admin-1")


def _headers(token: str = "admin-tok") -> dict[str, str]:
    return {"Origin": ORIGIN, "Cookie": f"{TOKEN_COOKIE}={token}.sig"}


def _record_export(db, user: str, event: str, labels: int, *, parts: dict[str, int] | None = None, hours_old: float = 1) -> None:
    created = datetime.now(UTC) - timedelta(hours=hours_old)
    db.exports[(user, event)] = {"format": "PDF", "label_count": labels, "created_at": created}
    for part, qty in (parts or {}).items():
        db.part_lines[(user, event, part)] = qty


def _bust_caches() -> None:
    admin._invalidate_stats()
    admin._invalidate_content()


# -- stats -----------------------------------------------------------------------------


def test_stats_requires_no_auth(client, db):
    _record_export(db, "admin-1", "e1", 12, parts={"3001": 8, "3002": 4})
    res = client.get("/api/stats/exports?window=week")
    assert res.status_code == 200
    body = res.json()
    assert body["available"] is True
    assert body["labelsExported"] == 12
    assert body["exports"] == 1
    assert body["members"] == 1


def test_popular_parts_rank_by_qty_and_resolve_names(client, db):
    _record_export(db, "admin-1", "e1", 30, parts={"3001": 12, "3710": 18})
    _record_export(db, "admin-1", "e2", 4, parts={"3001": 4})
    res = client.get("/api/stats/exports?window=month")
    parts = res.json()["popularParts"]
    assert [p["partId"] for p in parts] == ["3710", "3001"]
    assert parts[1]["qty"] == 16 and parts[1]["exports"] == 2
    assert parts[1]["name"] == "Brick 2 x 4"
    assert parts[1]["cat"] == "Bricks"


def test_unknown_parts_keep_raw_id_and_resolve_via_base_catalog(client, db, monkeypatch):
    _record_export(db, "admin-1", "e1", 5, parts={"ghost-part": 5, "3002": 2})
    monkeypatch.setattr(admin, "_snapshot", lambda force=False: admin._Snapshot(
        parts={"3002": {"id": "3002", "name": "Renamed 2 x 3", "cat": "Renamed Cat", "hidden": False, "deleted": False, "imageHidden": False, "isNew": False}},
        categories={}, artwork={},
    ))
    res = client.get("/api/stats/exports?window=year")
    parts = res.json()["popularParts"]
    assert parts[0] == {"partId": "ghost-part", "name": "ghost-part", "cat": "Parts", "qty": 5, "exports": 1}
    assert parts[1]["partId"] == "3002"
    assert parts[1]["name"] == "Renamed 2 x 3"  # admin rename wins over the imported catalog


def test_admin_deleted_part_is_hidden_from_popular_list(client, db, monkeypatch):
    _record_export(db, "admin-1", "e1", 5, parts={"3002": 5})
    monkeypatch.setattr(admin, "_snapshot", lambda force=False: admin._Snapshot(
        parts={"3002": {"id": "3002", "name": None, "cat": None, "hidden": False, "deleted": True, "imageHidden": False, "isNew": False}},
        categories={}, artwork={},
    ))
    res = client.get("/api/stats/exports?window=year")
    assert res.json()["popularParts"] == []


def test_stats_windows_return_each_range(client, db):
    _record_export(db, "admin-1", "old", 100, hours_old=24 * 20)
    _record_export(db, "admin-1", "new", 7, hours_old=2)
    week = client.get("/api/stats/exports?window=week").json()
    year = client.get("/api/stats/exports?window=year").json()
    assert week["labelsExported"] == 7
    assert year["labelsExported"] == 107


def test_stats_cache_serves_repeated_reads(client, db):
    _record_export(db, "admin-1", "e1", 3)
    first = client.get("/api/stats/exports?window=week").json()
    _record_export(db, "admin-1", "e2", 9)
    cached = client.get("/api/stats/exports?window=week").json()
    assert cached["labelsExported"] == first["labelsExported"] == 3
    _bust_caches()
    fresh = client.get("/api/stats/exports?window=week").json()
    assert fresh["labelsExported"] == 12




def test_admin_can_edit_displayed_stats_and_part_counts(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    _record_export(db, "admin-1", "e1", 12, parts={"3001": 8})
    before_events = copy.deepcopy(db.exports)
    before_part_lines = copy.deepcopy(db.part_lines)
    # Prime the endpoint cache to prove a successful admin write invalidates it.
    assert client.get("/api/stats/exports?window=week").json()["labelsExported"] == 12
    body = {
        "window": "week", "labelsExported": 900, "exports": 40, "members": 12,
        "popularParts": [{"partId": "3001", "qty": 77, "exports": 15}],
    }
    saved = client.put("/api/admin/stats/exports", json=body, headers=_headers())
    assert saved.status_code == 200, saved.text
    assert db.exports == before_events
    assert db.part_lines == before_part_lines
    result = client.get("/api/stats/exports?window=week").json()
    assert (result["labelsExported"], result["exports"], result["members"]) == (900, 40, 12)
    assert result["popularParts"][0]["qty"] == 77
    assert result["popularParts"][0]["exports"] == 15
    assert result["edited"] is True
    assert db.audit[-1]["action"] == "stats.edit"


def test_stats_edit_requires_fresh_admin_session(client, db, monkeypatch):
    payload = {"window": "week", "labelsExported": 1, "exports": 1, "members": 1, "popularParts": []}
    assert client.put("/api/admin/stats/exports", json=payload, headers={"Origin": ORIGIN}).status_code == 401
    _sign_in(db, monkeypatch, minutes_old=61)
    assert client.put("/api/admin/stats/exports", json=payload, headers=_headers()).status_code == 403
    assert not db.stats_overrides


def test_stats_edit_rejects_non_admin_even_with_fresh_session(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: False)
    payload = {"window": "week", "labelsExported": 1, "exports": 1, "members": 1, "popularParts": []}
    assert client.put("/api/admin/stats/exports", json=payload, headers=_headers()).status_code == 403
    assert not db.stats_overrides



def test_stats_edit_validates_window_and_unique_part_ids(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    payload = {"window": "decade", "labelsExported": 1, "exports": 1, "members": 1, "popularParts": []}
    assert client.put("/api/admin/stats/exports", json=payload, headers=_headers()).status_code == 422
    payload["window"] = "week"
    payload["popularParts"] = [
        {"partId": "3001", "qty": 1, "exports": 1},
        {"partId": "3001", "qty": 2, "exports": 2},
    ]
    assert client.put("/api/admin/stats/exports", json=payload, headers=_headers()).status_code == 422


def test_admin_reset_clears_all_telemetry_and_overrides(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    _record_export(db, "admin-1", "e1", 12, parts={"3001": 8})
    db.stats_overrides["month"] = {
        "labels_exported": 99, "exports": 9, "members": 3, "popular_parts": {},
    }
    assert client.get("/api/stats/exports?window=month").json()["labelsExported"] == 99
    result = client.delete("/api/admin/stats/exports", headers=_headers())
    assert result.status_code == 200, result.text
    assert not db.exports and not db.part_lines and not db.stats_overrides
    _bust_caches()
    stats = client.get("/api/stats/exports?window=month").json()
    assert (stats["labelsExported"], stats["exports"], stats["members"], stats["popularParts"]) == (0, 0, 0, [])
    assert db.audit[-1]["action"] == "stats.reset"


def test_admin_can_restore_live_values_for_one_range(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    _record_export(db, "admin-1", "e1", 12)
    db.stats_overrides["week"] = {
        "labels_exported": 900, "exports": 40, "members": 12, "popular_parts": {},
    }
    response = client.delete("/api/admin/stats/exports/week", headers=_headers())
    assert response.status_code == 200
    _bust_caches()
    stats = client.get("/api/stats/exports?window=week").json()
    assert stats["labelsExported"] == 12 and stats["edited"] is False
    assert db.audit[-1]["action"] == "stats.edit.reset"

def test_stats_unavailable_without_accounts_configured(client, db, monkeypatch):
    monkeypatch.setattr(admin, "accounts_configured", lambda: False)
    res = client.get("/api/stats/exports?window=week")
    assert res.status_code == 200
    body = res.json()
    assert body["available"] is False and body["labelsExported"] == 0


def test_invalid_window_is_rejected(client):
    assert client.get("/api/stats/exports?window=decade").status_code == 422


def test_export_route_persists_part_lines(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.post(
        "/api/account/exports",
        json={
            "eventId": "11111111-1111-1111-1111-111111111111",
            "labelCount": 10,
            "format": "PDF",
            "partLines": [{"partId": "3001", "qty": 7}, {"partId": "3002", "qty": 3}],
        },
        headers=_headers("admin-tok"),
    )
    assert res.status_code == 201
    assert db.part_lines[("admin-1", "11111111-1111-1111-1111-111111111111", "3001")] == 7


def test_export_route_drops_custom_and_duplicate_part_lines(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    event = "22222222-2222-2222-2222-222222222222"
    res = client.post(
        "/api/account/exports",
        json={
            "eventId": event,
            "labelCount": 10,
            "format": "LBX",
            "partLines": [
                {"partId": "custom-abc", "qty": 4},
                {"partId": "3001", "qty": 5},
                {"partId": "3001", "qty": 2},
            ],
        },
        headers=_headers("admin-tok"),
    )
    assert res.status_code == 201
    assert ("admin-1", event, "custom-abc") not in db.part_lines
    assert db.part_lines[("admin-1", event, "3001")] == 5  # first occurrence wins


def test_export_part_lines_require_valid_shape(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.post(
        "/api/account/exports",
        json={
            "eventId": "33333333-3333-3333-3333-333333333333",
            "labelCount": 5,
            "format": "PDF",
            "partLines": [{"partId": "3001", "qty": 0}],
        },
        headers=_headers("admin-tok"),
    )
    assert res.status_code == 422
    res = client.post(
        "/api/account/exports",
        json={
            "eventId": "33333333-3333-3333-3333-333333333333",
            "labelCount": 5,
            "format": "PDF",
            "extraField": True,
        },
        headers=_headers("admin-tok"),
    )
    assert res.status_code == 422


def test_repeat_export_without_part_lines_stays_idempotent(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    event = "44444444-4444-4444-4444-444444444444"
    first = client.post(
        "/api/account/exports",
        json={"eventId": event, "labelCount": 6, "format": "PDF", "partLines": [{"partId": "3001", "qty": 6}]},
        headers=_headers("admin-tok"),
    )
    assert first.status_code == 201
    again = client.post(
        "/api/account/exports",
        json={"eventId": event, "labelCount": 6, "format": "PDF"},
        headers=_headers("admin-tok"),
    )
    assert again.status_code == 200
    assert again.json()["recorded"] is False
    assert db.part_lines[("admin-1", event, "3001")] == 6


# -- page content ------------------------------------------------------------------------


def test_public_content_serves_overrides_to_anyone(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.put("/api/admin/content/about/intro", json={"value": "New intro copy"}, headers=_headers())
    assert res.status_code == 200
    public = client.get("/api/page-content/about")
    assert public.status_code == 200
    items = public.json()["items"]
    assert items == [{"key": "intro", "kind": "text", "value": "New intro copy"}]


def test_public_content_on_unknown_page_404s(client):
    assert client.get("/api/page-content/nope").status_code == 404


def test_admin_content_listing_includes_defaults(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.get("/api/admin/content/about", headers=_headers())
    assert res.status_code == 200
    keys = {item["key"]: item["kind"] for item in res.json()["items"]}
    assert keys == {
        "intro": "text",
        "art": "image",
        "creatorIntro": "text",
        "creatorPhoto": "image",
        "sortingPhoto": "image",
        "supportArt": "image",
        "sortingText": "text",
        "feedback": "text",
        **{f"basicsStep{i}": "text" for i in range(1, 6)},
        "basicsNote": "text",
        "tuneIntro": "text",
        **{f"tuneBullet{i}": "text" for i in range(1, 7)},
        "tuneOutro": "text",
        "signupIntro": "text",
        **{f"memberBenefit{i}": "text" for i in range(1, 4)},
        **{k: "text" for k in ("kudosLego", "kudosBrickArchitect", "kudosRebrickable", "kudosLdraw")},
        "disclaimer": "text",
        "supportP1": "text",
        "supportP2": "text",
    }


def test_public_content_cors_is_read_only_and_origin_allowlisted(client, monkeypatch):
    monkeypatch.setenv("PAGE_CONTENT_ALLOWED_ORIGINS", "https://marketing.example")
    allowed = client.get("/api/page-content/about", headers={"Origin": "https://marketing.example"})
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == "https://marketing.example"
    assert "origin" in allowed.headers.get("vary", "").lower()

    denied = client.get("/api/page-content/about", headers={"Origin": "https://evil.example"})
    assert denied.status_code == 200
    assert "access-control-allow-origin" not in denied.headers

    preflight = client.options("/api/page-content/about", headers={
        "Origin": "https://marketing.example",
        "Access-Control-Request-Method": "GET",
    })
    assert preflight.status_code == 204
    assert preflight.headers["access-control-allow-methods"] == "GET, OPTIONS"
    assert preflight.headers.get("access-control-allow-credentials") is None

    denied_preflight = client.options("/api/page-content/about", headers={"Origin": "https://evil.example"})
    assert denied_preflight.status_code == 403


def test_admin_content_requires_admin(client, db, monkeypatch):
    db.add_user("member-1", "member@example.com")
    db.sign_in("member-tok", "member-1")
    monkeypatch.setattr(admin, "require_member", lambda request: {
        "id": "member-1", "email": "member@example.com", "name": "M", "sessionCreatedAt": datetime.now(UTC),
    })
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: False)
    assert client.get("/api/admin/content/about", headers=_headers("member-tok")).status_code == 403
    res = client.put("/api/admin/content/about/intro", json={"value": "x"}, headers=_headers("member-tok"))
    assert res.status_code == 403


def test_text_edit_validates_length_and_unknown_keys(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    assert client.put("/api/admin/content/about/nope", json={"value": "x"}, headers=_headers()).status_code == 404
    assert client.put("/api/admin/content/about/art", json={"value": "x"}, headers=_headers()).status_code == 404
    long = "x" * 601
    res = client.put("/api/admin/content/about/intro", json={"value": long}, headers=_headers())
    assert res.status_code == 422
    assert "600" in res.json()["detail"]


def test_text_edit_persists_and_audits(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.put("/api/admin/content/about/intro", json={"value": "  Spaced  out  copy "}, headers=_headers())
    assert res.status_code == 200
    assert res.json()["value"] == "Spaced  out  copy"  # trimmed at the edges, interior spacing preserved
    actions = [a["action"] for a in db.audit]
    assert "content.text" in actions


def test_stale_session_cannot_edit_content(client, db, monkeypatch):
    _sign_in(db, monkeypatch, minutes_old=61)
    res = client.put("/api/admin/content/about/intro", json={"value": "late"}, headers=_headers())
    assert res.status_code == 403
    assert res.json()["detail"] == "Recent sign-in required"


def test_cross_origin_content_edit_blocked(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.put(
        "/api/admin/content/about/intro",
        json={"value": "evil"},
        headers={"Origin": "https://evil.example", "Cookie": f"{TOKEN_COOKIE}=admin-tok.sig"},
    )
    assert res.status_code == 403


def test_admin_write_origin_allowlist_can_be_limited_to_app_domain(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    monkeypatch.setenv("ADMIN_WRITE_ALLOWED_ORIGINS", "https://app.bricklabelstudio.com")
    payload = {"value": "app-origin edit"}
    app_headers = {
        "Origin": "https://app.bricklabelstudio.com",
        "Referer": "https://app.bricklabelstudio.com/admin",
        "Cookie": f"{TOKEN_COOKIE}=admin-tok.sig",
    }
    accepted = client.put("/api/admin/content/about/intro", json=payload, headers=app_headers)
    assert accepted.status_code == 200

    marketing_headers = {
        **app_headers,
        "Origin": "https://bricklabelstudio.com",
        "Referer": "https://bricklabelstudio.com/",
    }
    denied = client.put("/api/admin/content/about/intro", json={"value": "marketing edit"}, headers=marketing_headers)
    assert denied.status_code == 403
    assert db.page_content[("about", "intro")]["value"] == "app-origin edit"




def test_custom_app_domain_does_not_trust_marketing_origin_for_writes(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    monkeypatch.setenv("WORKSHOP_CUSTOM_DOMAIN", "app.bricklabelstudio.com")
    monkeypatch.delenv("ADMIN_WRITE_ALLOWED_ORIGINS", raising=False)
    payload = {"value": "app-origin edit"}
    app_headers = {
        "Origin": "https://app.bricklabelstudio.com",
        "Referer": "https://app.bricklabelstudio.com/admin",
        "Cookie": f"{TOKEN_COOKIE}=admin-tok.sig",
    }
    accepted = client.put("/api/admin/content/about/intro", json=payload, headers=app_headers)
    assert accepted.status_code == 200

    marketing_headers = {
        **app_headers,
        "Origin": "https://bricklabelstudio.com",
        "Referer": "https://bricklabelstudio.com/",
    }
    denied = client.put("/api/admin/content/about/intro", json={"value": "marketing edit"}, headers=marketing_headers)
    assert denied.status_code == 403
    assert db.page_content[("about", "intro")]["value"] == "app-origin edit"

def test_image_edit_stores_object_and_updates_row(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    store = FakeStore()
    monkeypatch.setattr(admin, "_storage", store)
    buffer = __import__("io").BytesIO()
    Image.new("RGBA", (64, 64), (200, 60, 60, 255)).save(buffer, format="PNG")
    files = {"file": ("logo.png", buffer.getvalue(), "image/png")}
    res = client.put("/api/admin/content/header/logo/image", files=files, headers=_headers())
    assert res.status_code == 200
    body = res.json()
    assert body["url"] == "/api/page-content/header/logo"
    assert len(store.objects) == 1
    key = next(iter(store.objects))
    assert key.startswith("page-content/header/logo/")
    _bust_caches()
    public = client.get("/api/page-content/header")
    assert public.json()["items"] == [{"key": "logo", "kind": "image", "url": "/api/page-content/header/logo"}]
    serve = client.get("/api/page-content/header/logo")
    assert serve.status_code == 200
    assert serve.headers["content-type"] == "image/png"


def test_public_content_image_includes_cors_for_allowed_origin(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    monkeypatch.setenv("PAGE_CONTENT_ALLOWED_ORIGINS", "https://bricklabelstudio.com")
    store = FakeStore()
    monkeypatch.setattr(admin, "_storage", store)
    buffer = __import__("io").BytesIO()
    Image.new("RGBA", (32, 32), (10, 120, 200, 255)).save(buffer, format="PNG")
    uploaded = client.put(
        "/api/admin/content/header/logo/image",
        files={"file": ("logo.png", buffer.getvalue(), "image/png")},
        headers=_headers(),
    )
    assert uploaded.status_code == 200
    _bust_caches()

    allowed = client.get(
        "/api/page-content/header/logo", headers={"Origin": "https://bricklabelstudio.com"}
    )
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == "https://bricklabelstudio.com"

    denied = client.get(
        "/api/page-content/header/logo", headers={"Origin": "https://evil.example"}
    )
    assert denied.status_code == 200
    assert "access-control-allow-origin" not in denied.headers


def test_image_edit_replaces_previous_object(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    store = FakeStore()
    monkeypatch.setattr(admin, "_storage", store)

    def upload() -> bytes:
        buffer = __import__("io").BytesIO()
        Image.new("RGBA", (32, 32), (10, 120, 200, 255)).save(buffer, format="PNG")
        return buffer.getvalue()

    first = client.put("/api/admin/content/header/logo/image", files={"file": ("a.png", upload(), "image/png")}, headers=_headers())
    assert first.status_code == 200
    second = client.put("/api/admin/content/header/logo/image", files={"file": ("b.png", upload(), "image/png")}, headers=_headers())
    assert second.status_code == 200
    assert len(store.objects) == 1, "replaced image must be deleted"


def test_image_edit_on_text_key_404s(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    res = client.put(
        "/api/admin/content/about/intro/image",
        files={"file": ("x.png", b"nope", "image/png")},
        headers=_headers(),
    )
    assert res.status_code == 404 or res.status_code == 415 or res.status_code == 422


def test_delete_content_restores_default(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    store = FakeStore()
    monkeypatch.setattr(admin, "_storage", store)
    buffer = __import__("io").BytesIO()
    Image.new("RGBA", (16, 16), (0, 0, 0, 255)).save(buffer, format="PNG")
    client.put("/api/admin/content/header/logo/image", files={"file": ("a.png", buffer.getvalue(), "image/png")}, headers=_headers())
    res = client.request("DELETE", "/api/admin/content/header/logo", headers=_headers())
    assert res.status_code == 200
    assert store.objects == {}
    _bust_caches()
    assert client.get("/api/page-content/header").json()["items"] == []


def test_public_image_404_without_override(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    assert client.get("/api/page-content/header/logo").status_code == 404


def test_svg_upload_is_refused(client, db, monkeypatch):
    _sign_in(db, monkeypatch)
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    res = client.put(
        "/api/admin/content/header/logo/image",
        files={"file": ("evil.svg", svg, "image/svg+xml")},
        headers=_headers(),
    )
    assert res.status_code in (415, 422)
