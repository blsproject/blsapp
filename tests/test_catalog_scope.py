"""/api/catalog?scope=starter: a member gets the free-tier parts but the full category list."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main

MEMBER = {"id": "member-1", "email": "member@example.com", "name": "Member"}


@pytest.fixture(scope="module")
def client() -> TestClient:
    if not main.rebrickable.available:
        pytest.skip("data/rebrickable-parts.csv.gz is not present")
    if not main.source.available:
        pytest.skip("data/complete.zip is not present")
    return TestClient(main.app)


def _set_member(monkeypatch: pytest.MonkeyPatch, member: bool) -> None:
    monkeypatch.setattr(main, "optional_member", lambda request: MEMBER if member else None)


def _ids(payload: dict) -> set[str]:
    return {part["id"] for part in payload["parts"]}


def test_member_starter_scope_is_the_guest_parts(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_member(monkeypatch, False)
    guest = client.get("/api/catalog").json()
    _set_member(monkeypatch, True)
    starter = client.get("/api/catalog?scope=starter").json()
    assert _ids(starter) == _ids(guest) == set(main.catalog.starter_ids())
    assert starter["count"] == guest["count"]


def test_member_starter_scope_lists_the_full_categories(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_member(monkeypatch, True)
    full = client.get("/api/catalog").json()
    starter = client.get("/api/catalog?scope=starter").json()
    assert starter["categories"] == full["categories"]
    assert sum(c["count"] for c in full["categories"]) == full["count"]
    assert len(starter["parts"]) < full["count"]


def test_guest_categories_describe_the_starter_parts(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_member(monkeypatch, False)
    guest = client.get("/api/catalog").json()
    assert sum(c["count"] for c in guest["categories"]) == guest["count"]


def test_member_starter_scope_has_its_own_etag(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_member(monkeypatch, True)
    starter = client.get("/api/catalog?scope=starter&format=rows")
    full = client.get("/api/catalog?format=rows")
    assert starter.headers["etag"].startswith('W/"member-starter-rows')
    assert starter.headers["etag"] != full.headers["etag"]
    assert client.get(
        "/api/catalog?scope=starter&format=rows", headers={"If-None-Match": starter.headers["etag"]}
    ).status_code == 304
