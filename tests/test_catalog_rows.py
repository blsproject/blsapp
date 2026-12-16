"""/api/catalog?format=rows: the compact row form carries the same visible parts as the object form."""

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


def _set_tier(monkeypatch: pytest.MonkeyPatch, member: bool) -> None:
    monkeypatch.setattr(main, "optional_member", lambda request: MEMBER if member else None)


@pytest.mark.parametrize("member", [False, True], ids=["guest", "member"])
def test_rows_form_has_columns_and_the_visible_parts(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, member: bool
) -> None:
    _set_tier(monkeypatch, member)
    objects = client.get("/api/catalog").json()
    rows_response = client.get("/api/catalog?format=rows")
    assert rows_response.status_code == 200
    rows = rows_response.json()

    assert rows["columns"] == main.CATALOG_ROW_COLUMNS
    assert "parts" not in rows
    visible = [p for p in objects["parts"] if not (p.get("hidden") or p.get("deleted"))]
    assert len(rows["rows"]) == len(visible)
    assert {row[0] for row in rows["rows"]} == {p["id"] for p in visible}
    assert rows["count"] == objects["count"]
    assert rows["source"] == objects["source"]


def test_rows_form_matches_object_fields_per_part(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_tier(monkeypatch, True)
    objects = {p["id"]: p for p in client.get("/api/catalog").json()["parts"]}
    columns = client.get("/api/catalog?format=rows").json()["columns"]
    for row in client.get("/api/catalog?format=rows").json()["rows"][:500]:
        part = objects[row[0]]
        values = dict(zip(columns, row))
        assert values["name"] == part.get("name")
        assert values["cat"] == part.get("cat")
        assert values["drawingId"] == part.get("drawingId")
        assert values["artwork"] == part.get("artwork")
        assert values["imageHidden"] == bool(part.get("imageHidden"))
        assert values["adminOverride"] == bool(part.get("adminOverride"))


def test_rows_form_has_its_own_etag_and_revalidates(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _set_tier(monkeypatch, True)
    objects = client.get("/api/catalog")
    rows = client.get("/api/catalog?format=rows")
    assert rows.headers["etag"] != objects.headers["etag"]
    assert rows.headers["etag"].startswith('W/"member-rows')

    revalidated = client.get("/api/catalog?format=rows", headers={"If-None-Match": rows.headers["etag"]})
    assert revalidated.status_code == 304
    assert client.get("/api/catalog?format=rows", headers={"If-None-Match": objects.headers["etag"]}).status_code == 200
