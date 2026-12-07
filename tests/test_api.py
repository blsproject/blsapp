"""Acceptance tests for the Rebrickable catalog + LDraw drawing API.

Run with: ``uv run pytest``
The tests exercise the real downloads in data/ (Rebrickable CSVs and
complete.zip); nothing is mocked and nothing is downloaded on the fly.
"""

from __future__ import annotations

import json
import math
import time
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

import admin
import main


@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    if not main.rebrickable.available:
        pytest.skip("data/rebrickable-parts.csv.gz is not present")
    if not main.source.available:
        pytest.skip("data/complete.zip is not present")
    # Full-catalog tests act as a signed-in member; guest tiers are covered in test_catalog_tiers.py.
    # These tests check the base catalog, so pin the admin overlay to "no edits"
    # instead of reading live admin data (an uploaded image clears drawingId).
    empty = admin._Snapshot(parts={}, categories={}, artwork={})
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(main, "optional_member", lambda request: {"id": "test", "email": "", "name": ""})
        mp.setattr(admin, "_snapshot", lambda force=False: empty)
        yield TestClient(main.app)


@pytest.fixture(scope="module")
def catalog(client: TestClient) -> dict:
    response = client.get("/api/catalog")
    assert response.status_code == 200
    return response.json()


def _shapes(client: TestClient, part_id: str) -> list[dict]:
    response = client.get(f"/api/drawings/{part_id}")
    assert response.status_code == 200, response.text
    return response.json()["shapes"]


def _bbox(shapes: list[dict]) -> tuple[float, float, float, float]:
    xs = [p[0] for s in shapes for p in s["pts"]]
    ys = [p[1] for s in shapes for p in s["pts"]]
    return min(xs), min(ys), max(xs), max(ys)


# ---------------------------------------------------------------------------
# Catalog
# ---------------------------------------------------------------------------


def test_catalog_shape_and_size(catalog: dict) -> None:
    assert set(catalog) >= {
        "parts",
        "source",
        "count",
        "catalogCount",
        "drawingCount",
        "catalogUrl",
    }
    assert catalog["source"] == main.CATALOG_SOURCE
    assert catalog["count"] == len(catalog["parts"])
    assert catalog["count"] > 10_000, catalog["count"]
    first = catalog["parts"][0]
    assert set(first) == {"id", "name", "cat", "drawingId", "source"}
    assert all(isinstance(first[k], str) and first[k] for k in ("id", "name", "cat", "source"))
    assert first["drawingId"] is None or isinstance(first["drawingId"], str)
    assert first["source"] in {"rebrickable", "ldraw"}


def test_catalog_includes_every_rebrickable_row(catalog: dict) -> None:
    rebrickable = main.rebrickable.parts()
    assert rebrickable, "Rebrickable CSVs must be present in data/"
    assert catalog["catalogCount"] == len(rebrickable)
    ids = {part["id"] for part in catalog["parts"]}
    missing = [row[0] for row in rebrickable if row[0] not in ids]
    assert missing == [], missing[:10]
    # Every Rebrickable row keeps the CSV name and its category name.
    by_id = {part["id"]: part for part in catalog["parts"]}
    for part_num, name, category in rebrickable[:2000]:
        assert by_id[part_num]["name"] == name
        assert by_id[part_num]["cat"] == category
        assert by_id[part_num]["source"] == "rebrickable"


def test_catalog_has_no_duplicate_ids(catalog: dict) -> None:
    ids = [part["id"] for part in catalog["parts"]]
    assert len(ids) == len(set(ids))
    assert catalog["supplementaryCount"] == sum(
        1 for part in catalog["parts"] if part["source"] == "ldraw"
    )


def test_catalog_counts_are_finite_and_consistent(catalog: dict) -> None:
    # Same definition as the endpoint: LDraw geometry or admin-uploaded artwork.
    drawing_count = sum(1 for part in catalog["parts"] if part.get("artwork") or part["drawingId"])
    assert catalog["drawingCount"] == drawing_count
    assert 0 < drawing_count < catalog["count"]
    assert catalog["catalogCount"] + catalog["supplementaryCount"] == catalog["count"]
    assert catalog["catalogUrl"] == main.CATALOG_URL
    assert catalog["downloadedAt"] and catalog["downloadedAt"].endswith("Z")


def test_catalog_categories_are_rebrickable_categories(catalog: dict) -> None:
    cats = {part["cat"] for part in catalog["parts"]}
    assert len(cats) > 20, len(cats)
    assert "Bricks" in cats
    assert "Plates" in cats
    assert "Stickers" in cats
    assert "" not in cats
    assert not any(c.startswith("<") for c in cats)


def test_catalog_excludes_subparts_and_stubs(catalog: dict) -> None:
    ids = {part["id"] for part in catalog["parts"]}
    # s/ subparts, '~' helpers and '_' aliases must not appear.
    assert not any("/" in i for i in ids)
    assert not any(i.startswith(("~", "_")) for i in ids)
    assert "3001s01" not in ids
    assert "3001" in ids
    # 10.dat is a "~Moved to" stub: it must not become a catalog entry.
    assert "10" not in ids


def test_catalog_keeps_ldraw_only_parts_as_supplementary(catalog: dict) -> None:
    by_id = {part["id"]: part for part in catalog["parts"]}
    # LDraw decorated parts absent from Rebrickable stay browsable and keep
    # their own exact drawing id.
    assert "3001p01" in by_id
    assert by_id["3001p01"]["source"] == "ldraw"
    assert by_id["3001p01"]["drawingId"] == "3001p01"
    assert "3068bp01" in by_id
    assert by_id["3068bp01"]["drawingId"] == "3068bp01"
    assert "374p03" in by_id
    assert by_id["374p03"]["drawingId"] == "374p03"


def test_catalog_decorated_parts_are_never_mapped_to_plain_bodies(catalog: dict) -> None:
    by_id = {part["id"]: part for part in catalog["parts"]}
    # Print variants without an LDraw file must report no drawing at all,
    # never the plain body they are printed on.
    for decorated, base in (
        ("3626cpr3662", "3626c"),
        ("3068bpr0001", "3068b"),
    ):
        part = by_id[decorated]
        assert part["drawingId"] is None, part
        assert base in by_id
        assert by_id[base]["drawingId"] == base
    # 3001p01 keeps its own file, so it is not substituted by 3001.
    assert by_id["3001p01"]["drawingId"] != "3001"
    # A known unmatched part has no fake drawing id.
    assert by_id["003381"]["drawingId"] is None


def test_catalog_maps_moved_redirects_to_existing_files(catalog: dict) -> None:
    by_id = {part["id"]: part for part in catalog["parts"]}
    top = main.source.top_level()
    assert by_id["109"]["drawingId"] == "2910"
    assert "2910" in top
    assert by_id["14"]["drawingId"] == "3350"
    assert by_id["190775"]["drawingId"] == "190775a"


def test_every_drawing_id_is_servable(catalog: dict) -> None:
    top = main.source.top_level()
    mapped = [part["drawingId"] for part in catalog["parts"] if part["drawingId"]]
    assert mapped
    assert all(drawing_id in top for drawing_id in mapped)


def test_catalog_names_have_no_markup_prefixes(catalog: dict) -> None:
    for part in catalog["parts"][:5000]:
        assert not part["name"].startswith(("=", "~", "_")), part


def test_catalog_is_fast_after_first_call(client: TestClient) -> None:
    client.get("/api/catalog")  # warm
    started = time.monotonic()
    assert client.get("/api/catalog").status_code == 200
    assert time.monotonic() - started < 2.0


# ---------------------------------------------------------------------------
# Geometry: brick 3001
# ---------------------------------------------------------------------------


def test_brick_3001_geometry(client: TestClient) -> None:
    shapes = _shapes(client, "3001")
    assert len(shapes) > 100
    x0, y0, x1, y1 = _bbox(shapes)
    # A 2 x 4 brick is 4 studs long, 2 wide, 1.2 tall. Isometric width of the
    # footprint is (4 + 2) * cos30 / 2 = 2.598 per side, so ~5.2 total.
    assert 4.5 < (x1 - x0) < 6.0, (x0, x1)
    assert 3.5 < (y1 - y0) < 5.0, (y0, y1)
    faces = [s for s in shapes if s["face"]]
    edges = [s for s in shapes if not s["face"]]
    assert len(faces) > 50 and len(edges) > 50
    for shape in shapes:
        assert len(shape["pts"]) >= 2
        assert all(len(p) == 2 for p in shape["pts"])
        assert shape["closed"] is True or len(shape["pts"]) == 2
        assert 0.0 <= shape["w"] <= 2.0
        if shape["fill"] is not None:
            assert 0.0 <= shape["fill"] <= 1.0
        if shape["stroke"] is not None:
            assert 0.0 <= shape["stroke"] <= 1.0


def test_brick_3001_has_studs(client: TestClient) -> None:
    shapes = _shapes(client, "3001")
    # Studs are cylinders: expect many small convex faces above the body.
    small_faces = [
        s
        for s in shapes
        if s["face"] and len(s["pts"]) == 4 and abs(s["pts"][0][0] - s["pts"][1][0]) < 0.3
    ]
    assert len(small_faces) >= 24, len(small_faces)


def test_brick_top_face_is_brightest(client: TestClient) -> None:
    shapes = _shapes(client, "3001")
    fills = sorted(s["fill"] for s in shapes if s["face"])
    assert fills[-1] == pytest.approx(1.0, abs=0.02)
    assert fills[0] < 0.6


def test_drawing_is_painter_sorted_back_to_front(client: TestClient) -> None:
    shapes = _shapes(client, "3001")
    # Bottom-left faces must be drawn before the front-right silhouette.
    left = [i for i, s in enumerate(shapes) if s["face"] and max(p[0] for p in s["pts"]) < -1.5]
    right = [i for i, s in enumerate(shapes) if s["face"] and min(p[0] for p in s["pts"]) > 1.5]
    assert left and right
    assert sum(left) / len(left) < sum(right) / len(right)


# ---------------------------------------------------------------------------
# Geometry: decorated and unusual parts
# ---------------------------------------------------------------------------


def test_decorated_part_differs_from_plain(client: TestClient) -> None:
    plain = _shapes(client, "3001")
    decorated = _shapes(client, "3001p01")
    assert len(decorated) > len(plain)
    plain_pts = {tuple(p) for s in plain for p in s["pts"]}
    extra = {tuple(p) for s in decorated for p in s["pts"]} - plain_pts
    assert extra, "printed pattern should add geometry"


def test_decorated_part_has_dark_ink(client: TestClient) -> None:
    shapes = _shapes(client, "3068bp01")
    inks = [s["fill"] for s in shapes if s["fill"] is not None and s["fill"] < 0.3]
    assert len(inks) > 10, len(inks)


def test_plate_3024_is_one_stud_square(client: TestClient) -> None:
    shapes = _shapes(client, "3024")
    x0, y0, x1, y1 = _bbox(shapes)
    assert 1.2 < (x1 - x0) < 2.0, (x0, x1)
    assert 1.0 < (y1 - y0) < 2.0, (y0, y1)


def test_technic_beam_has_holes_and_edges(client: TestClient) -> None:
    shapes = _shapes(client, "32523")
    assert len(shapes) > 100
    x0, _, x1, _ = _bbox(shapes)
    assert (x1 - x0) > 1.0


def test_slope_3039_renders_sloped_faces(client: TestClient) -> None:
    shapes = _shapes(client, "3039")
    fills = {round(s["fill"], 2) for s in shapes if s["face"]}
    # A slope exposes many distinct normals, hence many gray levels.
    assert len(fills) >= 4, fills


def test_complex_baseplate_stays_bounded(client: TestClient) -> None:
    started = time.monotonic()
    shapes = _shapes(client, "374p03")
    elapsed = time.monotonic() - started
    assert elapsed < 10.0, elapsed
    assert 0 < len(shapes) <= main.MAX_SHAPES + 500
    x0, y0, x1, y1 = _bbox(shapes)
    assert (x1 - x0) > 10 and (y1 - y0) > 5


def test_drawing_is_deterministic(client: TestClient) -> None:
    first = _shapes(client, "3039")
    second = _shapes(client, "3039")
    assert first == second


def test_drawings_are_cached(client: TestClient) -> None:
    _shapes(client, "3001")
    started = time.monotonic()
    _shapes(client, "3001")
    assert time.monotonic() - started < 0.2


# ---------------------------------------------------------------------------
# Validation and error handling
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_id",
    ["999999999", "not_a_part", "3001x9", "..", "ldraw/parts/3001"],
)
def test_unknown_part_returns_404(client: TestClient, bad_id: str) -> None:
    response = client.get(f"/api/drawings/{bad_id}")
    assert response.status_code == 404
    assert "detail" in response.json()


def test_path_traversal_is_rejected(client: TestClient) -> None:
    for probe in (
        "/api/drawings/..%2F..%2Fmain.py",
        "/api/drawings/%2e%2e%2f%2e%2e%2fmain",
        "/api/drawings/3001%00",
    ):
        assert client.get(probe).status_code == 404


def test_license_endpoint_reports_attribution(client: TestClient) -> None:
    payload = client.get("/api/license").json()
    assert "CC BY 4.0" in payload["license"]
    assert "CC BY 2.0" in payload["license"]
    assert "LDraw" in payload["attribution"]
    assert "Rebrickable" in payload["attribution"]
    roles = {source["role"]: source for source in payload["sources"]}
    assert set(roles) == {"catalog", "geometry"}
    assert roles["catalog"]["url"] == main.CATALOG_URL
    assert "Rebrickable" in roles["catalog"]["attribution"]
    assert roles["geometry"]["url"].endswith("complete.zip")
    assert "LDraw" in roles["geometry"]["attribution"]


def test_health_endpoint(client: TestClient, catalog: dict) -> None:
    payload = client.get("/api/health").json()
    assert payload["ok"] is True
    assert payload["parts"] == catalog["count"]
    assert payload["drawings"] == catalog["drawingCount"]


def test_spa_fallback_does_not_swallow_api(client: TestClient) -> None:
    # A missing api route must 404 rather than return index.html.
    response = client.get("/api/does-not-exist")
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")


# ---------------------------------------------------------------------------
# Unit level checks
# ---------------------------------------------------------------------------


def test_parse_dat_reads_all_primitive_types() -> None:
    text = "\n".join(
        [
            "0 Test",
            "0 BFC CERTIFY CCW",
            "2 24 0 0 0 20 0 0",
            "3 16 0 0 0 20 0 0 0 0 20",
            "4 16 0 0 0 20 0 0 20 20 0 0 20 0",
            "5 24 0 0 0 20 0 0 0 0 20 20 0 20",
            "1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat",
        ]
    )
    parsed = main.parse_dat(text, "ldraw/parts/test.dat")
    assert parsed.bfc is True
    assert [e.kind for e in parsed.elems] == [2, 3, 4, 5, 1]
    assert parsed.elems[-1].name == "stud.dat"
    assert parsed.elems[1].color == 16


def test_matrix_composition_matches_manual_math() -> None:
    translate = (1, 0, 0, 0, 1, 0, 0, 0, 1, 10, 20, 30)
    scale = (2, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 0)
    combined = main._compose(translate, scale)
    assert combined == (2, 0, 0, 0, 2, 0, 0, 0, 2, 10, 20, 30)


def test_projection_matches_frontend_camera() -> None:
    # src/lib/geometry.ts: proj(p) = [(x - y) * cos30, (x + y) / 2 - z]
    point = main._project((1.0, 2.0, 3.0))
    assert point[0] == pytest.approx((1.0 - 2.0) * math.cos(math.pi / 6), abs=1e-4)
    assert point[1] == pytest.approx((1.0 + 2.0) / 2 - 3.0, abs=1e-4)


def test_bounded_cache_evicts() -> None:
    cache = main.DrawingCache(budget=1000, max_entries=3)
    for i in range(5):
        cache.put(f"k{i}", b"x" * 100)
    assert len(cache._data) == 3
    assert cache.get("k0") is None
    assert cache.get("k4") == b"x" * 100


def test_oversized_drawing_is_not_cached() -> None:
    cache = main.DrawingCache(budget=1000, max_entries=8)
    cache.put("big", b"x" * 500)
    assert cache.get("big") is None


def test_invalid_id_pattern_rejects_traversal() -> None:
    assert main._VALID_ID.match("3001")
    assert main._VALID_ID.match("003238a")
    assert not main._VALID_ID.match("../main.py")
    assert not main._VALID_ID.match("a/b")


def test_renderer_respects_recursion_limit() -> None:
    renderer = main.Renderer(main.source)
    renderer._deadline = time.monotonic() + 30
    renderer._ticks = 0
    renderer._walk("ldraw/parts/3001.dat", main.IDENTITY, main.MAX_DEPTH + 5, 1.0, False, ())
    assert renderer.ops == []


def test_catalog_payload_is_valid_json(catalog: dict) -> None:
    raw = main.catalog.payload()
    document = json.loads(raw)
    assert document["count"] == catalog["count"]
    assert len(document["parts"]) == catalog["count"]
