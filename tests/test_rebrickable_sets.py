from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import rebrickable_sets


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    app = FastAPI()
    app.include_router(rebrickable_sets.router)
    monkeypatch.setattr(rebrickable_sets, "optional_member", lambda request: {"id": "member-1"})
    monkeypatch.setattr(rebrickable_sets, "_api_key", lambda: "test-key")
    rebrickable_sets._cache.clear()
    rebrickable_sets._colors_cache = None
    return TestClient(app)


REAL_ASYNC_CLIENT = httpx.AsyncClient


def _stub_upstream(monkeypatch: pytest.MonkeyPatch, handler):
    def factory(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(handler)
        return REAL_ASYNC_CLIENT(*args, **kwargs)

    monkeypatch.setattr(rebrickable_sets.httpx, "AsyncClient", factory)


def test_set_parts_grouped_by_part_and_color_and_spares_excluded(client, monkeypatch):
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/parts/"):
            assert request.url.params["inc_spares"] == "0"
            return httpx.Response(200, json={
                "count": 3,
                "next": None,
                "results": [
                    {"part": {"part_num": "3001", "name": "Brick 2 x 4"}, "color": {"id": 5, "name": "Red", "rgb": "C91A09"}, "quantity": 2, "is_spare": False},
                    {"part": {"part_num": "3001", "name": "Brick 2 x 4"}, "color": {"id": 1, "name": "Blue", "rgb": "0055BF"}, "quantity": 1, "is_spare": False},
                    {"part": {"part_num": "3001", "name": "Brick 2 x 4"}, "color": {"id": 5, "name": "Red", "rgb": "C91A09"}, "quantity": 1, "is_spare": True},
                ],
            })
        return httpx.Response(200, json={"set_num": "31120-1", "name": "Medieval Castle", "year": 2021, "num_parts": 1426, "set_img_url": "https://rebrickable.com/media/sets/31120-1.jpg"})

    _stub_upstream(monkeypatch, handler)
    response = client.get("/api/sets/31120-1/parts")
    assert response.status_code == 200
    data = response.json()
    assert data["set"] == {"setNum": "31120-1", "name": "Medieval Castle", "year": 2021, "numParts": 1426, "imageUrl": "https://rebrickable.com/media/sets/31120-1.jpg"}
    assert data["parts"] == [{
        "partId": "3001", "name": "Brick 2 x 4", "quantity": 3,
        "colors": [
            {"colorId": 1, "colorName": "Blue", "rgb": "0055BF", "quantity": 1},
            {"colorId": 5, "colorName": "Red", "rgb": "C91A09", "quantity": 2},
        ],
    }]
    assert len(requests) == 2
    assert requests[0].headers["Authorization"] == "key test-key"


def test_bare_set_number_defaults_to_first_variant_and_cache_avoids_repeat(client, monkeypatch):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        if request.url.path.endswith("/parts/"):
            return httpx.Response(200, json={"count": 0, "next": None, "results": []})
        assert request.url.path.endswith("/lego/sets/31120-1/")
        return httpx.Response(200, json={"set_num": "31120-1", "name": "Medieval Castle", "year": 2021, "num_parts": 0})

    _stub_upstream(monkeypatch, handler)
    assert client.get("/api/sets/31120/parts").status_code == 200
    assert client.get("/api/sets/31120-1/parts").status_code == 200
    assert len(calls) == 2


def test_requires_member_and_secret(client, monkeypatch):
    monkeypatch.setattr(rebrickable_sets, "optional_member", lambda request: None)
    assert client.get("/api/sets/31120/parts").status_code == 401
    monkeypatch.setattr(rebrickable_sets, "optional_member", lambda request: {"id": "member-1"})
    monkeypatch.setattr(rebrickable_sets, "_api_key", lambda: "")
    rebrickable_sets._cache.clear()
    assert client.get("/api/sets/31120/parts").status_code == 503


def test_validation_and_upstream_errors(client, monkeypatch):
    assert client.get("/api/sets/not-a-set/parts").status_code == 422

    def missing(request: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"detail": "not found"})

    _stub_upstream(monkeypatch, missing)
    assert client.get("/api/sets/99999999-1/parts").status_code == 404

    rebrickable_sets._cache.clear()

    def throttled(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"detail": "slow down"})

    _stub_upstream(monkeypatch, throttled)
    assert client.get("/api/sets/31120/parts").status_code == 503


def test_rejects_unsafe_next_url(client, monkeypatch):
    def unsafe(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/parts/"):
            return httpx.Response(200, json={"count": 1001, "next": "https://example.com/steal", "results": []})
        return httpx.Response(200, json={"set_num": "31120-1", "name": "Medieval Castle", "year": 2021, "num_parts": 1001})

    _stub_upstream(monkeypatch, unsafe)
    assert client.get("/api/sets/31120/parts").status_code == 502


def _color_row(color_id, name, rgb, *, ext_ids=("1",), is_trans=False):
    return {
        "id": color_id,
        "name": name,
        "rgb": rgb,
        "is_trans": is_trans,
        "external_ids": {"LEGO": {"ext_ids": list(ext_ids), "ext_descrs": [[name]]}},
    }


def test_lego_colors_filters_invalid_rows_and_derives_transparent(client, monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v3/lego/colors/"
        assert request.headers["Authorization"] == "key test-key"
        return httpx.Response(200, json={"count": 7, "next": None, "results": [
            _color_row(0, "Black", "05131D"),
            _color_row(42, "Trans Clear", "FCFCFC", is_trans=True),
            _color_row(-1, "[Unknown]", "000000"),
            _color_row(7, "No LEGO ids", "AABBCC", ext_ids=()),
            _color_row(8, "Bad hex", "XYZ123"),
            _color_row(9, "Short hex", "ABC"),
            {"id": 10, "name": "No external ids", "rgb": "112233", "is_trans": False},
        ]})

    _stub_upstream(monkeypatch, handler)
    response = client.get("/api/lego/colors")
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "public, max-age=86400"
    assert response.json() == {"colors": [
        {"id": 0, "name": "Black", "hex": "#05131d", "transparent": False},
        {"id": 42, "name": "Trans Clear", "hex": "#fcfcfc", "transparent": True},
    ]}


def test_lego_colors_follows_pagination_and_caches_success(client, monkeypatch):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, dict(request.url.params)))
        if request.url.params.get("page") == "2":
            return httpx.Response(200, json={"next": None, "results": [_color_row(2, "Red", "C91A09")]})
        return httpx.Response(200, json={
            "next": "https://rebrickable.com/api/v3/lego/colors/?page=2",
            "results": [_color_row(1, "Blue", "0055BF")],
        })

    _stub_upstream(monkeypatch, handler)
    first = client.get("/api/lego/colors")
    assert first.status_code == 200
    assert [c["id"] for c in first.json()["colors"]] == [1, 2]
    assert len(calls) == 2
    assert calls[0][1] == {"page_size": "1000"}

    assert client.get("/api/lego/colors").json() == first.json()
    assert len(calls) == 2


def test_lego_colors_rejects_unsafe_next_url(client, monkeypatch):
    def unsafe(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"next": "https://example.com/steal", "results": [_color_row(1, "Blue", "0055BF")]})

    _stub_upstream(monkeypatch, unsafe)
    assert client.get("/api/lego/colors").status_code == 502


def test_lego_colors_missing_key_and_upstream_unavailable(client, monkeypatch):
    upstream_calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        upstream_calls.append(request)
        return httpx.Response(500, json={"detail": "boom"})

    _stub_upstream(monkeypatch, handler)
    monkeypatch.setattr(rebrickable_sets, "_api_key", lambda: "")
    response = client.get("/api/lego/colors")
    assert response.status_code == 503
    assert upstream_calls == []

    monkeypatch.setattr(rebrickable_sets, "_api_key", lambda: "test-key")
    response = client.get("/api/lego/colors")
    assert response.status_code == 503
    assert "test-key" not in response.text
    assert "Cache-Control" not in response.headers
    assert rebrickable_sets._colors_cache is None
