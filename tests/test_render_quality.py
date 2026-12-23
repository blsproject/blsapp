"""Regression tests for LDraw drawing quality.

Run with: ``uv run pytest tests/test_render_quality.py``
Each test builds a tiny real LDraw archive in a temp directory and runs the
real ``LDrawSource`` and ``Renderer``; nothing is mocked.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

import main

PART = "ldraw/parts/test.dat"


def _source(tmp_path: Path, files: dict[str, str]) -> main.LDrawSource:
    zip_path = tmp_path / "ldraw.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        for member, text in files.items():
            archive.writestr(member, text)
    return main.LDrawSource(zip_path)


def _part(body: str) -> dict[str, str]:
    return {PART: f"0 Test part\n{body}"}


QUAD = "4 16 0 0 0 20 0 0 20 0 20 0 0 20\n"
TRIANGLE = "3 16 0 0 0 20 0 0 0 0 20\n"
EDGE_ON_QUAD = "2 24 0 0 0 20 0 0\n"


def test_standard_primitive_resolves_to_hi_res(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {
            **_part("1 16 0 0 0 1 0 0 0 1 0 0 0 1 1-4cyli.dat\n"),
            "ldraw/p/1-4cyli.dat": "0 low\n",
            "ldraw/p/48/1-4cyli.dat": "0 high\n",
        },
    )
    renderer = main.Renderer(source)
    assert renderer._resolve("1-4cyli.dat", PART) == "ldraw/p/48/1-4cyli.dat"


def test_explicit_48_reference_is_not_downgraded(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {
            **_part(""),
            "ldraw/p/8/1-4cyli.dat": "0 low\n",
            "ldraw/p/48/1-4cyli.dat": "0 high\n",
        },
    )
    renderer = main.Renderer(source)
    assert renderer._resolve("48\\1-4cyli.dat", PART) == "ldraw/p/48/1-4cyli.dat"


def test_low_res_pass_uses_p8_for_explicit_48_reference(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {
            **_part(""),
            "ldraw/p/8/1-4cyli.dat": "0 low\n",
            "ldraw/p/48/1-4cyli.dat": "0 high\n",
        },
    )
    renderer = main.Renderer(source)
    renderer.hi_res = False
    assert renderer._resolve("48\\1-4cyli.dat", PART) == "ldraw/p/8/1-4cyli.dat"


def test_primitive_without_hi_res_variant_keeps_standard(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {
            **_part(""),
            "ldraw/p/custom.dat": "0 standard\n",
        },
    )
    renderer = main.Renderer(source)
    assert renderer._resolve("custom.dat", PART) == "ldraw/p/custom.dat"


def test_subfile_reference_inside_subfile_resolves_from_parts(tmp_path: Path) -> None:
    # e.g. 1746.dat -> s\1746s01.dat -> s\1746s02.dat (the roof tiles). The nested
    # ref means parts/s/, not parts/s/s/, and used to be silently dropped.
    source = _source(
        tmp_path,
        {
            **_part("1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\tests01.dat\n"),
            "ldraw/parts/s/tests01.dat": "0 outer\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\tests02.dat\n",
            "ldraw/parts/s/tests02.dat": f"0 inner\n{QUAD}",
        },
    )
    renderer = main.Renderer(source)
    assert renderer._resolve("s\\tests02.dat", "ldraw/parts/s/tests01.dat") == "ldraw/parts/s/tests02.dat"
    assert any(s["fill"] is not None for s in renderer.render(PART))


def test_face_strokes_match_face_fill(tmp_path: Path) -> None:
    source = _source(tmp_path, _part(QUAD + TRIANGLE))
    shapes = main.Renderer(source).render(PART)
    faces = [s for s in shapes if s["fill"] is not None]
    assert len(faces) == 2
    for face in faces:
        assert face["stroke"] == face["fill"]


# -- colour inheritance ---------------------------------------------------------------
# LDraw colour 16 means "the colour this file was referenced with". Printed eyes, for
# example, are ``1 0 ... 4-4disc.dat`` where the disc's own triangles are colour 16.


def _surfaces(shapes: list[dict]) -> list[dict]:
    return [s for s in shapes if s["fill"] is not None]


def test_primitive_referenced_in_black_draws_black(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {**_part("1 0 0 0 0 1 0 0 0 1 0 0 0 1 dot.dat\n"), "ldraw/p/dot.dat": f"0 dot\n{QUAD}"},
    )
    [shape] = _surfaces(main.Renderer(source).render(PART))
    assert shape["face"] is False
    assert shape["fill"] < 0.1


def test_main_colour_reference_keeps_body_face(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {**_part("1 16 0 0 0 1 0 0 0 1 0 0 0 1 dot.dat\n"), "ldraw/p/dot.dat": f"0 dot\n{QUAD}"},
    )
    [shape] = _surfaces(main.Renderer(source).render(PART))
    assert shape["face"] is True


def test_colour_is_inherited_through_nested_subfiles(tmp_path: Path) -> None:
    source = _source(
        tmp_path,
        {
            **_part("1 0 0 0 0 1 0 0 0 1 0 0 0 1 s\\tests01.dat\n"),
            "ldraw/parts/s/tests01.dat": "0 pattern\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 dot.dat\n",
            "ldraw/p/dot.dat": f"0 dot\n{QUAD}",
        },
    )
    [shape] = _surfaces(main.Renderer(source).render(PART))
    assert shape["face"] is False
    assert shape["fill"] < 0.1


def test_explicit_colour_inside_inherited_subfile_wins(tmp_path: Path) -> None:
    white_quad = QUAD.replace("4 16 ", "4 15 ", 1)
    source = _source(
        tmp_path,
        {**_part("1 0 0 0 0 1 0 0 0 1 0 0 0 1 dot.dat\n"), "ldraw/p/dot.dat": f"0 dot\n{white_quad}"},
    )
    [shape] = _surfaces(main.Renderer(source).render(PART))
    assert shape["face"] is False
    assert shape["fill"] > 0.5


def test_whole_part_in_assembly_keeps_body_tint(tmp_path: Path) -> None:
    # e.g. a wheel rim + black tyre assembly: the label tint should still cover it.
    source = _source(
        tmp_path,
        {**_part("1 0 0 0 0 1 0 0 0 1 0 0 0 1 tyre.dat\n"), "ldraw/parts/tyre.dat": f"0 tyre\n{QUAD}"},
    )
    [shape] = _surfaces(main.Renderer(source).render(PART))
    assert shape["face"] is True


def test_ldraw_edge_is_kept_when_it_coincides_with_face(tmp_path: Path) -> None:
    source = _source(tmp_path, _part(QUAD + EDGE_ON_QUAD))
    shapes = main.Renderer(source).render(PART)
    lines = [s for s in shapes if s["fill"] is None and not s["closed"]]
    assert len(lines) == 1
    assert lines[0]["stroke"] == 0
    assert lines[0]["pts"][0] != lines[0]["pts"][1]


def test_dense_part_budget_keeps_faces_and_lines(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "MAX_SHAPES", 10)
    faces = [
        {"pts": [[0, 0], [i + 1, 0], [i + 1, i + 1]], "closed": True, "fill": 0.5, "stroke": 0.5, "w": 0.45, "face": True}
        for i in range(30)
    ]
    lines = [
        {"pts": [[0, 0], [i + 1, 0]], "closed": False, "fill": None, "stroke": 0, "w": 1.0, "face": False}
        for i in range(30)
    ]
    kept = main._simplify(faces + lines)
    assert len(kept) == 10
    assert sum(1 for s in kept if s["fill"] is not None) == 5
    assert sum(1 for s in kept if s["fill"] is None) == 5


def test_homemaker_bookcase_gets_front_biased_low_clutter_profile(tmp_path: Path) -> None:
    details = "".join(
        f"2 24 {x} 0 0 {x + length} 0 0\n"
        for x, length in ((1, 0.05), (2, 0.1), (4, 0.5), (8, 1.0))
    )
    body = QUAD + details
    source = _source(
        tmp_path,
        {
            "ldraw/parts/1.dat": f"0 Homemaker\n{body}",
            "ldraw/parts/3001.dat": f"0 Standard brick\n{body}",
        },
    )

    homemaker_renderer = main.Renderer(source)
    homemaker = homemaker_renderer.render("ldraw/parts/1.dat")
    standard_renderer = main.Renderer(source)
    standard = standard_renderer.render("ldraw/parts/3001.dat")

    assert homemaker_renderer.view_yaw == pytest.approx(-0.3141592654)
    assert homemaker_renderer.min_feature == pytest.approx(0.004)
    assert standard_renderer.view_yaw == 0
    assert standard_renderer.min_feature == main.MIN_FEATURE
    sample = (20.0, 0.0, 0.0)
    assert main._project(homemaker_renderer._view(sample, main.IDENTITY)) != main._project(
        standard_renderer._view(sample, main.IDENTITY)
    )
    reused_renderer = main.Renderer(source)
    reused_renderer.render("ldraw/parts/1.dat")
    assert reused_renderer.render("ldraw/parts/3001.dat") == standard
    assert sum(s["fill"] is None for s in homemaker) < sum(
        s["fill"] is None for s in standard
    )
    assert _surfaces(homemaker)
    assert _surfaces(standard)


def test_hi_res_overflow_falls_back_to_bounded_pass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "MAX_ITEMS", 3)
    source = _source(
        tmp_path,
        {
            **_part("1 16 0 0 0 1 0 0 0 1 0 0 0 1 1-4cyli.dat\n" * 4),
            "ldraw/p/1-4cyli.dat": "0 low\n" + QUAD,
            "ldraw/p/48/1-4cyli.dat": "0 high\n" + QUAD + TRIANGLE + TRIANGLE,
        },
    )
    renderer = main.Renderer(source)
    renderer.render(PART)
    assert renderer.hi_res is False
    assert renderer.truncated is True
    assert len(renderer.ops) <= main.MAX_ITEMS


@pytest.mark.parametrize(
    ("controls", "visible"),
    [
        ("0 -1 0 1 -1 1", True),   # same side in screen space: silhouette
        ("0 -1 0 0 1 0", False),   # opposite sides: interior tessellation
    ],
)
def test_conditional_lines_only_draw_contours(tmp_path: Path, controls: str, visible: bool) -> None:
    source = _source(tmp_path, _part(f"5 24 0 0 0 1 0 1 {controls}\n"))
    shapes = main.Renderer(source).render(PART)
    assert bool(shapes) is visible


def test_hi_res_timeout_reserves_budget_for_retry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    renderer = main.Renderer(_source(tmp_path, _part(QUAD)))
    original_walk = renderer._walk
    deadlines = []

    def walk(*args):
        deadlines.append(renderer._deadline)
        if renderer.hi_res:
            raise main._BudgetExceeded
        return original_walk(*args)

    monkeypatch.setattr(renderer, "_walk", walk)
    shapes = renderer.render(PART)
    assert shapes
    assert not renderer.truncated
    assert renderer.hi_res is False
    assert deadlines[1] - deadlines[0] == pytest.approx(main.TIME_BUDGET / 2)
