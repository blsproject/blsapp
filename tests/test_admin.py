"""Admin API guards, catalog overlay rules and artwork sanitising.

Authorization tests replace the session lookup and the admin-role query with
in-process fakes so they run without a database. Overlay and image tests use
the real functions on in-memory data. Run with: ``uv run pytest tests/test_admin.py``
"""

from __future__ import annotations

import copy
import io
import json
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Response, UploadFile
from fastapi.testclient import TestClient
from PIL import Image

import admin

LOCAL = {"Origin": "http://localhost:3001"}

PAYLOAD = {
    "parts": [
        {"id": "3001", "name": "Brick 2 x 4", "cat": "Bricks", "drawingId": "3001", "source": "rebrickable"},
        {"id": "3002", "name": "Brick 2 x 3", "cat": "Bricks", "drawingId": "3002", "source": "rebrickable"},
        {"id": "3710", "name": "Plate 4 x 6", "cat": "Plates", "drawingId": "3710", "source": "rebrickable"},
    ],
    "source": "test",
    "count": 3,
    "catalogCount": 3,
    "tier": "full",
}


def _override(**fields) -> dict:
    base = {
        "id": "",
        "name": None,
        "cat": None,
        "hidden": False,
        "deleted": False,
        "imageHidden": False,
        "isNew": False,
    }
    base.update(fields)
    return base


def _snap(parts=None, categories=None, artwork=None) -> admin._Snapshot:
    return admin._Snapshot(parts=parts or {}, categories=categories or {}, artwork=artwork or {})


@pytest.fixture
def app() -> FastAPI:
    application = FastAPI()
    application.include_router(admin.router)
    application.include_router(admin.public_router)
    return application


@pytest.fixture
def client(app: FastAPI) -> TestClient:
    return TestClient(app)


@pytest.fixture
def overlay(monkeypatch):
    """Install an in-memory overlay snapshot and a fixed base catalog."""

    def install(snapshot: admin._Snapshot) -> None:
        monkeypatch.setattr(admin, "_snapshot", lambda force=False: snapshot)

    monkeypatch.setattr(admin, "_catalog_parts", lambda: copy.deepcopy(PAYLOAD["parts"]))
    monkeypatch.setattr(admin, "_base_cache", None)
    return install


def _sign_in(monkeypatch, *, admin_role: bool = True, minutes_old: float = 1) -> None:
    created = datetime.now(UTC) - timedelta(minutes=minutes_old)
    member = {"id": "admin-1", "email": "owner@example.com", "name": "Owner", "sessionCreatedAt": created}
    monkeypatch.setattr(admin, "require_member", lambda request: member)
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: admin_role)


# -- origin protection ----------------------------------------------------------------


def test_unsafe_request_without_origin_is_rejected_before_auth(monkeypatch, client):
    def must_not_run(request):
        raise AssertionError("session lookup ran before origin check")

    monkeypatch.setattr(admin, "require_member", must_not_run)
    res = client.patch("/api/admin/users/u1", json={"tier": "supporter"})
    assert res.status_code == 403


def test_cross_site_fetch_metadata_is_rejected(monkeypatch, client):
    _sign_in(monkeypatch)
    res = client.patch(
        "/api/admin/users/u1",
        json={"tier": "supporter"},
        headers={**LOCAL, "Sec-Fetch-Site": "cross-site"},
    )
    assert res.status_code == 403


def test_foreign_origin_is_rejected(monkeypatch, client):
    _sign_in(monkeypatch)
    res = client.put("/api/admin/parts/3001", json={"hidden": True}, headers={"Origin": "https://evil.example"})
    assert res.status_code == 403


def test_origin_and_referer_must_agree(monkeypatch, client):
    _sign_in(monkeypatch)
    res = client.put(
        "/api/admin/parts/3001",
        json={"hidden": True},
        headers={"Origin": "http://localhost:3001", "Referer": "https://evil.example/page"},
    )
    assert res.status_code == 403


def test_custom_domain_replaces_localhost_allowance(monkeypatch, client):
    monkeypatch.setenv("WORKSHOP_CUSTOM_DOMAIN", "bricks.example")
    _sign_in(monkeypatch, admin_role=False)
    local = client.patch("/api/admin/users/u1", json={"tier": "supporter"}, headers=LOCAL)
    assert local.status_code == 403
    assert local.json()["detail"] == "Cross-origin request blocked"
    custom = client.patch(
        "/api/admin/users/u1", json={"tier": "supporter"}, headers={"Origin": "https://bricks.example"}
    )
    assert custom.status_code == 403
    assert custom.json()["detail"] == "Admin access required"


def test_referer_alone_is_accepted_for_localhost(monkeypatch, client):
    _sign_in(monkeypatch, admin_role=False)
    res = client.patch(
        "/api/admin/users/u1", json={"tier": "supporter"}, headers={"Referer": "http://127.0.0.1:3001/admin"}
    )
    assert res.json()["detail"] == "Admin access required"


# -- sandbox and custom-domain origin rules -------------------------------------------------

PREVIEW = "https://3001-preview.workshop.build"


@pytest.fixture
def guarded() -> TestClient:
    """A bare route behind the real origin guard, so origin rules are tested alone."""
    from fastapi import APIRouter, Depends

    router = APIRouter(dependencies=[Depends(admin._origin_guard)])

    @router.patch("/probe")
    def probe() -> dict[str, bool]:
        return {"ok": True}

    application = FastAPI()
    application.include_router(router)
    return TestClient(application)


@pytest.fixture
def sandbox(monkeypatch):
    monkeypatch.delenv("WORKSHOP_CUSTOM_DOMAIN", raising=False)


def test_sandbox_same_origin_preview_is_accepted(guarded, sandbox):
    headers = {"Sec-Fetch-Site": "same-origin", "Origin": PREVIEW, "Referer": f"{PREVIEW}/admin"}
    assert guarded.patch("/probe", headers=headers).status_code == 200


def test_same_origin_without_referer_is_denied(guarded, sandbox):
    headers = {"Sec-Fetch-Site": "same-origin", "Origin": PREVIEW}
    assert guarded.patch("/probe", headers=headers).status_code == 403


def test_same_origin_with_mismatched_referer_is_denied(guarded, sandbox):
    headers = {"Sec-Fetch-Site": "same-origin", "Origin": PREVIEW, "Referer": "https://evil.example/x"}
    assert guarded.patch("/probe", headers=headers).status_code == 403


def test_cross_site_preview_is_blocked_even_with_matching_origin(guarded, sandbox):
    headers = {"Sec-Fetch-Site": "cross-site", "Origin": PREVIEW, "Referer": f"{PREVIEW}/admin"}
    assert guarded.patch("/probe", headers=headers).status_code == 403


def test_workshop_wildcard_is_not_trusted_without_browser_proof(guarded, sandbox):
    headers = {"Origin": "https://other-app.workshop.build", "Referer": "https://other-app.workshop.build/x"}
    assert guarded.patch("/probe", headers=headers).status_code == 403


def test_localhost_is_still_accepted_in_sandbox(guarded, sandbox):
    assert guarded.patch("/probe", headers={"Origin": "http://localhost:3001"}).status_code == 200


def test_custom_domain_must_match_exactly(guarded, monkeypatch):
    monkeypatch.setenv("WORKSHOP_CUSTOM_DOMAIN", "bricks.example")
    ok = guarded.patch("/probe", headers={"Origin": "https://bricks.example"})
    assert ok.status_code == 200
    for origin in (
        "https://sub.bricks.example",
        "http://bricks.example",
        "https://bricks.example.evil",
        "https://3001-preview.workshop.build",
    ):
        assert guarded.patch("/probe", headers={"Origin": origin}).status_code == 403, origin


def test_custom_domain_ignores_same_origin_proof_for_other_hosts(guarded, monkeypatch):
    monkeypatch.setenv("WORKSHOP_CUSTOM_DOMAIN", "bricks.example")
    headers = {"Sec-Fetch-Site": "same-origin", "Origin": PREVIEW, "Referer": f"{PREVIEW}/admin"}
    assert guarded.patch("/probe", headers=headers).status_code == 403


@pytest.mark.parametrize("configured_domain", ["", "deployment.example"])
def test_canonical_site_alias_is_trusted(guarded, monkeypatch, configured_domain):
    monkeypatch.setenv("WORKSHOP_CUSTOM_DOMAIN", configured_domain)
    headers = {
        "Origin": "https://bricklabelstudio.com",
        "Referer": "https://bricklabelstudio.com/about",
        "Sec-Fetch-Site": "same-origin",
    }
    assert guarded.patch("/probe", headers=headers).status_code == 200
    for origin in (
        "http://bricklabelstudio.com",
        "https://bricklabelstudio.com.evil.example",
        "https://evil.bricklabelstudio.com",
        "https://www.bricklabelstudio.com",
    ):
        assert guarded.patch("/probe", headers={"Origin": origin}).status_code == 403
    for override in (
        {"Sec-Fetch-Site": "cross-site"},
        {"Referer": "https://evil.example/"},
    ):
        assert guarded.patch("/probe", headers={**headers, **override}).status_code == 403


# -- role and re-auth -------------------------------------------------------------------


def test_non_admin_is_forbidden_from_reads(monkeypatch, client):
    _sign_in(monkeypatch, admin_role=False)
    res = client.get("/api/admin/users")
    assert res.status_code == 403
    assert res.json()["detail"] == "Admin access required"


def test_signed_out_is_unauthorized(client, monkeypatch):
    def no_session(request):
        raise admin.HTTPException(status_code=401, detail="Sign in required")

    monkeypatch.setattr(admin, "require_member", no_session)
    assert client.get("/api/admin/audit").status_code == 401


def test_writes_need_a_session_from_the_last_fifteen_minutes(monkeypatch, client):
    _sign_in(monkeypatch, minutes_old=16)
    res = client.put("/api/admin/parts/3001", json={"hidden": True}, headers=LOCAL)
    assert res.status_code == 403
    assert res.json()["detail"] == "Recent sign-in required"


def test_fresh_session_passes_reauth_gate(monkeypatch):
    _sign_in(monkeypatch, minutes_old=14)
    member = admin.require_admin_write(_request())
    assert member["id"] == "admin-1"


def test_naive_session_timestamps_are_read_as_utc(monkeypatch):
    stale = datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=30)
    monkeypatch.setattr(
        admin, "require_member", lambda request: {"id": "admin-1", "sessionCreatedAt": stale}
    )
    monkeypatch.setattr(admin, "_is_admin", lambda user_id: True)
    with pytest.raises(admin.HTTPException) as info:
        admin.require_admin_write(_request())
    assert info.value.status_code == 403


def test_body_cannot_grant_admin(monkeypatch, client):
    _sign_in(monkeypatch)
    res = client.patch("/api/admin/users/u1", json={"tier": "free", "admin": True}, headers=LOCAL)
    assert res.status_code == 422


def test_tier_must_be_free_or_supporter(monkeypatch, client):
    _sign_in(monkeypatch)
    res = client.patch("/api/admin/users/u1", json={"tier": "pro"}, headers=LOCAL)
    assert res.status_code == 422


def test_no_store_marks_admin_responses():
    response = Response()
    admin._no_store(response)
    assert response.headers["cache-control"] == "no-store"


def _request():
    from starlette.requests import Request

    return Request({"type": "http", "headers": []})


# -- artwork gate -------------------------------------------------------------------------


def test_guest_artwork_outside_starter_set_is_not_found(monkeypatch, client, overlay):
    overlay(_snap())
    monkeypatch.setattr(admin, "optional_member", lambda request: None)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"3001"}))
    res = client.get("/api/catalog-artwork/3710", follow_redirects=False)
    assert res.status_code == 404


def test_hidden_part_artwork_is_not_found_for_members(monkeypatch, client, overlay):
    art = {"id": "a", "width": 10, "height": 10, "screenKey": "s", "printKey": "p", "thumbKey": "t"}
    overlay(_snap(parts={"3001": _override(id="3001", hidden=True)}, artwork={"3001": art}))
    monkeypatch.setattr(admin, "optional_member", lambda request: {"id": "m", "email": "", "name": ""})
    monkeypatch.setattr(admin, "_is_admin_quiet", lambda user_id: False)
    res = client.get("/api/catalog-artwork/3001", follow_redirects=False)
    assert res.status_code == 404


def test_image_hidden_blocks_artwork_even_for_admin_preview(monkeypatch, client, overlay):
    art = {"id": "a", "width": 10, "height": 10, "screenKey": "s", "printKey": "p", "thumbKey": "t"}
    overlay(_snap(parts={"3001": _override(id="3001", imageHidden=True)}, artwork={"3001": art}))
    monkeypatch.setattr(admin, "optional_member", lambda request: {"id": "m", "email": "", "name": ""})
    monkeypatch.setattr(admin, "_is_admin_quiet", lambda user_id: True)
    res = client.get("/api/catalog-artwork/3001", follow_redirects=False)
    assert res.status_code == 404


def test_visible_artwork_redirects_to_signed_url(monkeypatch, client, overlay):
    art = {"id": "a", "width": 10, "height": 10, "screenKey": "scr", "printKey": "prt", "thumbKey": "thm"}
    overlay(_snap(artwork={"3001": art}))
    monkeypatch.setattr(admin, "optional_member", lambda request: None)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"3001"}))

    class FakeStore:
        def signed_url(self, key: str) -> str:
            return f"https://signed.example/{key}"

    monkeypatch.setattr(admin, "_storage", FakeStore())
    res = client.get("/api/catalog-artwork/3001?thumb=true", follow_redirects=False)
    assert res.status_code == 302
    assert res.headers["location"] == "https://signed.example/thm"
    assert res.headers["cache-control"] == "private, no-store"


def test_visible_base_drawing_preserves_alias_metadata(overlay):
    alias = {"id": "3003", "name": "Alias", "cat": "Bricks", "drawingId": "3001", "source": "rebrickable"}
    overlay(_snap())
    payload = {**PAYLOAD, "parts": [*PAYLOAD["parts"], alias]}
    out = {p["id"]: p for p in admin.apply_catalog(payload, member=True)["parts"]}
    assert out["3003"]["drawingId"] == "3001"
    assert out["3001"]["drawingId"] == "3001"
    assert "adminOverride" not in out["3001"]


def test_hidden_image_clears_drawing_and_is_flagged(overlay):
    overlay(_snap(parts={"3001": _override(id="3001", imageHidden=True)}))
    out = {p["id"]: p for p in admin.apply_catalog(PAYLOAD, member=True)["parts"]}
    assert out["3001"]["drawingId"] is None
    assert out["3001"]["imageHidden"] is True
    assert out["3001"]["adminOverride"] is True
    assert "imageHidden" not in out["3002"]


def test_replacement_artwork_clears_drawing_and_carries_metadata(overlay):
    art = {"id": "a", "width": 8, "height": 8, "screenKey": "s", "printKey": "p", "thumbKey": "t"}
    overlay(_snap(artwork={"3001": art}))
    out = {p["id"]: p for p in admin.apply_catalog(PAYLOAD, member=True)["parts"]}
    assert out["3001"]["drawingId"] is None
    assert out["3001"]["artwork"]["url"] == "/api/catalog-artwork/3001"
    assert out["3002"]["drawingId"] == "3002"
    assert "artwork" not in out["3002"]


def test_admin_override_flag_covers_part_and_category_overrides(overlay):
    overlay(
        _snap(
            parts={"3001": _override(id="3001", name="Renamed")},
            categories={"Plates": {"name": "Plates", "hidden": False, "deleted": False}},
        )
    )
    out = {p["id"]: p for p in admin.apply_catalog(PAYLOAD, member=True)["parts"]}
    assert out["3001"]["adminOverride"] is True
    assert out["3710"]["adminOverride"] is True
    assert "adminOverride" not in out["3002"]


def test_unconfigured_accounts_serve_the_base_catalog_without_touching_the_database(monkeypatch):
    def no_database():
        raise AssertionError("database must not be reached when accounts are unconfigured")

    monkeypatch.setattr(admin, "accounts_configured", lambda: False)
    monkeypatch.setattr(admin, "_db", no_database)
    monkeypatch.setattr(admin, "_snap", None)
    out = admin.apply_catalog(PAYLOAD, member=True)
    assert [p["id"] for p in out["parts"]] == ["3001", "3002", "3710"]


# -- admin paging and rerender ----------------------------------------------------------


def test_admin_parts_filter_by_effective_category(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    res = client.get("/api/admin/parts?category=Bricks")
    assert res.status_code == 200
    assert {part["id"] for part in res.json()["parts"]} == {"3001", "3002"}
    assert res.json()["total"] == 2


def test_admin_parts_category_combines_with_search(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    res = client.get("/api/admin/parts?q=brick%202%20x%204&category=Bricks")
    assert res.status_code == 200
    assert [part["id"] for part in res.json()["parts"]] == ["3001"]
    assert res.json()["total"] == 1


def test_admin_parts_unknown_category_is_empty(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    res = client.get("/api/admin/parts?category=Not%20a%20category")
    assert res.status_code == 200
    assert res.json()["parts"] == []
    assert res.json()["total"] == 0


def test_admin_parts_category_uses_part_category_override(monkeypatch, client, overlay):
    overlay(_snap(parts={"3001": _override(id="3001", cat="Plates")}))
    _sign_in(monkeypatch)
    moved = client.get("/api/admin/parts?category=Plates")
    original = client.get("/api/admin/parts?category=Bricks")
    assert [part["id"] for part in moved.json()["parts"]] == ["3001", "3710"]
    assert moved.json()["total"] == 2
    assert [part["id"] for part in original.json()["parts"]] == ["3002"]
    assert original.json()["total"] == 1


def test_admin_parts_category_filters_before_pagination_and_total(monkeypatch, client, overlay):
    many = [
        {"id": f"b{i:03d}", "name": f"Brick {i}", "cat": "Bricks", "drawingId": None}
        for i in range(45)
    ]
    many.extend(
        {"id": f"p{i:03d}", "name": f"Plate {i}", "cat": "Plates", "drawingId": None}
        for i in range(3)
    )
    overlay(_snap())
    monkeypatch.setattr(admin, "_catalog_parts", lambda: many)
    monkeypatch.setattr(admin, "_base_cache", None)
    _sign_in(monkeypatch)
    first = client.get("/api/admin/parts?category=Bricks&page=1")
    second = client.get("/api/admin/parts?category=Bricks&page=2")
    assert first.json()["total"] == 45
    assert len(first.json()["parts"]) == 40
    assert second.json()["total"] == 45
    assert len(second.json()["parts"]) == 5


def test_admin_part_pages_hold_forty_rows(monkeypatch, client, overlay):
    many = [{"id": f"p{i:03d}", "name": f"Part {i}", "cat": "Bricks", "drawingId": None} for i in range(45)]
    overlay(_snap())
    monkeypatch.setattr(admin, "_catalog_parts", lambda: many)
    monkeypatch.setattr(admin, "_base_cache", None)
    _sign_in(monkeypatch)
    first = client.get("/api/admin/parts?page=1")
    second = client.get("/api/admin/parts?page=2")
    assert first.json()["total"] == 45
    assert len(first.json()["parts"]) == 40
    assert len(second.json()["parts"]) == 5


def test_failed_rerender_callback_leaves_artwork_untouched(monkeypatch, client, overlay):
    art = {"id": "a", "width": 8, "height": 8, "screenKey": "s", "printKey": "p", "thumbKey": "t"}
    overlay(_snap(artwork={"3001": art}))
    _sign_in(monkeypatch)

    def no_source(part_id: str) -> None:
        raise admin.HTTPException(status_code=404, detail="no LDraw source")

    def no_database():
        raise AssertionError("artwork must not be discarded before the callback succeeds")

    monkeypatch.setattr(admin, "_rerender", no_source)
    monkeypatch.setattr(admin, "_db", no_database)
    res = client.post("/api/admin/parts/3001/rerender", headers=LOCAL)
    assert res.status_code == 404


# -- admin drawing previews -----------------------------------------------------------------


def test_admin_parts_expose_drawing_url_only_for_ldraw_parts(monkeypatch, client, overlay):
    parts = copy.deepcopy(PAYLOAD["parts"])
    parts[1]["drawingId"] = None
    overlay(_snap())
    monkeypatch.setattr(admin, "_catalog_parts", lambda: parts)
    monkeypatch.setattr(admin, "_base_cache", None)
    _sign_in(monkeypatch)
    rows = {p["id"]: p for p in client.get("/api/admin/parts").json()["parts"]}
    assert rows["3001"]["drawingUrl"] == "/api/admin/parts/3001/drawing"
    assert "drawingUrl" not in rows["3002"]


def test_admin_parts_flag_overrides_like_the_public_catalog(monkeypatch, client, overlay):
    overlay(
        _snap(
            parts={"3001": _override(id="3001", name="Renamed")},
            categories={"Plates": {"name": "Plates", "hidden": False, "deleted": False}},
        )
    )
    monkeypatch.setattr(admin, "_catalog_parts", lambda: PAYLOAD["parts"])
    monkeypatch.setattr(admin, "_base_cache", None)
    _sign_in(monkeypatch)
    rows = {p["id"]: p for p in client.get("/api/admin/parts").json()["parts"]}
    assert rows["3001"]["adminOverride"] is True
    assert rows["3710"]["adminOverride"] is True
    assert "adminOverride" not in rows["3002"]


# -- admin quick filters ----------------------------------------------------------------

FILTER_PARTS = [
    {"id": "a1", "name": "Has LDraw", "cat": "Bricks", "drawingId": "a1"},
    {"id": "a2", "name": "Plain no art", "cat": "Bricks", "drawingId": None},
    {"id": "a3", "name": "Uploaded art", "cat": "Bricks", "drawingId": None},
    {"id": "a4", "name": "Art hidden", "cat": "Bricks", "drawingId": None},
    {"id": "a5", "name": "Hidden part", "cat": "Bricks", "drawingId": None},
    {"id": "a6", "name": "Deleted part", "cat": "Bricks", "drawingId": None},
    {"id": "a7", "name": "Starter built-in", "cat": "Bricks", "drawingId": None},
    {"id": "a8", "name": "Odd category", "cat": "Odd", "drawingId": None},
]


@pytest.fixture
def filter_client(monkeypatch, client, overlay):
    overlay(
        _snap(
            parts={
                "a4": _override(id="a4", imageHidden=True),
                "a5": _override(id="a5", hidden=True),
                "a6": _override(id="a6", deleted=True),
            },
            categories={"Odd": {"name": "Odd", "hidden": False, "deleted": False}},
            artwork={"a3": ART},
        )
    )
    monkeypatch.setattr(admin, "_catalog_parts", lambda: FILTER_PARTS)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"a7"}))
    monkeypatch.setattr(admin, "_base_cache", None)
    _sign_in(monkeypatch)
    return client


@pytest.mark.parametrize(
    "name, expected",
    [
        ("all", {"a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"}),
        ("hidden", {"a5"}),
        ("deleted", {"a6"}),
        ("imageHidden", {"a4"}),
        ("edited", {"a4", "a5", "a6", "a8"}),
        ("uploaded", {"a3"}),
        # Hidden and deleted parts still have no artwork; art-hidden, uploaded,
        # LDraw-backed and built-in starter parts do.
        ("noArtwork", {"a2", "a5", "a6", "a8"}),
    ],
)
def test_admin_parts_quick_filters(filter_client, name, expected):
    body = filter_client.get(f"/api/admin/parts?filter={name}").json()
    assert {p["id"] for p in body["parts"]} == expected
    assert body["total"] == len(expected)


def test_admin_parts_quick_filter_combines_with_search_and_category(filter_client):
    by_search = filter_client.get("/api/admin/parts?filter=noArtwork&q=deleted").json()
    assert [p["id"] for p in by_search["parts"]] == ["a6"]
    by_category = filter_client.get("/api/admin/parts?filter=noArtwork&category=Odd").json()
    assert [p["id"] for p in by_category["parts"]] == ["a8"]
    nothing = filter_client.get("/api/admin/parts?filter=uploaded&category=Odd").json()
    assert nothing["parts"] == [] and nothing["total"] == 0


def test_admin_parts_quick_filter_total_ignores_paging(monkeypatch, filter_client):
    many = [{"id": f"n{i:03d}", "name": f"No art {i}", "cat": "Bricks", "drawingId": None} for i in range(45)]
    monkeypatch.setattr(admin, "_catalog_parts", lambda: [*FILTER_PARTS, *many])
    monkeypatch.setattr(admin, "_base_cache", None)
    first = filter_client.get("/api/admin/parts?filter=noArtwork").json()
    second = filter_client.get("/api/admin/parts?filter=noArtwork&page=2").json()
    assert first["total"] == second["total"] == 49
    assert len(first["parts"]) == admin.PAGE_SIZE
    assert len(second["parts"]) == 9


def test_admin_parts_rejects_unknown_quick_filter(filter_client):
    assert filter_client.get("/api/admin/parts?filter=bogus").status_code == 422


# -- missing artwork ranked by exports -----------------------------------------------------


def _export_row(part_id: str, exports: int, qty: int) -> SimpleNamespace:
    return SimpleNamespace(part_id=part_id, exports=exports, qty=qty)


def test_missing_artwork_lists_only_unillustrated_parts_in_export_order(monkeypatch, filter_client):
    # Rows arrive already sorted by exports, as the SQL orders them.
    exported = [
        _export_row("a3", 50, 90),  # uploaded artwork: excluded
        _export_row("a6", 40, 70),  # deleted: excluded
        _export_row("a2", 5, 9),
        _export_row("a1", 4, 4),  # LDraw drawing: excluded
        _export_row("a7", 3, 3),  # built-in starter: excluded
        _export_row("a8", 3, 3),
        _export_row("a4", 2, 2),  # image hidden: excluded
        _export_row("a5", 2, 2),  # hidden but still listed, flagged
        _export_row("gone", 9, 9),  # no longer in the catalog: excluded
    ]
    monkeypatch.setattr(admin, "_db", lambda: _FixedRows(exported))
    body = filter_client.get("/api/admin/missing-artwork").json()
    assert [p["id"] for p in body["parts"]] == ["a2", "a8", "a5"]
    assert body["parts"][0]["exports"] == 5 and body["parts"][0]["qty"] == 9
    assert body["parts"][2]["hidden"] is True


def test_missing_artwork_respects_limit(monkeypatch, filter_client):
    monkeypatch.setattr(admin, "_db", lambda: _FixedRows([_export_row("a2", 5, 9), _export_row("a8", 3, 3)]))
    body = filter_client.get("/api/admin/missing-artwork?limit=1").json()
    assert [p["id"] for p in body["parts"]] == ["a2"]
    assert body["limit"] == 1


def test_missing_artwork_is_admin_only(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch, admin_role=False)
    assert client.get("/api/admin/missing-artwork").status_code == 403


def test_missing_artwork_rejects_out_of_range_limit(filter_client):
    assert filter_client.get("/api/admin/missing-artwork?limit=0").status_code == 422
    assert filter_client.get("/api/admin/missing-artwork?limit=500").status_code == 422


# -- bulk part edits ------------------------------------------------------------------------


def test_bulk_hide_and_unhide_write_overrides_and_per_part_audit(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)

    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001", "3002", "3001"], "action": "hide"}, headers=LOCAL)
    assert res.status_code == 200
    assert res.json() == {"changed": 2, "missing": [], "action": "hide"}
    # Deduplicated, request order kept, one override + one audit row per part.
    assert engine.targets == ["3001", "3001", "3002", "3002"]
    assert engine.statements == ["override", "audit", "override", "audit"]
    assert engine.commits == 1

    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001", "3002"], "action": "unhide"}, headers=LOCAL)
    assert res.status_code == 200
    assert res.json()["action"] == "unhide"
    assert engine.targets[-2:] == ["3001", "3001"] or engine.targets[-2:] == ["3002", "3002"]
    assert len(engine.targets) == 8  # 4 from the hide call + 4 from unhide (2 overrides, 2 audits)


def test_bulk_category_move_cleans_the_name(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)

    res = client.put(
        "/api/admin/parts/bulk", json={"ids": ["3710"], "action": "category", "cat": "  Big  plates "}, headers=LOCAL
    )
    assert res.status_code == 200
    assert res.json() == {"changed": 1, "missing": [], "action": "category"}
    assert engine.targets == ["3710", "3710"]
    assert engine.details == [{"action": "category", "cat": "Big plates", "before": {"cat": None}}]


def test_bulk_category_requires_a_category(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001"], "action": "category"}, headers=LOCAL)
    assert res.status_code == 422
    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001"], "action": "category", "cat": "  "}, headers=LOCAL)
    assert res.status_code == 422


def test_bulk_reports_missing_parts_without_failing_the_rest(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)

    res = client.put(
        "/api/admin/parts/bulk", json={"ids": ["3001", "nope", "3002"], "action": "hide"}, headers=LOCAL
    )
    assert res.status_code == 200
    body = res.json()
    assert body["changed"] == 2
    assert body["missing"] == ["nope"]
    assert engine.targets == ["3001", "3001", "3002", "3002"]


def test_bulk_ignores_deleted_new_parts_but_keeps_new_ones(monkeypatch, client, overlay):
    # isNew parts are reachable through the snapshot; unknown ids are reported, not fatal.
    overlay(_snap(parts={"9999": _override(id="9999", name="Custom", cat="Tiles", isNew=True)}))
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)

    res = client.put("/api/admin/parts/bulk", json={"ids": ["9999", "zzz"], "action": "hide"}, headers=LOCAL)
    assert res.status_code == 200
    assert res.json() == {"changed": 1, "missing": ["zzz"], "action": "hide"}
    assert engine.targets == ["9999", "9999"]

def test_bulk_rejects_unknown_action_and_empty_ids(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    assert client.put("/api/admin/parts/bulk", json={"ids": ["3001"], "action": "explode"}, headers=LOCAL).status_code == 422
    assert client.put("/api/admin/parts/bulk", json={"ids": [], "action": "hide"}, headers=LOCAL).status_code == 422


def test_bulk_needs_fresh_session(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch, minutes_old=16)
    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001"], "action": "hide"}, headers=LOCAL)
    assert res.status_code == 403


def test_bulk_invalidates_the_overlay(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)
    calls = []
    monkeypatch.setattr(admin, "_invalidate", lambda: calls.append(1))
    res = client.put("/api/admin/parts/bulk", json={"ids": ["3001"], "action": "hide"}, headers=LOCAL)
    assert res.status_code == 200
    assert calls == [1]


# -- activity revert ------------------------------------------------------------------


class _FixedRows:
    """Returns the same rows for any read; for list endpoints that need no per-query logic."""

    def __init__(self, rows) -> None:
        self._rows = rows

    @contextmanager
    def connect(self):
        yield self

    def execute(self, stmt, params=None):
        return SimpleNamespace(fetchall=lambda: self._rows)


@pytest.fixture
def revert_env(monkeypatch, client, overlay):
    overlay(_snap(categories={"Bricks": {"hidden": False, "deleted": False}}))
    _sign_in(monkeypatch)
    engine = FakeEngine()
    monkeypatch.setattr(admin, "_db", lambda: engine)
    monkeypatch.setattr(admin, "_admin_part_view", lambda part_id: {"id": part_id})
    monkeypatch.setattr(admin, "_invalidate", lambda: None)
    monkeypatch.setattr(admin, "_invalidate_content", lambda page=None: None)
    return engine


def test_part_edit_records_the_values_it_replaces(client, revert_env):
    revert_env.part_rows["3001"] = SimpleNamespace(name=None, cat="Old", hidden=False, deleted=False, image_hidden=False)
    res = client.put("/api/admin/parts/3001", json={"cat": "New"}, headers=LOCAL)
    assert res.status_code == 200, res.text
    assert revert_env.details[-1] == {"cat": "New", "before": {"cat": "Old"}}


def test_category_edit_records_the_values_it_replaces(client, revert_env):
    revert_env.category_rows["Bricks"] = SimpleNamespace(hidden=False, deleted=False)
    res = client.put("/api/admin/categories/Bricks", json={"hidden": True}, headers=LOCAL)
    assert res.status_code == 200, res.text
    assert revert_env.details[-1] == {"hidden": True, "before": {"hidden": False}}


def test_content_edit_records_the_previous_text(client, revert_env):
    revert_env.content_rows[("about", "intro")] = SimpleNamespace(value="Old intro")
    res = client.put("/api/admin/content/about/intro", json={"value": "New intro"}, headers=LOCAL)
    assert res.status_code == 200, res.text
    assert revert_env.details[-1] == {"length": 9, "before": {"value": "Old intro"}}


def test_revert_part_restores_previous_values_and_logs_its_own_entry(client, revert_env):
    revert_env.part_rows["3001"] = SimpleNamespace(name=None, cat="New", hidden=False, deleted=False, image_hidden=False)
    revert_env.audit_rows[7] = SimpleNamespace(action="part.update", target="3001", detail={"cat": "New", "before": {"cat": "Old"}})
    res = client.post("/api/admin/audit/7/revert", headers=LOCAL)
    assert res.status_code == 200, res.text
    assert res.json() == {"reverted": 7, "action": "part.update", "target": "3001"}
    assert revert_env.override_writes[-1]["cat"] == "Old"
    assert revert_env.details[-1] == {"cat": "Old", "before": {"cat": "New"}, "revertOf": 7}


def test_revert_still_applies_after_the_item_was_edited_again(client, revert_env):
    revert_env.part_rows["3001"] = SimpleNamespace(name="Renamed", cat="Newer", hidden=True, deleted=False, image_hidden=False)
    revert_env.audit_rows[7] = SimpleNamespace(action="part.update", target="3001", detail={"cat": "New", "before": {"cat": "Old"}})
    res = client.post("/api/admin/audit/7/revert", headers=LOCAL)
    assert res.status_code == 200, res.text
    write = revert_env.override_writes[-1]
    assert write["cat"] == "Old"
    assert write["name"] == "Renamed" and write["hidden"] is True  # later edits to other fields survive
    assert revert_env.details[-1]["before"] == {"cat": "Newer"}


def test_revert_category_restores_previous_flags(client, revert_env):
    revert_env.category_rows["Bricks"] = SimpleNamespace(hidden=True, deleted=False)
    revert_env.audit_rows[8] = SimpleNamespace(action="category.update", target="Bricks", detail={"hidden": True, "before": {"hidden": False}})
    res = client.post("/api/admin/audit/8/revert", headers=LOCAL)
    assert res.status_code == 200, res.text
    assert revert_env.category_writes[-1]["hidden"] is False
    assert revert_env.details[-1] == {"hidden": False, "before": {"hidden": True}, "revertOf": 8}


def test_revert_content_text_restores_previous_text(client, revert_env):
    revert_env.content_rows[("about", "intro")] = SimpleNamespace(value="New intro")
    revert_env.audit_rows[9] = SimpleNamespace(action="content.text", target="about/intro", detail={"length": 9, "before": {"value": "Old intro"}})
    res = client.post("/api/admin/audit/9/revert", headers=LOCAL)
    assert res.status_code == 200, res.text
    assert revert_env.content_rows[("about", "intro")].value == "Old intro"
    assert revert_env.details[-1] == {"length": 9, "before": {"value": "New intro"}, "revertOf": 9}


def test_revert_content_text_to_the_default_removes_the_override(client, revert_env):
    revert_env.content_rows[("about", "intro")] = SimpleNamespace(value="New intro")
    revert_env.audit_rows[9] = SimpleNamespace(action="content.text", target="about/intro", detail={"length": 9, "before": {"value": None}})
    res = client.post("/api/admin/audit/9/revert", headers=LOCAL)
    assert res.status_code == 200, res.text
    assert ("about", "intro") not in revert_env.content_rows


def test_entries_written_before_this_change_cannot_be_reverted(client, revert_env):
    revert_env.audit_rows[3] = SimpleNamespace(action="part.update", target="3001", detail={"cat": "Old"})
    res = client.post("/api/admin/audit/3/revert", headers=LOCAL)
    assert res.status_code == 409
    assert revert_env.override_writes == []


def test_creations_and_unknown_entries_cannot_be_reverted(client, revert_env):
    revert_env.audit_rows[4] = SimpleNamespace(action="part.create", target="9999", detail={"name": "X", "cat": "Y"})
    assert client.post("/api/admin/audit/4/revert", headers=LOCAL).status_code == 409
    assert client.post("/api/admin/audit/404/revert", headers=LOCAL).status_code == 404


def test_revert_needs_fresh_session(monkeypatch, client, revert_env):
    revert_env.audit_rows[7] = SimpleNamespace(action="part.update", target="3001", detail={"cat": "New", "before": {"cat": "Old"}})
    _sign_in(monkeypatch, minutes_old=16)
    assert client.post("/api/admin/audit/7/revert", headers=LOCAL).status_code == 403
    assert revert_env.override_writes == []


def test_activity_list_marks_only_entries_with_a_before_state(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)
    when = datetime(2026, 12, 8, 12, 0, tzinfo=UTC)
    monkeypatch.setattr(admin, "_db", lambda: _FixedRows([
        SimpleNamespace(id=3, actor="admin-1", action="part.update", target="3001", detail={"cat": "Old", "before": {"cat": "Older"}}, created_at=when),
        SimpleNamespace(id=2, actor="admin-1", action="part.update", target="3002", detail={"cat": "Old"}, created_at=when),
        SimpleNamespace(id=1, actor="admin-1", action="part.create", target="9999", detail={"name": "X"}, created_at=when),
    ]))
    events = client.get("/api/admin/audit").json()["events"]
    assert [event["revertible"] for event in events] == [True, False, False]
    assert all("detail" not in event for event in events)


def test_admin_drawing_serves_hidden_and_deleted_parts(monkeypatch, client, overlay):
    overlay(_snap(parts={"3001": _override(id="3001", hidden=True, deleted=True, imageHidden=True)}))
    _sign_in(monkeypatch)
    calls = []

    def drawing(part_id: str) -> bytes:
        calls.append(part_id)
        return b'{"shapes":[{"pts":[[0,0],[1,1]],"closed":false,"fill":null,"stroke":0,"w":1}]}'

    monkeypatch.setattr(admin, "_drawing", drawing)
    res = client.get("/api/admin/parts/3001/drawing")
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("application/json")
    assert res.headers["cache-control"] == "no-store"
    assert res.json()["shapes"][0]["pts"] == [[0, 0], [1, 1]]
    assert calls == ["3001"]


def test_admin_drawing_requires_admin(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch, admin_role=False)
    monkeypatch.setattr(admin, "_drawing", lambda part_id: b"{}")
    assert client.get("/api/admin/parts/3001/drawing").status_code == 403


def test_admin_drawing_unknown_part_is_404_without_rendering(monkeypatch, client, overlay):
    overlay(_snap())
    _sign_in(monkeypatch)

    def must_not_render(part_id: str) -> bytes:
        raise AssertionError("unknown parts must not reach the renderer")

    monkeypatch.setattr(admin, "_drawing", must_not_render)
    assert client.get("/api/admin/parts/nope/drawing").status_code == 404
    assert client.get("/api/admin/parts/..%2Fetc/drawing").status_code == 404


# -- catalog overlay ----------------------------------------------------------------------


def test_hidden_and_renamed_parts(overlay):
    overlay(_snap(parts={"3002": _override(id="3002", hidden=True), "3001": _override(id="3001", name="Long brick")}))
    before = copy.deepcopy(PAYLOAD)
    out = admin.apply_catalog(PAYLOAD, member=True)
    assert [p["id"] for p in out["parts"]] == ["3001", "3710"]
    assert out["parts"][0]["name"] == "Long brick"
    assert PAYLOAD == before, "source payload must not be rewritten"


def test_hidden_category_hides_its_parts(overlay):
    overlay(_snap(categories={"Plates": {"name": "Plates", "hidden": True, "deleted": False}}))
    out = admin.apply_catalog(PAYLOAD, member=False)
    assert "3710" not in [p["id"] for p in out["parts"]]


def test_category_override_moves_part_into_hidden_category(overlay):
    overlay(
        _snap(
            parts={"3001": _override(id="3001", cat="Plates")},
            categories={"Plates": {"name": "Plates", "hidden": True, "deleted": False}},
        )
    )
    out = admin.apply_catalog(PAYLOAD, member=True)
    assert "3001" not in [p["id"] for p in out["parts"]]


def test_member_only_parts_are_added_for_members_not_guests(overlay):
    new = _override(id="9999", name="Custom tile", cat="Tiles", isNew=True)
    deleted_new = _override(id="9998", name="Gone", cat="Tiles", isNew=True, deleted=True)
    overlay(_snap(parts={"9999": new, "9998": deleted_new}))
    members = admin.apply_catalog(PAYLOAD, member=True)
    guests = admin.apply_catalog(PAYLOAD, member=False)
    assert [p["id"] for p in members["parts"]][-1] == "9999"
    assert members["parts"][-1]["source"] == "admin"
    assert "9998" not in [p["id"] for p in members["parts"]]
    assert "9999" not in [p["id"] for p in guests["parts"]]


def test_stats_and_tier_are_preserved(overlay):
    overlay(_snap(parts={"3001": _override(id="3001", hidden=True)}))
    out = admin.apply_catalog(PAYLOAD, member=True)
    assert {k: v for k, v in out.items() if k != "parts"} == {k: v for k, v in PAYLOAD.items() if k != "parts"}


def test_artwork_metadata_attached_and_blocked_when_image_hidden(overlay):
    art = {"id": "a", "width": 64, "height": 32, "screenKey": "s", "printKey": "p", "thumbKey": "t"}
    overlay(_snap(artwork={"3001": art, "3002": art}, parts={"3002": _override(id="3002", imageHidden=True)}))
    out = {p["id"]: p for p in admin.apply_catalog(PAYLOAD, member=True)["parts"]}
    assert out["3001"]["artwork"] == {
        "url": "/api/catalog-artwork/3001",
        "printUrl": "/api/catalog-artwork/3001?print=true",
        "width": 64,
        "height": 32,
    }
    assert "artwork" not in out["3002"]
    assert admin.artwork_for("3002") is None


def test_assert_part_visible_rules(overlay):
    overlay(
        _snap(
            parts={
                "3002": _override(id="3002", hidden=True),
                "9999": _override(id="9999", name="New", cat="Tiles", isNew=True),
            }
        )
    )
    admin.assert_part_visible("3001")
    admin.assert_part_visible("9999")
    for part_id in ("3002", "nope"):
        with pytest.raises(admin.HTTPException) as info:
            admin.assert_part_visible(part_id)
        assert info.value.status_code == 404


def test_part_override_lookup(overlay):
    overlay(_snap(parts={"3001": _override(id="3001", name="X")}))
    assert admin.part_override("3001")["name"] == "X"
    assert admin.part_override("3002") is None


# -- artwork processing ---------------------------------------------------------------------


def _encode(image: Image.Image, fmt: str) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=fmt)
    return buffer.getvalue()


def test_png_with_transparency_is_normalised_to_screen_and_print_outputs():
    source = Image.new("RGBA", (40, 20), (200, 0, 0, 0))
    source.paste((0, 0, 255, 255), (20, 0, 40, 20))
    result = admin.normalise_artwork(_encode(source, "PNG"))
    assert (result.source_format, result.width, result.height) == ("PNG", 40, 20)
    screen = Image.open(io.BytesIO(result.screen_png))
    assert screen.format == "PNG" and screen.mode == "RGBA"
    assert screen.getpixel((0, 0))[3] == 0
    printed = Image.open(io.BytesIO(result.print_jpeg))
    assert printed.format == "JPEG"
    assert all(channel > 240 for channel in printed.convert("RGB").getpixel((0, 0)))
    thumb = Image.open(io.BytesIO(result.thumb_png))
    assert max(thumb.size) <= admin.THUMB_PX


def test_jpeg_and_webp_are_accepted():
    jpeg = admin.normalise_artwork(_encode(Image.new("RGB", (16, 16), (10, 200, 10)), "JPEG"))
    assert jpeg.source_format == "JPEG"
    webp = admin.normalise_artwork(_encode(Image.new("RGB", (16, 16), (10, 200, 10)), "WEBP"))
    assert webp.source_format == "WEBP"


def test_svg_and_gif_are_rejected():
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    with pytest.raises(admin.HTTPException) as svg_info:
        admin.normalise_artwork(svg)
    assert svg_info.value.status_code == 422
    gif = _encode(Image.new("RGB", (4, 4)), "GIF")
    with pytest.raises(admin.HTTPException) as gif_info:
        admin.normalise_artwork(gif)
    assert gif_info.value.status_code == 415


def test_oversize_upload_is_rejected_before_decoding():
    with pytest.raises(admin.HTTPException) as info:
        admin.normalise_artwork(b"\0" * (admin.MAX_UPLOAD_BYTES + 1))
    assert info.value.status_code == 413


def test_pixel_budget_is_enforced(monkeypatch):
    monkeypatch.setattr(admin, "MAX_PIXELS", 100)
    with pytest.raises(admin.HTTPException) as info:
        admin.normalise_artwork(_encode(Image.new("RGB", (20, 20)), "PNG"))
    assert info.value.status_code == 413


def test_upload_limits_match_the_brief():
    assert admin.MAX_UPLOAD_BYTES == 5 * 1024 * 1024
    assert admin.MAX_PIXELS == 20_000_000


# -- inline artwork and redirect ----------------------------------------------------------

ART = {"id": "a", "width": 10, "height": 10, "screenKey": "scr", "printKey": "prt", "thumbKey": "thm"}


class ByteStore:
    """Fake private bucket that serves fixed bytes and records reads and signed URLs."""

    def __init__(self) -> None:
        self.reads: list[str] = []

    def read(self, key: str) -> bytes:
        self.reads.append(key)
        return f"bytes:{key}".encode()

    def signed_url(self, key: str) -> str:
        return f"https://signed.example/{key}"


@pytest.mark.parametrize(
    ("query", "key", "mime"),
    [
        ("?inline=true", "scr", "image/png"),
        ("?print=true&inline=true", "prt", "image/jpeg"),
        ("?thumb=true&inline=true", "thm", "image/png"),
        ("?thumb=true&print=true&inline=true", "thm", "image/png"),
    ],
)
def test_inline_artwork_serves_same_origin_bytes_with_matching_mime(monkeypatch, client, overlay, query, key, mime):
    overlay(_snap(artwork={"3001": ART}))
    monkeypatch.setattr(admin, "optional_member", lambda request: None)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"3001"}))
    store = ByteStore()
    monkeypatch.setattr(admin, "_storage", store)
    res = client.get(f"/api/catalog-artwork/3001{query}", follow_redirects=False)
    assert res.status_code == 200
    assert "location" not in res.headers
    assert res.headers["content-type"] == mime
    assert res.content == f"bytes:{key}".encode()
    assert store.reads == [key]


def test_redirect_remains_the_default_without_inline(monkeypatch, client, overlay):
    overlay(_snap(artwork={"3001": ART}))
    monkeypatch.setattr(admin, "optional_member", lambda request: None)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"3001"}))
    store = ByteStore()
    monkeypatch.setattr(admin, "_storage", store)
    res = client.get("/api/catalog-artwork/3001?print=true", follow_redirects=False)
    assert res.status_code == 302
    assert res.headers["location"] == "https://signed.example/prt"
    assert store.reads == []


def test_inline_artwork_for_guest_outside_starter_set_is_denied(monkeypatch, client, overlay):
    overlay(_snap(artwork={"3001": ART}))
    monkeypatch.setattr(admin, "optional_member", lambda request: None)
    monkeypatch.setattr(admin, "_starter_ids", lambda: frozenset({"3002"}))
    store = ByteStore()
    monkeypatch.setattr(admin, "_storage", store)
    res = client.get("/api/catalog-artwork/3001?inline=true", follow_redirects=False)
    assert res.status_code == 404
    assert store.reads == []


def test_inline_artwork_for_hidden_part_is_denied_to_non_admin_member(monkeypatch, client, overlay):
    overlay(_snap(parts={"3001": _override(id="3001", hidden=True)}, artwork={"3001": ART}))
    monkeypatch.setattr(admin, "optional_member", lambda request: {"id": "m", "email": "", "name": ""})
    monkeypatch.setattr(admin, "_is_admin_quiet", lambda user_id: False)
    store = ByteStore()
    monkeypatch.setattr(admin, "_storage", store)
    res = client.get("/api/catalog-artwork/3001?inline=true", follow_redirects=False)
    assert res.status_code == 404
    assert store.reads == []


def test_inline_artwork_for_image_hidden_part_is_denied_even_to_admin(monkeypatch, client, overlay):
    overlay(_snap(parts={"3001": _override(id="3001", imageHidden=True)}, artwork={"3001": ART}))
    monkeypatch.setattr(admin, "optional_member", lambda request: {"id": "m", "email": "", "name": ""})
    monkeypatch.setattr(admin, "_is_admin_quiet", lambda user_id: True)
    store = ByteStore()
    monkeypatch.setattr(admin, "_storage", store)
    res = client.get("/api/catalog-artwork/3001?inline=true", follow_redirects=False)
    assert res.status_code == 404
    assert store.reads == []


# -- upload cleanup -------------------------------------------------------------------------


class RecordingStore:
    """Fake bucket: fails the Nth put, and optionally fails deletes for keys ending in a suffix."""

    def __init__(self, *, fail_put_on: int | None = None, fail_delete_suffix: str | None = None) -> None:
        self.objects: dict[str, bytes] = {}
        self.puts: list[str] = []
        self.deletes: list[str] = []
        self._fail_put_on = fail_put_on
        self._fail_delete_suffix = fail_delete_suffix

    def put(self, key: str, body: bytes, content_type: str) -> None:
        index = len(self.puts)
        self.puts.append(key)
        if index == self._fail_put_on:
            raise RuntimeError("s3 put boom")
        self.objects[key] = body

    def delete(self, key: str) -> None:
        self.deletes.append(key)
        if self._fail_delete_suffix and key.endswith(self._fail_delete_suffix):
            raise RuntimeError("s3 delete boom")
        self.objects.pop(key, None)


class _Rows:
    """Minimal stand-in for a SQLAlchemy result holding at most one row."""

    def __init__(self, row) -> None:
        self._row = row

    def fetchone(self):
        return self._row


class FakeEngine:
    """Records SQL per transaction; the insert of new artwork can be made to fail."""

    def __init__(self, *, fail_insert: bool = False) -> None:
        self.fail_insert = fail_insert
        self.statements: list[str] = []
        self.targets: list[str] = []
        self.details: list[dict] = []
        self.commits = 0
        self.rollbacks = 0
        # Stored rows the SELECTs read back (keyed like the WHERE clauses).
        self.part_rows: dict[str, SimpleNamespace] = {}
        self.category_rows: dict[str, SimpleNamespace] = {}
        self.content_rows: dict[tuple[str, str], SimpleNamespace] = {}
        self.audit_rows: dict[int, SimpleNamespace] = {}
        # Parameters of every override write, in order.
        self.override_writes: list[dict] = []
        self.category_writes: list[dict] = []

    @contextmanager
    def begin(self):
        conn = self

        try:
            yield conn
        except BaseException:
            self.rollbacks += 1
            raise
        self.commits += 1

    def execute(self, stmt, params=None):
        sql = str(stmt)
        if sql.lstrip().upper().startswith("SELECT"):
            if "FROM part_overrides WHERE" in sql:
                return _Rows(self.part_rows.get(params["p"]))
            if "FROM category_overrides WHERE" in sql:
                return _Rows(self.category_rows.get(params["n"]))
            if "FROM page_content WHERE" in sql:
                return _Rows(self.content_rows.get((params["p"], params["k"])))
            if "FROM admin_audit WHERE" in sql:
                return _Rows(self.audit_rows.get(params["i"]))
        if "INSERT INTO category_overrides" in sql:
            self.statements.append("category")
            self.targets.append(params["n"])
            self.category_writes.append(dict(params))
            return None
        if "INSERT INTO page_content" in sql or "DELETE FROM page_content" in sql:
            self.statements.append("content")
            self.targets.append(f"{params['p']}/{params['k']}")
            if "DELETE" not in sql:
                self.content_rows[(params["p"], params["k"])] = SimpleNamespace(value=params["v"])
            else:
                self.content_rows.pop((params["p"], params["k"]), None)
            return None
        if "INSERT INTO catalog_artwork" in sql:
            self.statements.append("insert")
            if self.fail_insert:
                raise RuntimeError("db boom")
        elif "UPDATE catalog_artwork" in sql:
            self.statements.append("replace")
        elif "INSERT INTO part_overrides" in sql:
            self.statements.append("override")
            self.targets.append(params["p"] if params else "?")
            self.override_writes.append(dict(params or {}))
        elif "pg_advisory_xact_lock" in sql:
            self.statements.append("lock")
        elif "INSERT INTO admin_audit" in sql:
            self.statements.append("audit")
            self.targets.append(params["t"] if params else "?")
            if params and params.get("d"):
                self.details.append(json.loads(params["d"]))


def _upload(part_id: str = "3001"):
    data = _encode(Image.new("RGB", (16, 16), (10, 200, 10)), "PNG")
    return admin.upload_artwork(part_id, file=UploadFile(file=io.BytesIO(data), filename="art.png"), actor={"id": "admin-1"})


def _no_database():
    raise AssertionError("database must not be reached when storage fails first")


def test_put_failure_removes_only_derived_objects_written_by_this_attempt(monkeypatch, overlay):
    overlay(_snap())
    store = RecordingStore(fail_put_on=2)
    monkeypatch.setattr(admin, "_storage", store)
    monkeypatch.setattr(admin, "_db", _no_database)
    with pytest.raises(RuntimeError, match="s3 put boom"):
        _upload()
    screen_key, print_key = store.puts[1], store.puts[2]
    assert print_key.endswith("/print.jpg")
    assert store.deletes == [screen_key, print_key]
    assert all(key.endswith("/source.png") for key in store.objects)


def test_db_failure_rolls_back_and_removes_new_derived_objects(monkeypatch, overlay):
    overlay(_snap())
    store = RecordingStore()
    engine = FakeEngine(fail_insert=True)
    monkeypatch.setattr(admin, "_storage", store)
    monkeypatch.setattr(admin, "_db", lambda: engine)
    with pytest.raises(RuntimeError, match="db boom"):
        _upload()
    assert len(store.deletes) == 3
    assert {key.rsplit("/", 1)[1] for key in store.deletes} == {"screen.png", "print.jpg", "thumb.png"}
    assert all(key.endswith("/source.png") for key in store.objects)
    assert engine.statements == ["lock", "replace", "insert"]
    assert engine.commits == 0
    assert engine.rollbacks == 1


def test_cleanup_failure_does_not_mask_the_original_error(monkeypatch, overlay):
    overlay(_snap())
    store = RecordingStore(fail_put_on=3, fail_delete_suffix="/screen.png")
    monkeypatch.setattr(admin, "_storage", store)
    monkeypatch.setattr(admin, "_db", _no_database)
    with pytest.raises(RuntimeError, match="s3 put boom"):
        _upload()
    assert [key.rsplit("/", 1)[1] for key in store.deletes] == ["screen.png", "print.jpg", "thumb.png"]
    assert not any(key.endswith("/print.jpg") for key in store.objects)
