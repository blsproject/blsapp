"""Focused acceptance checks for part submission validation boundaries."""

from __future__ import annotations

import io

import pytest
from fastapi import HTTPException
from PIL import Image

import part_submissions as submissions


def _image(fmt: str = "PNG", size: tuple[int, int] = (12, 8)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, "orange").save(buffer, format=fmt)
    return buffer.getvalue()


def test_separate_submission_caps_default_and_bounds():
    assert submissions.validate_caps(submissions.DEFAULT_CAPS) == submissions.DEFAULT_CAPS
    assert submissions.DEFAULT_CAPS["pendingPerMember"] == 5
    assert submissions.DEFAULT_CAPS["dailyPerMember"] == 10
    assert submissions.DEFAULT_CAPS["imageBytes"] == 5 * 1024 * 1024
    with pytest.raises(HTTPException):
        submissions.validate_caps({**submissions.DEFAULT_CAPS, "imageBytes": 5 * 1024 * 1024 + 1})


@pytest.mark.parametrize("fmt", ["PNG", "JPEG", "WEBP"])
def test_submission_image_accepts_only_real_supported_raster_data(fmt):
    detected, width, height = submissions._validate_image(_image(fmt), "image/anything")
    assert detected == fmt
    assert (width, height) == (12, 8)


def test_submission_image_rejects_svg_and_excess_pixel_dimensions():
    with pytest.raises(HTTPException) as unsupported:
        submissions._validate_image(b'<svg xmlns="http://www.w3.org/2000/svg"/>', "image/svg+xml")
    assert unsupported.value.status_code in {415, 422}
    with pytest.raises(HTTPException) as too_large:
        submissions._validate_image(_image(size=(5000, 5000)), "image/png")
    assert too_large.value.status_code == 413


def test_part_numbers_are_cleaned_deduplicated_and_bounded():
    assert submissions._numbers(" 3001 ", ["3001", " 3001a "]) == ["3001", "3001a"]
    with pytest.raises(HTTPException):
        submissions._numbers(" ")
    with pytest.raises(HTTPException):
        submissions._numbers("primary", [f"alt-{index}" for index in range(20)])


def test_collision_detection_covers_imported_and_admin_overlay_ids():
    assert submissions._catalog_collisions(
        ["3001", "new-1", "novel"],
        {"3001": {"id": "3001"}},
        {"new-1": {"id": "new-1"}},
    ) == ["3001", "new-1"]

