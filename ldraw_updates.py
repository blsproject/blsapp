"""Safe LDraw update archive validation and candidate detection helpers."""
from __future__ import annotations

import hashlib
import re
import time
import zipfile
from pathlib import Path

import httpx

PARTS_PREFIX = "ldraw/parts/"
MAX_ARCHIVE_BYTES = 260 * 1024 * 1024
MAX_ENTRIES = 250_000
MAX_EXPANDED_BYTES = 2_000_000_000
MAX_PART_HEADER_BYTES = 8192
MAX_CANDIDATES = 50_000
EXCLUDED_CATEGORIES = {"Moved", "Obsolete"}
OFFICIAL_ARCHIVE_URL = "https://library.ldraw.org/library/updates/complete.zip"
ALLOWED_CONTENT_TYPES = {"application/zip", "application/octet-stream", "application/x-zip-compressed"}


def validate_selection(candidate_ids: set[str], requested_ids: list[str]) -> set[str]:
    """Reject duplicate or unknown IDs rather than pulling more than selected."""
    selected = set(requested_ids)
    if not requested_ids or len(selected) != len(requested_ids) or not selected.issubset(candidate_ids):
        raise ValueError("Selection must contain unique IDs from the scan candidates")
    return selected


def download_archive(destination: Path, etag: str | None = None, last_modified: str | None = None) -> dict[str, str | bool]:
    """Stream the official archive with strict origin, timeout, type and byte bounds."""
    headers = {}
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified
    with httpx.Client(timeout=httpx.Timeout(30.0, connect=10.0), follow_redirects=False) as client, client.stream(
        "GET", OFFICIAL_ARCHIVE_URL, headers=headers
    ) as response:
        if response.status_code == 304:
            return {"unchanged": True}
        if response.status_code != 200:
            raise ValueError(f"LDraw download returned HTTP {response.status_code}")
        content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
        if content_type not in ALLOWED_CONTENT_TYPES:
            raise ValueError("LDraw response was not a ZIP archive")
        raw_length = response.headers.get("content-length")
        expected_length = int(raw_length) if raw_length else None
        if expected_length is not None and (expected_length < 0 or expected_length > MAX_ARCHIVE_BYTES):
            raise ValueError("LDraw archive exceeds the permitted download size")
        size = 0
        digest = hashlib.sha256()
        deadline = time.monotonic() + 300
        with destination.open("wb") as output:
            for chunk in response.iter_bytes(1024 * 1024):
                if time.monotonic() > deadline:
                    raise TimeoutError("LDraw archive download exceeded five minutes")
                size += len(chunk)
                if size > MAX_ARCHIVE_BYTES:
                    raise ValueError("LDraw archive exceeds the permitted download size")
                digest.update(chunk)
                output.write(chunk)
        if size == 0 or (expected_length is not None and size != expected_length):
            raise ValueError("LDraw download length did not match Content-Length")
        return {
            "unchanged": False,
            "etag": response.headers.get("etag", ""),
            "last_modified": response.headers.get("last-modified", ""),
            "sha256": digest.hexdigest(),
        }


def validate_archive(path: Path) -> tuple[zipfile.ZipFile, frozenset[str]]:
    if not path.is_file() or path.stat().st_size <= 0 or path.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ValueError("Archive size is outside the permitted range")
    archive = zipfile.ZipFile(path)
    try:
        infos = archive.infolist()
        if len(infos) > MAX_ENTRIES:
            raise ValueError("Archive contains too many entries")
        expanded = 0
        names: set[str] = set()
        for info in infos:
            if info.flag_bits & 1:
                raise ValueError("Encrypted archive members are not supported")
            if info.filename.startswith(("/", "\\")) or ".." in Path(info.filename).parts or chr(92) in info.filename:
                raise ValueError("Archive contains an unsafe member path")
            expanded += info.file_size
            if expanded > MAX_EXPANDED_BYTES:
                raise ValueError("Archive expands beyond the permitted size")
            if info.filename in names:
                raise ValueError("Archive contains duplicate member paths")
            if info.file_size > max(info.compress_size, 1) * 500:
                raise ValueError("Archive member compression ratio is unsafe")
            names.add(info.filename)
        top_level_parts = [
            name for name in names
            if name.startswith(PARTS_PREFIX) and name.endswith(".dat") and name.count("/") == 2
        ]
        if not top_level_parts or "ldraw/LDConfig.ldr" not in names:
            raise ValueError("Archive does not have the expected LDraw library layout")
        bad = archive.testzip()
        if bad:
            raise ValueError("Archive integrity check failed")
        return archive, frozenset(names)
    except Exception:
        archive.close()
        raise


def _renderable_top_level(archive: zipfile.ZipFile, names: frozenset[str]) -> dict[str, str]:
    """Return real top-level part IDs, excluding redirects, helpers and aliases."""
    found: dict[str, str] = {}
    for member in names:
        if not (member.startswith(PARTS_PREFIX) and member.endswith(".dat") and member.count("/") == 2):
            continue
        part_id = member[len(PARTS_PREFIX) : -4]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", part_id):
            continue
        try:
            with archive.open(member) as handle:
                header = handle.read(MAX_PART_HEADER_BYTES).decode("utf-8", "replace")
        except (KeyError, OSError, zipfile.BadZipFile):
            continue
        description = ""
        lines = header.splitlines()
        if lines and lines[0].startswith("0 "):
            description = lines[0][2:].strip()
        if description.startswith(("~", "_")) or re.search(r"^0\s+~Moved to\s+", header, re.MULTILINE):
            continue
        org = re.search(r"^0\s+!LDRAW_ORG\s+(.+)$", header, re.MULTILINE)
        if org and "Alias" in org.group(1):
            continue
        category = re.search(r"^0\s+!CATEGORY\s+(.+)$", header, re.MULTILINE)
        if category and category.group(1).strip() in EXCLUDED_CATEGORIES:
            continue
        found[part_id] = member
    return found


def find_candidates(path: Path, known_drawing_ids: set[str]) -> list[dict[str, str]]:
    """Return newly renderable LDraw parts with a useful display name."""
    archive, names = validate_archive(path)
    try:
        found = _renderable_top_level(archive, names)
        result: list[dict[str, str]] = []
        for part_id, member in sorted(found.items()):
            if part_id in known_drawing_ids:
                continue
            with archive.open(member) as handle:
                first = handle.readline(MAX_PART_HEADER_BYTES).decode("utf-8", "replace")
            name = first[2:].strip() if first.startswith("0 ") else part_id
            while name.startswith("="):
                name = name[1:].strip()
            result.append({"partId": part_id, "name": " ".join(name.split()) or part_id})
        if len(result) > MAX_CANDIDATES:
            raise ValueError("Candidate set exceeds the permitted bound")
        return result
    finally:
        archive.close()
