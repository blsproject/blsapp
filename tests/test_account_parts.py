"""Member favorites and recent parts: GET/PUT /api/account/parts.

``require_member`` and ``get_engine`` are replaced so no database or Neon Auth is
touched. The fake engine stores ``member_parts`` rows per user and fails on SQL it
does not know.

Run with: ``uv run pytest tests/test_account_parts.py``
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import accounts

USER = {"id": "user-a", "email": "a@example.com", "name": "A", "emailVerified": True}


class FakeEngine:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []
        self.fail_insert = False

    def _run(self, raw_sql: str, params: Any) -> Any:
        sql = " ".join(raw_sql.split())
        if sql.startswith("SELECT kind, part_id FROM member_parts"):
            found = [r for r in self.rows if r["user_id"] == params["u"]]
            found.sort(key=lambda r: (r["kind"], r["position"]))
            return SimpleNamespace(fetchall=lambda: [SimpleNamespace(kind=r["kind"], part_id=r["part_id"]) for r in found])
        if sql == "DELETE FROM member_parts WHERE user_id = :u":
            self.rows = [r for r in self.rows if r["user_id"] != params["u"]]
            return SimpleNamespace(rowcount=1)
        if sql.startswith("INSERT INTO member_parts"):
            if self.fail_insert:
                raise RuntimeError("boom")
            batch = params if isinstance(params, list) else [params]
            for item in batch:
                self.rows.append(
                    {"user_id": item["u"], "kind": item["k"], "part_id": item["p"], "position": item["i"]}
                )
            return SimpleNamespace(rowcount=len(batch))
        raise AssertionError(f"unexpected SQL: {sql}")

    @contextmanager
    def _tx(self) -> Iterator[Any]:
        # Transactional: a failure restores the rows, as Postgres would roll back.
        saved = [dict(r) for r in self.rows]
        conn = SimpleNamespace(execute=lambda stmt, params=None: self._run(str(stmt), params))
        try:
            yield conn
        except Exception:
            self.rows = saved
            raise

    def connect(self) -> Any:
        return self._tx()

    def begin(self) -> Any:
        return self._tx()


@pytest.fixture
def engine(monkeypatch: pytest.MonkeyPatch) -> FakeEngine:
    fake = FakeEngine()
    monkeypatch.setattr(accounts, "get_engine", lambda: fake)
    monkeypatch.setattr(accounts, "require_member", lambda request: dict(USER))
    return fake


@pytest.fixture
def client(engine: FakeEngine) -> TestClient:
    app = FastAPI()
    app.include_router(accounts.router)
    return TestClient(app)


def test_empty_when_nothing_saved(client: TestClient) -> None:
    res = client.get("/api/account/parts")
    assert res.status_code == 200
    assert res.json() == {"favorites": [], "recents": []}


def test_put_then_get_round_trips_in_order(client: TestClient) -> None:
    body = {"favorites": ["3001", "custom-abc"], "recents": ["3024", "3003", "3001"]}
    res = client.put("/api/account/parts", json=body)
    assert res.status_code == 200
    assert res.json()["favorites"] == ["3001", "custom-abc"]
    assert res.json()["recents"] == ["3024", "3003", "3001"]
    assert client.get("/api/account/parts").json() == body


def test_put_replaces_previous_lists(client: TestClient) -> None:
    client.put("/api/account/parts", json={"favorites": ["3001"], "recents": ["3024"]})
    client.put("/api/account/parts", json={"favorites": [], "recents": ["3003"]})
    assert client.get("/api/account/parts").json() == {"favorites": [], "recents": ["3003"]}


def test_duplicates_are_collapsed_keeping_first_position(client: TestClient) -> None:
    client.put("/api/account/parts", json={"favorites": ["3001", "3001", "3024"], "recents": ["3024", "3001", "3024"]})
    assert client.get("/api/account/parts").json() == {"favorites": ["3001", "3024"], "recents": ["3024", "3001"]}


def test_same_id_may_be_favorite_and_recent(client: TestClient) -> None:
    client.put("/api/account/parts", json={"favorites": ["3001"], "recents": ["3001"]})
    assert client.get("/api/account/parts").json() == {"favorites": ["3001"], "recents": ["3001"]}


def test_recents_capped_at_twenty(client: TestClient) -> None:
    recents = [f"p{i}" for i in range(21)]
    assert client.put("/api/account/parts", json={"recents": recents}).status_code == 422


def test_favorites_capped_at_two_hundred(client: TestClient) -> None:
    favorites = [f"f{i}" for i in range(201)]
    assert client.put("/api/account/parts", json={"favorites": favorites}).status_code == 422


@pytest.mark.parametrize("bad", ["", "a b", "../etc", "x" * 121, "3001;DROP", "émoji"])
def test_rejects_malformed_part_ids(client: TestClient, bad: str) -> None:
    assert client.put("/api/account/parts", json={"favorites": [bad]}).status_code == 422
    assert client.put("/api/account/parts", json={"recents": [bad]}).status_code == 422


def test_failed_write_keeps_previous_lists(client: TestClient, engine: FakeEngine) -> None:
    client.put("/api/account/parts", json={"favorites": ["3001"], "recents": ["3024"]})
    engine.fail_insert = True
    with pytest.raises(RuntimeError):
        client.put("/api/account/parts", json={"favorites": ["9999"], "recents": []})
    engine.fail_insert = False
    assert client.get("/api/account/parts").json() == {"favorites": ["3001"], "recents": ["3024"]}


def test_members_do_not_see_each_others_lists(client: TestClient, engine: FakeEngine, monkeypatch: pytest.MonkeyPatch) -> None:
    client.put("/api/account/parts", json={"favorites": ["3001"]})
    monkeypatch.setattr(accounts, "require_member", lambda request: {**USER, "id": "user-b"})
    assert client.get("/api/account/parts").json() == {"favorites": [], "recents": []}
