"""Acceptance tests for the Rebrickable catalog source and drawing mapping.

Run with: ``uv run pytest``
Everything runs against the real files already in data/: the Rebrickable gzip
CSVs and the LDraw archive. Nothing is mocked and nothing is downloaded.
"""

from __future__ import annotations

import csv
import gzip
import json
from pathlib import Path

import pytest

import main


@pytest.fixture(scope="module")
def rebrickable() -> main.RebrickableCatalog:
    catalog = main.RebrickableCatalog()
    if not catalog.available:
        pytest.skip("data/rebrickable-parts.csv.gz is not present")
    return catalog


@pytest.fixture(scope="module")
def ldraw() -> main.LDrawSource:
    source = main.LDrawSource()
    if not source.available:
        pytest.skip("data/complete.zip is not present")
    return source


@pytest.fixture(scope="module")
def built(tmp_path_factory: pytest.TempPathFactory, rebrickable, ldraw) -> main.Catalog:
    """A catalog instance with its own cache file, built from the real inputs."""
    path = tmp_path_factory.mktemp("catalog") / "catalog.json"
    return main.Catalog(rebrickable, ldraw, cache_path=path)


def _raw_parts() -> list[dict[str, str]]:
    with gzip.open(main.REBRICKABLE_PARTS, "rt", encoding="utf-8", newline="") as handle:
        return list(csv.DictReader(handle))


# ---------------------------------------------------------------------------
# Rebrickable CSV source
# ---------------------------------------------------------------------------


def test_rebrickable_source_reads_every_row(rebrickable: main.RebrickableCatalog) -> None:
    raw = _raw_parts()
    parts = rebrickable.parts()
    assert len(parts) == len(raw)
    assert len({part_num for part_num, _, _ in parts}) == len(parts)
    assert [part_num for part_num, _, _ in parts] == sorted(row["part_num"] for row in raw)
    # Names are kept verbatim (no whitespace collapsing of non-breaking spaces).
    by_id = {part_num: name for part_num, name, _ in parts}
    for row in raw:
        assert by_id[row["part_num"]] == row["name"]


def test_rebrickable_categories_come_from_the_categories_file(
    rebrickable: main.RebrickableCatalog,
) -> None:
    with gzip.open(main.REBRICKABLE_CATEGORIES, "rt", encoding="utf-8", newline="") as handle:
        categories = {row["id"]: row["name"] for row in csv.DictReader(handle)}
    raw = _raw_parts()
    by_id = {part_num: cat for part_num, _, cat in rebrickable.parts()}
    for row in raw:
        assert by_id[row["part_num"]] == categories[row["part_cat_id"]]
    assert set(by_id.values()) == set(categories.values())


def test_rebrickable_downloaded_at_is_utc(rebrickable: main.RebrickableCatalog) -> None:
    stamp = rebrickable.downloaded_at()
    assert stamp is not None
    assert stamp.endswith("Z")
    assert "T" in stamp


# ---------------------------------------------------------------------------
# Explicit drawing resolution (no suffix stripping)
# ---------------------------------------------------------------------------


def test_exact_top_level_part_maps_to_itself(ldraw: main.LDrawSource) -> None:
    assert ldraw.resolve_drawing("3001") == "3001"
    assert ldraw.resolve_drawing("3024") == "3024"
    assert ldraw.resolve_drawing("3039") == "3039"


def test_moved_stub_resolves_to_its_existing_target(ldraw: main.LDrawSource) -> None:
    assert ldraw.resolve_drawing("109") == "2910"
    assert ldraw.resolve_drawing("190775") == "190775a"
    assert ldraw.resolve_drawing("200") == "u9068"
    assert "2910" in ldraw.top_level()
    assert "u9068" in ldraw.top_level()


def test_alias_file_keeps_its_own_id(ldraw: main.LDrawSource) -> None:
    # 11153.dat is an "Alias of 61678" file with its own top level entry, so
    # the drawing id stays 11153: the archive already serves it.
    assert ldraw.resolve_drawing("11153") == "11153"
    assert ldraw.resolve_drawing("10201") == "10201"


def test_decorated_variants_are_never_stripped_to_a_base_part(
    ldraw: main.LDrawSource,
) -> None:
    # Printed parts with no LDraw file of their own get nothing, not 973/3068b.
    assert ldraw.resolve_drawing("973pr0") == "973pr0"  # has a real file
    assert ldraw.resolve_drawing("3626cpr3662") is None
    assert ldraw.resolve_drawing("3068bpr0001") is None
    assert ldraw.resolve_drawing("003381") is None
    # The plain bodies are unaffected.
    assert ldraw.resolve_drawing("3626c") == "3626c"
    assert ldraw.resolve_drawing("3068b") == "3068b"


def test_unknown_and_stub_only_numbers_have_no_drawing(ldraw: main.LDrawSource) -> None:
    assert ldraw.resolve_drawing("not_a_part") is None
    assert ldraw.resolve_drawing("999999999") is None
    assert ldraw.resolve_drawing("../main") is None


def test_resolved_ids_are_all_top_level_entries(
    ldraw: main.LDrawSource, rebrickable: main.RebrickableCatalog
) -> None:
    top = ldraw.top_level()
    resolved = [
        ldraw.resolve_drawing(part_num) for part_num, _, _ in rebrickable.parts()
    ]
    mapped = [drawing for drawing in resolved if drawing is not None]
    assert mapped
    assert all(drawing in top for drawing in mapped)


# ---------------------------------------------------------------------------
# Catalog assembly
# ---------------------------------------------------------------------------


def test_catalog_contains_every_rebrickable_part_exactly_once(
    built: main.Catalog, rebrickable: main.RebrickableCatalog
) -> None:
    document = json.loads(built.payload())
    ids = [part["id"] for part in document["parts"]]
    assert len(ids) == len(set(ids))
    rebrickable_ids = [part_num for part_num, _, _ in rebrickable.parts()]
    assert set(rebrickable_ids) <= set(ids)
    assert document["catalogCount"] == len(rebrickable_ids)
    assert document["count"] == len(ids)


def test_catalog_supplementary_entries_are_unique_ldraw_ids(
    built: main.Catalog, rebrickable: main.RebrickableCatalog
) -> None:
    document = json.loads(built.payload())
    rebrickable_ids = {part_num for part_num, _, _ in rebrickable.parts()}
    supplementary = [part for part in document["parts"] if part["source"] == "ldraw"]
    assert supplementary
    assert document["supplementaryCount"] == len(supplementary)
    for part in supplementary:
        assert part["id"] not in rebrickable_ids
        assert part["drawingId"] == part["id"]


def test_catalog_does_not_block_without_ldraw(
    tmp_path: Path, rebrickable: main.RebrickableCatalog
) -> None:
    missing = main.LDrawSource(zip_path=tmp_path / "absent.zip")
    assert missing.available is False
    catalog = main.Catalog(rebrickable, missing, cache_path=tmp_path / "catalog.json")
    document = json.loads(catalog.payload())
    assert document["count"] == document["catalogCount"] == len(rebrickable.parts())
    assert document["drawingCount"] == 0
    assert document["supplementaryCount"] == 0
    assert document["geometry"]["available"] is False
    assert all(part["drawingId"] is None for part in document["parts"])


def test_catalog_disk_cache_round_trips(built: main.Catalog, rebrickable, ldraw) -> None:
    first = json.loads(built.payload())
    reloaded = main.Catalog(rebrickable, ldraw, cache_path=built.cache_path)
    second = json.loads(reloaded.payload())
    assert first == second
    assert reloaded.entries()[0].id == built.entries()[0].id


def test_catalog_rebuilds_when_the_cache_stamp_is_stale(
    built: main.Catalog, rebrickable, ldraw
) -> None:
    raw = json.loads(built.cache_path.read_text())
    raw["stamp"] = "v0:stale"
    raw["parts"] = []
    built.cache_path.write_text(json.dumps(raw))
    fresh = main.Catalog(rebrickable, ldraw, cache_path=built.cache_path)
    document = json.loads(fresh.payload())
    assert document["count"] == len(rebrickable.parts()) + document["supplementaryCount"]
