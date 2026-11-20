"""Acceptance tests for the two catalog tiers: guests get the starter set, members the full catalog.

Run with: ``uv run pytest tests/test_catalog_tiers.py``
Runs against the real data/ files. Only the session check (``optional_member``)
is replaced, so a test can act as a signed-in member without an accounts database.
"""

from __future__ import annotations

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.exc import SQLAlchemyError
from starlette.requests import Request

import accounts
import main

MEMBER = {"id": "member-1", "email": "member@example.com", "name": "Member"}
FULL_CATALOG_MIN = 70_000


@pytest.fixture(scope="module")
def client() -> TestClient:
    if not main.rebrickable.available:
        pytest.skip("data/rebrickable-parts.csv.gz is not present")
    if not main.source.available:
        pytest.skip("data/complete.zip is not present")
    return TestClient(main.app)


def _as_guest(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "optional_member", lambda request: None)


def _as_member(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "optional_member", lambda request: MEMBER)


def _ids(response) -> set[str]:
    return {part["id"] for part in response.json()["parts"]}


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------


def test_anonymous_catalog_is_the_starter_set(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _as_guest(monkeypatch)
    response = client.get("/api/catalog")
    assert response.status_code == 200
    ids = _ids(response)
    assert {"3001", "3068b"} <= ids
    assert ids == set(main.catalog.starter_ids())
    assert response.json()["count"] == len(ids) < 100


def test_member_catalog_is_the_full_catalog(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _as_member(monkeypatch)
    response = client.get("/api/catalog")
    assert response.status_code == 200
    payload = response.json()
    assert payload["count"] >= FULL_CATALOG_MIN, payload["count"]
    assert {"3001", "3068b"} <= _ids(response)
    assert "2357" in _ids(response)


# ---------------------------------------------------------------------------
# Drawings
# ---------------------------------------------------------------------------


def test_guest_can_draw_starter_parts(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _as_guest(monkeypatch)
    response = client.get("/api/drawings/3001")
    assert response.status_code == 200
    assert response.json()["shapes"]


def test_guest_drawing_of_full_catalog_part_is_unauthorized(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _as_guest(monkeypatch)
    assert main.catalog.drawing_for("2357") is not None
    assert "2357" not in main.catalog.starter_ids()
    assert client.get("/api/drawings/2357").status_code == 401


def test_guest_drawing_of_unknown_part_is_not_found(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _as_guest(monkeypatch)
    assert client.get("/api/drawings/999999999").status_code == 404


def test_member_can_draw_full_catalog_part(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _as_member(monkeypatch)
    response = client.get("/api/drawings/2357")
    assert response.status_code == 200
    assert response.json()["shapes"]


# ---------------------------------------------------------------------------
# Optional session lookup
# ---------------------------------------------------------------------------


def test_optional_member_without_cookie_is_none() -> None:
    request = Request({"type": "http", "headers": []})
    assert accounts.optional_member(request) is None


MEMBER_TOKEN = "member-token"


@pytest.fixture
def session_lookup(monkeypatch: pytest.MonkeyPatch) -> None:
    """Replace only the database lookup: a cookie holding MEMBER_TOKEN is the member's session."""

    def fake_require_member(request: Request) -> dict[str, str]:
        if accounts._session_token(request) == MEMBER_TOKEN:
            return dict(MEMBER)
        raise HTTPException(status_code=401, detail="Sign in required")

    monkeypatch.setattr(accounts, "require_member", fake_require_member)
    monkeypatch.setattr(main, "optional_member", accounts.optional_member)


def _session_cookie(client: TestClient, signed_in: bool) -> None:
    client.cookies.clear()
    if signed_in:
        client.cookies.set(accounts.SESSION_COOKIES[0], MEMBER_TOKEN)


def test_optional_member_returns_the_member_from_require_member(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(accounts, "require_member", lambda request: MEMBER)
    request = Request({"type": "http", "headers": []})
    assert accounts.optional_member(request) == MEMBER


@pytest.mark.parametrize(
    "failure",
    [
        HTTPException(status_code=401, detail="Sign in required"),
        SQLAlchemyError("accounts database unreachable"),
        OSError("connection refused"),
    ],
    ids=["invalid-session", "database-error", "network-error"],
)
def test_optional_member_treats_failures_as_guest(monkeypatch: pytest.MonkeyPatch, failure: Exception) -> None:
    def failing_require_member(request: Request) -> dict[str, str]:
        raise failure

    monkeypatch.setattr(accounts, "require_member", failing_require_member)
    request = Request({"type": "http", "headers": []})
    assert accounts.optional_member(request) is None


def test_catalog_serves_starter_set_when_accounts_database_is_down(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    def failing_require_member(request: Request) -> dict[str, str]:
        raise SQLAlchemyError("accounts database unreachable")

    monkeypatch.setattr(accounts, "require_member", failing_require_member)
    monkeypatch.setattr(main, "optional_member", accounts.optional_member)
    response = client.get("/api/catalog")
    assert response.status_code == 200
    assert _ids(response) == set(main.catalog.starter_ids())


# ---------------------------------------------------------------------------
# Cache headers and gzip tiers, driven through the real session check
# ---------------------------------------------------------------------------


def test_catalog_is_private_and_varies_on_cookie(
    session_lookup: None, client: TestClient
) -> None:
    _session_cookie(client, signed_in=False)
    response = client.get("/api/catalog")
    assert response.headers["cache-control"] == "private, no-store"
    vary = {part.strip().lower() for part in response.headers["vary"].split(",")}
    assert {"accept-encoding", "cookie"} <= vary


def test_drawing_is_private_and_varies_on_cookie(
    session_lookup: None, client: TestClient
) -> None:
    _session_cookie(client, signed_in=True)
    response = client.get("/api/drawings/2357")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert "cookie" in response.headers["vary"].lower()


def test_gzip_catalog_tier_follows_the_session_on_one_client(
    session_lookup: None, client: TestClient
) -> None:
    starter = set(main.catalog.starter_ids())
    gzip_headers = {"Accept-Encoding": "gzip"}

    sequence = [False, True, False, True, False]
    for signed_in in sequence:
        _session_cookie(client, signed_in=signed_in)
        response = client.get("/api/catalog", headers=gzip_headers)
        assert response.status_code == 200
        assert response.headers["content-encoding"] == "gzip"
        ids = _ids(response)
        if signed_in:
            assert "2357" in ids
            assert response.json()["count"] >= FULL_CATALOG_MIN
        else:
            assert ids == starter, f"guest received {len(ids)} parts after a member request"
            assert "2357" not in ids


def test_gzip_and_plain_catalog_agree_for_each_tier(
    session_lookup: None, client: TestClient
) -> None:
    for signed_in in (False, True):
        _session_cookie(client, signed_in=signed_in)
        gzipped = client.get("/api/catalog", headers={"Accept-Encoding": "gzip"})
        plain = client.get("/api/catalog", headers={"Accept-Encoding": "identity"})
        assert "content-encoding" not in plain.headers
        assert _ids(gzipped) == _ids(plain)
        assert gzipped.json()["count"] == plain.json()["count"]
