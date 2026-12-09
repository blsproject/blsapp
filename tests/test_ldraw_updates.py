from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

import ldraw_updates


def _archive(path: Path, entries: dict[str, str]) -> Path:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, value in entries.items():
            archive.writestr(name, value)
    return path


def test_candidates_skip_redirect_alias_helpers_subparts_and_existing_ids(tmp_path: Path) -> None:
    path = _archive(
        tmp_path / "complete.zip",
        {
            "ldraw/LDConfig.ldr": "0 LDraw configuration\n",
            "ldraw/parts/3001.dat": "0 Brick 2 x 4\n0 !CATEGORY Brick\n",
            "ldraw/parts/3002.dat": "0 Moved brick\n0 ~Moved to 3001\n",
            "ldraw/parts/3003.dat": "0 Alias\n0 !LDRAW_ORG Part Alias\n",
            "ldraw/parts/_helper.dat": "0 Helper\n0 !CATEGORY Brick\n",
            "ldraw/parts/s/3001s01.dat": "0 Sticker\n",
            "ldraw/parts/3004.dat": "0 Known Brick\n0 !CATEGORY Brick\n",
        },
    )

    assert ldraw_updates.find_candidates(path, {"3004"}) == [{"partId": "3001", "name": "Brick 2 x 4"}]


def test_archive_rejects_zip_without_ldraw_parts(tmp_path: Path) -> None:
    path = _archive(tmp_path / "wrong.zip", {"README.txt": "not a library"})

    with pytest.raises(ValueError, match="expected LDraw library layout"):
        ldraw_updates.validate_archive(path)


def test_archive_rejects_unsafe_member_paths(tmp_path: Path) -> None:
    path = _archive(
        tmp_path / "unsafe.zip",
        {
            "ldraw/parts/3001.dat": "0 Brick\n",
            "ldraw/parts/../escape.dat": "0 Escape\n",
        },
    )

    with pytest.raises(ValueError, match="unsafe member path"):
        ldraw_updates.validate_archive(path)




def test_selected_archive_exposes_only_pulled_new_ids(tmp_path: Path) -> None:
    import main

    base_path = _archive(
        tmp_path / "shipped.zip",
        {"ldraw/parts/100.dat": "0 Existing\n0 !CATEGORY Brick\n"},
    )
    updated_path = _archive(
        tmp_path / "updated.zip",
        {
            "ldraw/parts/100.dat": "0 Existing\n0 !CATEGORY Brick\n",
            "ldraw/parts/200.dat": "0 Selected\n0 !CATEGORY Brick\n",
            "ldraw/parts/300.dat": "0 Unselected\n0 !CATEGORY Brick\n",
        },
    )
    source = main.LDrawSource(base_path)
    original_bytes = base_path.read_bytes()
    source.switch_archive(updated_path)
    source.enable_selected_updates({"200"})

    assert source.resolve_drawing("100") == "100"
    assert source.resolve_drawing("200") == "200"
    assert source.resolve_drawing("300") is None
    assert {part.id for part in source.parts()} == {"100", "200"}
    assert base_path.read_bytes() == original_bytes
    source.close()


def test_selection_requires_unique_scan_candidates() -> None:
    assert ldraw_updates.validate_selection({"100", "200"}, ["200"]) == {"200"}
    with pytest.raises(ValueError, match="unique IDs"):
        ldraw_updates.validate_selection({"100"}, ["100", "100"])
    with pytest.raises(ValueError, match="unique IDs"):
        ldraw_updates.validate_selection({"100"}, ["200"])

def test_archive_rejects_expanded_size_beyond_bound(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = _archive(tmp_path / "expanded.zip", {"ldraw/parts/3001.dat": "0 Brick\n"})
    monkeypatch.setattr(ldraw_updates, "MAX_EXPANDED_BYTES", 1)

    with pytest.raises(ValueError, match="expands beyond"):
        ldraw_updates.validate_archive(path)



def test_download_streams_and_honors_http_validators(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    payload = b"zip-content"
    response = _FakeResponse(
        200,
        {"content-type": "application/zip", "content-length": str(len(payload)), "etag": '"abc"'},
        [payload[:3], payload[3:]],
    )
    fake_client = _FakeClient(response)
    monkeypatch.setattr(ldraw_updates.httpx, "Client", lambda **_kwargs: fake_client)
    destination = tmp_path / "download.zip"

    result = ldraw_updates.download_archive(destination, etag='"previous"')

    assert destination.read_bytes() == payload
    assert result["etag"] == '"abc"'
    assert result["sha256"] == __import__("hashlib").sha256(payload).hexdigest()
    assert fake_client.request_headers["If-None-Match"] == '"previous"'


def test_download_rejects_wrong_content_type_and_304_is_unchanged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    bad_response = _FakeResponse(200, {"content-type": "text/html"}, [b"html"])
    monkeypatch.setattr(ldraw_updates.httpx, "Client", lambda **_kwargs: _FakeClient(bad_response))
    with pytest.raises(ValueError, match="not a ZIP"):
        ldraw_updates.download_archive(tmp_path / "bad.zip")

    unchanged = _FakeResponse(304, {}, [])
    monkeypatch.setattr(ldraw_updates.httpx, "Client", lambda **_kwargs: _FakeClient(unchanged))
    assert ldraw_updates.download_archive(tmp_path / "unchanged.zip", etag='"abc"') == {"unchanged": True}


class _FakeResponse:
    def __init__(self, status_code: int, headers: dict[str, str], chunks: list[bytes]) -> None:
        self.status_code = status_code
        self.headers = headers
        self.chunks = chunks

    def __enter__(self) -> _FakeResponse:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def iter_bytes(self, _chunk_size: int):
        yield from self.chunks


class _FakeClient:
    def __init__(self, response: _FakeResponse) -> None:
        self.response = response
        self.request_headers: dict[str, str] = {}

    def __enter__(self) -> _FakeClient:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def stream(self, _method: str, _url: str, headers: dict[str, str]) -> _FakeResponse:
        self.request_headers = headers
        return self.response
