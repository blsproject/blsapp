"""Rebrickable parts catalog + LDraw vector geometry API for the LEGO label generator.

The catalog is the complete Rebrickable LEGO Catalog Database, read from the
public daily bulk CSV downloads (``data/rebrickable-parts.csv.gz`` and
``data/rebrickable-categories.csv.gz``).  Geometry comes from the official
LDraw.org parts library in ``data/complete.zip``, read in place (no
extraction).  Two endpoints:

* ``GET /api/catalog``      -> every Rebrickable part with name, category and
                               the LDraw drawing id when one exists
* ``GET /api/drawings/{id}`` -> isometric vector geometry for one LDraw part

The catalog has two tiers. Signed-in members get the full catalog; guests
(free tier) get the starter set only, and the drawing endpoint mirrors that
by serving starter parts to anyone and asking guests to sign in for the rest.

A part only carries a ``drawingId`` when the LDraw archive holds an exact top
level part file for that part number, or an explicit ``~Moved to`` redirect /
single reference ``Alias`` file that points at one.  Rebrickable print and mold
variants are never mapped onto their base part: a decorated part without its
own LDraw file reports ``drawingId: null`` instead of borrowing a plain body.
LDraw parts that Rebrickable does not list are kept as supplementary entries
(``source: "ldraw"``) so no drawing becomes unreachable.

Geometry is produced by recursively evaluating LDraw type 1 subfile
references (``p/``, ``parts/``, ``parts/s/`` and the low resolution ``p/8``
substitutes) and projecting the resulting triangles, quads, edges and
conditional edges with the same isometric camera the frontend uses in
``src/lib/geometry.ts``.

Coordinates: LDraw is Y-down; the response is Y-up (``z`` up) and scaled so
one stud pitch (20 LDU) equals one unit, matching the hand written drawings.
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import math
import os
import re
import threading
import time
import zipfile
from collections import Counter, OrderedDict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import brotli
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from accounts import accounts_configured, optional_member, router as accounts_router
import admin as admin_console
import member_artwork
import part_submissions
import rebrickable_sets
import set_import

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("LEGO_DATA_DIR", BASE_DIR / "data"))
ZIP_PATH = Path(os.environ.get("LDRAW_ZIP", DATA_DIR / "complete.zip"))
CATALOG_CACHE = DATA_DIR / "catalog.json"
CATALOG_SCHEMA = 4
DIST_DIR = BASE_DIR / "dist"

# Rebrickable public daily bulk downloads (no API key required).
REBRICKABLE_DOWNLOADS_URL = "https://rebrickable.com/downloads/"
REBRICKABLE_CSV_DIR = Path(os.environ.get("REBRICKABLE_DIR", DATA_DIR))
REBRICKABLE_PARTS = REBRICKABLE_CSV_DIR / "rebrickable-parts.csv.gz"
REBRICKABLE_CATEGORIES = REBRICKABLE_CSV_DIR / "rebrickable-categories.csv.gz"
REBRICKABLE_RELATIONSHIPS = REBRICKABLE_CSV_DIR / "rebrickable-relationships.csv.gz"

LDRAW_ROOT = "ldraw/"
PARTS_PREFIX = "ldraw/parts/"
PRIM_PREFIX = "ldraw/p/"
HI_RES_PREFIX = "ldraw/p/48/"
LOW_RES_PREFIX = "ldraw/p/8/"

# One stud pitch is 20 LDU; the frontend works in stud units.
SCALE = 1.0 / 20.0

# Hard safety rails so a pathological part can never hang a request.
MAX_DEPTH = 16
MAX_INSTANCES = 200_000
MAX_ITEMS = 40_000
TIME_BUDGET = 3.0  # seconds of geometry evaluation per drawing

CATALOG_SOURCE = "Rebrickable catalog + LDraw vector geometry"
GEOMETRY_SOURCE = "LDraw.org Official Parts Library (complete.zip)"
CATALOG_URL = REBRICKABLE_DOWNLOADS_URL

CATALOG_LICENSE_NAME = "Rebrickable public download terms"
CATALOG_LICENSE_URL = "https://rebrickable.com/downloads/"
CATALOG_ATTRIBUTION = (
    "Part names, numbers and categories from the Rebrickable LEGO Catalog "
    "Database public daily CSV downloads (https://rebrickable.com/downloads/). "
    "Rebrickable's download terms permit using these files for any purpose; "
    "please credit Rebrickable as the catalog source. Data is provided as-is "
    "and is not affiliated with or endorsed by the LEGO Group."
)

LICENSE_NAME = "CC BY 2.0 and CC BY 4.0 (as marked per part)"
LICENSE_URL = "https://www.ldraw.org/; https://creativecommons.org/licenses/by/4.0/"
ATTRIBUTION = (
    "Part geometry from the LDraw.org Official Parts Library. Individual "
    "files carry CC BY 2.0 or CC BY 4.0 license notices (usually both); "
    "retain the source notices and attribute LDraw.org. See "
    "https://www.ldraw.org/ and https://creativecommons.org/licenses/by/4.0/."
)


# ---------------------------------------------------------------------------
# Rebrickable catalog (public daily bulk CSV downloads)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class PartEntry:
    """One browsable LDraw-only part (no Rebrickable counterpart)."""

    id: str
    name: str
    cat: str


@dataclass(frozen=True, slots=True)
class CatalogPart:
    """One ``/api/catalog`` entry."""

    id: str
    name: str
    cat: str
    drawing_id: str | None
    source: str  # "rebrickable" | "ldraw"


class RebrickableCatalog:
    """Read-only view over the Rebrickable parts + categories CSV downloads."""

    def __init__(
        self,
        parts_path: Path = REBRICKABLE_PARTS,
        categories_path: Path = REBRICKABLE_CATEGORIES,
    ) -> None:
        self.parts_path = parts_path
        self.categories_path = categories_path
        self._lock = threading.Lock()
        self._parts: tuple[tuple[str, str, str], ...] = ()
        self._loaded = False

    @property
    def available(self) -> bool:
        return self.parts_path.is_file()

    def downloaded_at(self) -> str | None:
        if not self.available:
            return None
        try:
            stamp = datetime.fromtimestamp(self.parts_path.stat().st_mtime, tz=timezone.utc)
        except OSError:
            return None
        return stamp.replace(microsecond=0).isoformat().replace("+00:00", "Z")

    def _read_csv(self, path: Path) -> list[dict[str, str]]:
        try:
            with gzip.open(path, "rt", encoding="utf-8", newline="") as handle:
                return list(csv.DictReader(handle))
        except (OSError, EOFError, csv.Error):
            return []

    def _categories(self) -> dict[str, str]:
        return {
            row["id"].strip(): _clean_text(row.get("name", ""))
            for row in self._read_csv(self.categories_path)
            if row.get("id")
        }

    def parts(self) -> tuple[tuple[str, str, str], ...]:
        """Every part in the download as ``(part_num, name, category_name)``."""
        if not self._loaded:
            with self._lock:
                if not self._loaded:
                    self._parts = self._load()
                    self._loaded = True
        return self._parts

    def _load(self) -> tuple[tuple[str, str, str], ...]:
        if not self.available:
            return ()
        categories = self._categories()
        rows: list[tuple[str, str, str]] = []
        seen: set[str] = set()
        for row in self._read_csv(self.parts_path):
            part_num = (row.get("part_num") or "").strip()
            if not part_num or part_num in seen:
                continue
            seen.add(part_num)
            name = _clean_text(row.get("name", "")) or part_num
            cat_id = (row.get("part_cat_id") or "").strip()
            category = categories.get(cat_id) or "Other"
            rows.append((part_num, name, category))
        rows.sort(key=lambda item: item[0])
        return tuple(rows)


def _clean_text(value: str) -> str:
    """Trim outer whitespace only: catalog names stay verbatim."""
    return (value or "").strip()


def _file_stamp(path: Path) -> str:
    """Cache key fragment so refreshed inputs invalidate the catalog cache."""
    try:
        stat = path.stat()
    except OSError:
        return "none"
    return f"{stat.st_size}:{int(stat.st_mtime)}"


# Categories that only describe redirect stubs or superseded part numbers.
_EXCLUDED_CATEGORIES = {"Moved", "Obsolete"}

# ``0 ~Moved to 2910`` / ``0 ~Moved to 190775a.dat`` redirect headers.
_MOVED_RE = re.compile(r"^\s*0\s+~Moved\s+to\s+(\S+)", re.IGNORECASE)


def _moved_target(head: str) -> str | None:
    """Part number a ``~Moved to`` stub points at, if the header is one."""
    for line in head[:4096].splitlines()[:6]:
        match = _MOVED_RE.match(line)
        if match is not None:
            target = match.group(1).strip().replace("\\", "/")
            return target[:-4] if target.lower().endswith(".dat") else target
    return None


def _clean_description(desc: str) -> str:
    text = desc.strip()
    # '=' marks a shortcut file; the '=' is not part of the user facing name.
    while text[:1] in ("=",):
        text = text[1:].lstrip()
    return re.sub(r"\s+", " ", text)


def _fallback_category(name: str) -> str:
    """Category from the first description word when !CATEGORY is absent."""
    word = name.split(" ", 1)[0] if name else ""
    word = word.strip(" ,;:()[]")
    if not word or not word[0].isalpha():
        return "Other"
    return word[0].upper() + word[1:]


class LDrawSource:
    """Read-only view over the official LDraw archive."""

    def __init__(self, zip_path: Path = ZIP_PATH) -> None:
        self.zip_path = zip_path
        self._zip: zipfile.ZipFile | None = None
        # Reentrant: parts() may be reached through resolve_drawing().
        self._lock = threading.RLock()
        self._names: frozenset[str] = frozenset()
        self._top_level: dict[str, str] = {}
        self._redirects: dict[str, str] = {}
        self._redirect_checked: set[str] = set()
        self._parts: tuple[PartEntry, ...] = ()
        self._files: OrderedDict[str, "ParsedFile"] = OrderedDict()
        self._colours: ColourTable | None = None
        self._version = ""
        self._base_ids: frozenset[str] | None = None
        self._selected_update_ids: frozenset[str] = frozenset()
        self._shipped_ids: frozenset[str] | None = None
        self._updated_archive = False

    # -- archive ---------------------------------------------------------
    @property
    def available(self) -> bool:
        return self.zip_path.is_file()

    def _archive(self) -> zipfile.ZipFile:
        if self._zip is None:
            self._zip = zipfile.ZipFile(self.zip_path)
            self._names = frozenset(self._zip.namelist())
            self._top_level = {
                member[len(PARTS_PREFIX) : -4]: member
                for member in self._names
                if member.startswith(PARTS_PREFIX)
                and member.endswith(".dat")
                and member.count("/") == 2
            }
        return self._zip

    def switch_archive(self, zip_path: Path) -> None:
        """Switch to a validated full archive snapshot and discard derived indexes."""
        with self._lock:
            if self._shipped_ids is None:
                self._shipped_ids = frozenset(self.top_level().keys())
            if self._zip is not None:
                self._zip.close()
            self._updated_archive = zip_path != ZIP_PATH
            self.zip_path = zip_path
            self._zip = None
            self._names = frozenset()
            self._top_level = {}
            self._redirects.clear()
            self._redirect_checked.clear()
            self._parts = ()
            self._files.clear()
            self._colours = None
            self._version = ""
            self._base_ids = None

    def close(self) -> None:
        with self._lock:
            if self._zip is not None:
                self._zip.close()
                self._zip = None

    def _read(self, member: str) -> str | None:
        try:
            return self._archive().read(member).decode("utf-8", "replace")
        except KeyError:
            return None

    def _read_head(self, member: str, limit: int = 4096) -> str | None:
        """First ``limit`` bytes of a member: enough for an LDraw header."""
        try:
            with self._archive().open(member) as handle:
                return handle.read(limit).decode("utf-8", "replace")
        except KeyError:
            return None

    # -- drawing index ---------------------------------------------------
    def top_level(self) -> dict[str, str]:
        """Every ``ldraw/parts/<id>.dat`` file, including moved/alias stubs.

        These are the only ids the drawing endpoint accepts: an id that is not
        a real top level archive entry is a 404, never a guessed file name.
        """
        if not self.available:
            return {}
        self._archive()
        return self._top_level

    def zip_member(self, part_id: str) -> str | None:
        return self.top_level().get(part_id)

    def _redirect_for(self, part_num: str) -> str | None:
        """Redirect target of one part file, reading its header only once."""
        if part_num in self._redirects:
            return self._redirects[part_num]
        if part_num in self._redirect_checked:
            return None
        member = self.top_level().get(part_num)
        if member is None:
            return None
        head = self._read_head(member)
        target = _moved_target(head) if head else None
        self._redirect_checked.add(part_num)
        if target is not None:
            self._redirects[part_num] = target
        return target

    # -- LDraw part list --------------------------------------------------
    def parts(self) -> tuple[PartEntry, ...]:
        """Top-level selected new parts plus the active archive's full parts list."""
        if not self._parts:
            with self._lock:
                if not self._parts:
                    all_parts = self._scan_catalog()
                    self._base_ids = frozenset(part.id for part in all_parts)
                    if self._shipped_ids is not None:
                        visible = self._shipped_ids | self._selected_update_ids
                        all_parts = tuple(part for part in all_parts if part.id in visible)
                    self._parts = all_parts
        return self._parts

    def enable_selected_updates(self, ids: set[str]) -> None:
        """Expose only explicitly pulled LDraw-only ids as supplementary catalog rows."""
        with self._lock:
            self._selected_update_ids = frozenset(ids)
            self._parts = ()
            self._base_ids = None
            self._redirects.clear()
            self._redirect_checked.clear()
            self._files.clear()
            self._colours = None
            self._version = ""

    # -- explicit drawing resolution --------------------------------------
    def resolve_drawing(self, part_num: str) -> str | None:
        """LDraw drawing id for ``part_num``, or ``None`` when not exact.

        Resolution is deliberately strict.  The id is used as-is when the
        archive holds that exact top level part file (real part, shortcut,
        ``Physical_Colour`` variant or single reference ``Alias``).  A
        ``~Moved to X`` redirect or an ``Alias`` file that points at ``X`` maps
        to ``X`` only when ``X`` exists as a top level archive entry, so the
        drawing endpoint can always serve it.

        Rebrickable print/mold variants (``973pr0``, ``3001p01``, ``3068bp01``)
        are never stripped to their base number: a decorated part without its
        own LDraw file gets ``None`` instead of a plain body drawing.
        """
        top = self.top_level()
        if not top:
            return None
        if self._updated_archive and part_num not in (self._shipped_ids or frozenset()) and part_num not in self._selected_update_ids:
            return None
        if part_num not in top:
            return None
        target = self._redirect_for(part_num)
        if target is not None and target in top:
            # Redirect stub: prefer the archive entry it points at so the
            # returned drawingId is a canonical part file.
            return target
        return part_num

    def library_version(self) -> str:
        if not self._version and self.available:
            head = self._read("ldraw/LDConfig.ldr") or ""
            m = re.search(r"^0\s+!LDRAW_ORG\s+Configuration\s+UPDATE\s+(\S+)", head, re.M)
            if m:
                self._version = f"library update {m.group(1)}"
        return self._version

    def _scan_catalog(self, exclude: Iterable[str] = ()) -> tuple[PartEntry, ...]:
        """Top level ``ldraw/parts/*.dat`` entries, minus redirect stubs."""
        archive = self._archive()
        skip = set(exclude)
        found: list[PartEntry] = []
        redirects: dict[str, str] = {}
        checked: set[str] = set()
        for member in archive.namelist():
            if not member.startswith(PARTS_PREFIX) or not member.endswith(".dat"):
                continue
            if member.count("/") != 2:  # skips ldraw/parts/s/...
                continue
            base = member[len(PARTS_PREFIX) : -4]
            if not base or base[0] in "~_" or base in skip:
                continue
            header = self._read_head(member)
            if header is None:
                continue
            lines = header.splitlines()
            desc = lines[0][2:].strip() if lines and lines[0].startswith("0 ") else ""
            moved = _moved_target(header)
            checked.add(base)
            if moved is not None:
                redirects[base] = moved
                continue  # redirect stub, no geometry of its own
            if desc[:1] in ("~", "_"):
                continue  # internal helper / duplicate-alias description
            org = re.search(r"^0\s+!LDRAW_ORG\s+(.+)$", header, re.M)
            if org and "Alias" in org.group(1):
                continue  # pure duplicate part number
            name = _clean_description(desc) or base
            cat = re.search(r"^0\s+!CATEGORY\s+(.+)$", header, re.M)
            category = cat.group(1).strip() if cat else _fallback_category(name)
            if category in _EXCLUDED_CATEGORIES:
                continue
            found.append(PartEntry(base, name, category))
        self._redirects = redirects
        self._redirect_checked |= checked
        found.sort(key=lambda p: p.id)
        return tuple(found)

    # -- parsed files ----------------------------------------------------
    def parsed(self, member: str) -> "ParsedFile | None":
        cached = self._files.get(member)
        if cached is not None:
            self._files.move_to_end(member)
            return cached
        text = self._read(member)
        if text is None:
            return None
        parsed = parse_dat(text, member)
        self._files[member] = parsed
        if len(self._files) > 4000:
            self._files.popitem(last=False)
        return parsed

    def exists(self, member: str) -> bool:
        self._archive()
        return member in self._names

    def colours(self) -> ColourTable:
        if self._colours is None:
            self._colours = ColourTable(self._read("ldraw/LDConfig.ldr") or "")
        return self._colours


# ---------------------------------------------------------------------------
# .dat parsing
# ---------------------------------------------------------------------------


@dataclass(slots=True)
class Elem:
    kind: int  # 1 = subfile, 2 = line, 3 = triangle, 4 = quad, 5 = cond line
    color: int
    verts: tuple[tuple[float, float, float], ...]
    name: str = ""
    matrix: tuple[float, ...] = ()
    invert: bool = False


@dataclass(slots=True)
class ParsedFile:
    member: str
    bfc: bool
    cw: bool
    elems: tuple[Elem, ...]

def _floats(tokens: Sequence[str], count: int) -> list[float] | None:
    try:
        return [float(t) for t in tokens[:count]]
    except ValueError:
        return None


# ---------------------------------------------------------------------------
# Colour table (LDConfig.ldr)
# ---------------------------------------------------------------------------

_COLOUR_RE = re.compile(
    r"^0\s+!COLOUR\s+(?P<name>.+?)\s+CODE\s+(?P<code>\d+)\s+VALUE\s+#(?P<hex>[0-9A-Fa-f]{6})",
    re.M,
)


def _srgb_to_linear(c: float) -> float:
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def _luminance(hex_rgb: str) -> float:
    r = int(hex_rgb[0:2], 16) / 255.0
    g = int(hex_rgb[2:4], 16) / 255.0
    b = int(hex_rgb[4:6], 16) / 255.0
    lin = 0.2126 * _srgb_to_linear(r) + 0.7152 * _srgb_to_linear(g) + 0.0722 * _srgb_to_linear(b)
    return lin ** (1 / 2.2)  # back to a perceptual scale


class ColourTable:
    """Grayscale stand-ins for LDraw colour codes."""

    # 16 = "main colour" (white body), 24 = edge colour, 0 = black.
    DEFAULT = {16: 1.0, 24: 0.0, 0: 0.06, 15: 1.0, 14: 0.95, 7: 0.55, 8: 0.42}

    def __init__(self, text: str = "") -> None:
        self._grays: dict[int, float] = dict(self.DEFAULT)
        for m in _COLOUR_RE.finditer(text):
            try:
                code = int(m.group("code"))
            except ValueError:
                continue
            self._grays.setdefault(code, round(_luminance(m.group("hex")), 4))

    def gray(self, code: int) -> float:
        return self._grays.get(code, 0.62)

    @property
    def size(self) -> int:
        return len(self._grays)


def parse_dat(text: str, member: str) -> ParsedFile:
    bfc = False
    cw = False
    invert_next = False
    elems: list[Elem] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            continue
        tokens = line.split()
        kind = tokens[0]
        if kind == "0":
            upper = line.upper()
            if "BFC" in upper:
                words = [t.upper() for t in tokens]
                if "CERTIFY" in words:
                    bfc = True
                    cw = "CW" in words and "CCW" not in words
                elif "INVERTNEXT" in words:
                    invert_next = True
            continue
        if kind == "1":
            if len(tokens) < 15:
                continue
            vals = _floats(tokens[2:14], 12)
            if vals is None:
                continue
            name = " ".join(tokens[14:]).replace("\\", "/")
            tx, ty, tz = vals[0], vals[1], vals[2]
            elems.append(
                Elem(
                    kind=1,
                    color=int(tokens[1]) if tokens[1].lstrip("-").isdigit() else 16,
                    verts=(),
                    name=name,
                    # Stored as (a..i, tx, ty, tz) to match _compose/_view.
                    matrix=tuple(vals[3:12]) + (tx, ty, tz),
                    invert=invert_next,
                )
            )
            invert_next = False
        elif kind in ("2", "3", "4", "5"):
            n = {"2": 2, "3": 3, "4": 4, "5": 4}[kind]
            vals = _floats(tokens[2 : 2 + n * 3], n * 3)
            if vals is None:
                continue
            color = int(tokens[1]) if tokens[1].lstrip("-").isdigit() else 16
            verts = tuple((vals[i * 3], vals[i * 3 + 1], vals[i * 3 + 2]) for i in range(n))
            elems.append(Elem(kind=int(kind), color=color, verts=verts))
    return ParsedFile(member=member, bfc=bfc, cw=cw, elems=tuple(elems))


# ---------------------------------------------------------------------------
# Geometry evaluation
# ---------------------------------------------------------------------------

IDENTITY: tuple[float, ...] = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)
COS30 = math.cos(math.pi / 6.0)
LIGHT = (0.6, 0.83, 1.0)
FACE_WEIGHT = 0.45
EDGE_WEIGHT = 1.0
COND_WEIGHT = 0.7


def _compose(parent: tuple[float, ...], child: Sequence[float]) -> tuple[float, ...]:
    """Apply ``child`` (3x3 + translation) then ``parent``."""
    a0, a1, a2, a3, a4, a5, a6, a7, a8, ax, ay, az = parent
    b0, b1, b2, b3, b4, b5, b6, b7, b8, bx, by, bz = child
    return (
        a0 * b0 + a1 * b3 + a2 * b6,
        a0 * b1 + a1 * b4 + a2 * b7,
        a0 * b2 + a1 * b5 + a2 * b8,
        a3 * b0 + a4 * b3 + a5 * b6,
        a3 * b1 + a4 * b4 + a5 * b7,
        a3 * b2 + a4 * b5 + a5 * b8,
        a6 * b0 + a7 * b3 + a8 * b6,
        a6 * b1 + a7 * b4 + a8 * b7,
        a6 * b2 + a7 * b5 + a8 * b8,
        a0 * bx + a1 * by + a2 * bz + ax,
        a3 * bx + a4 * by + a5 * bz + ay,
        a6 * bx + a7 * by + a8 * bz + az,
    )


def _det3(m: Sequence[float]) -> float:
    return (
        m[0] * (m[4] * m[8] - m[5] * m[7])
        - m[1] * (m[3] * m[8] - m[5] * m[6])
        + m[2] * (m[3] * m[7] - m[4] * m[6])
    )


def _shade(nx: float, ny: float, nz: float) -> float:
    """Same lighting model as ``shade()`` in src/lib/geometry.ts."""
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    if length < 1e-12:
        return 0.42
    g = 0.0
    for c, light in ((nx / length, LIGHT[0]), (ny / length, LIGHT[1]), (nz / length, LIGHT[2])):
        g += c * c * (light if c > 0 else 0.42)
    return min(1.0, max(0.0, g))


class _BudgetExceeded(Exception):
    pass


def _is_whole_part(member: str) -> bool:
    """A complete part (parts/x.dat, not a parts/s/ subpart or p/ primitive).

    Assemblies such as a wheel with its tyre reference whole parts in fixed
    colours. Those stay in the inherited body colour so the label tint still
    covers the assembly; only patterns, subparts and primitives inherit.
    """
    return member.startswith(PARTS_PREFIX) and not member.startswith(PARTS_PREFIX + "s/")


class Renderer:
    """Evaluate one part into painter-sorted 2D shapes."""

    def __init__(self, source: LDrawSource) -> None:
        self.source = source
        self.colours = source.colours()
        self.ops: list[tuple[float, int, tuple]] = []
        self.instances = 0
        self._deadline = 0.0
        self._ticks = 0
        self.truncated = False
        self.hi_res = True
        self._timed_out = False
        self.view_yaw = 0.0
        self.min_feature = MIN_FEATURE
        self._view_cos = 1.0
        self._view_sin = 0.0

    # -- public ----------------------------------------------------------
    def render(self, member: str) -> list[dict[str, Any]]:
        self.view_yaw = 0.0
        self.min_feature = MIN_FEATURE
        self._view_cos = 1.0
        self._view_sin = 0.0
        # The open-front Homemaker cabinet reads more clearly from a slightly
        # more frontal angle, with tiny interior seams suppressed at label size.
        if member.replace("\\", "/").lower() == "ldraw/parts/1.dat":
            self.view_yaw = math.radians(-18)
            self.min_feature = 0.004
            self._view_cos = math.cos(self.view_yaw)
            self._view_sin = math.sin(self.view_yaw)
        # Reserve half of the total budget for a complete lower-detail retry.
        deadline = time.monotonic() + TIME_BUDGET
        self._deadline = deadline - TIME_BUDGET / 2
        self.hi_res = True
        self._pass(member)
        if self.truncated:
            self._deadline = deadline
            self.hi_res = False
            self._pass(member)
        self.ops.sort(key=lambda op: (op[0], op[1]))
        shapes = [payload for _, _, payload in self.ops]
        return _simplify(shapes, min_feature=self.min_feature)

    def _pass(self, member: str) -> None:
        self.ops = []
        self.instances = 0
        self.truncated = False
        self._timed_out = False
        self._ticks = 0
        try:
            self._walk(member, IDENTITY, 0, 1.0, False, (), 16)
        except _BudgetExceeded:
            self.truncated = True
            self._timed_out = True


    # -- traversal -------------------------------------------------------
    def _walk(
        self,
        member: str,
        matrix: tuple[float, ...],
        depth: int,
        sign: float,
        invert: bool,
        stack: tuple[str, ...],
        colour: int = 16,
    ) -> None:
        """``colour`` is the inherited LDraw colour: elements in 16 (main) or
        24 (edge) take it, so a pattern subfile referenced in black draws black."""
        if depth > MAX_DEPTH or len(self.ops) >= MAX_ITEMS:
            self.truncated = True
            return
        if member in stack:
            return  # reference cycle guard
        parsed = self.source.parsed(member)
        if parsed is None:
            return
        stack = stack + (member,)
        invert = invert != parsed.cw
        for elem in parsed.elems:
            self._ticks += 1
            if self._ticks & 0x3FF == 0 and time.monotonic() > self._deadline:
                raise _BudgetExceeded
            if len(self.ops) >= MAX_ITEMS:
                self.truncated = True
                return
            kind = elem.kind
            eff = colour if elem.color in (16, 24) else elem.color
            if kind == 1:
                self.instances += 1
                if self.instances > MAX_INSTANCES:
                    self.truncated = True
                    return
                target = self._resolve(elem.name, member)
                if target is None:
                    continue
                child = elem.matrix
                det = _det3(child)
                child_sign = 1.0 if det >= 0 else -1.0
                self._walk(
                    target,
                    _compose(matrix, child),
                    depth + 1,
                    sign * child_sign,
                    invert != elem.invert,
                    stack,
                    colour if _is_whole_part(target) else eff,
                )
            elif kind in (3, 4):
                self._polygon(elem.verts, matrix, parsed.bfc, invert, sign, kind, eff)
            elif kind == 2:
                self._edge(elem.verts[0], elem.verts[1], matrix, EDGE_WEIGHT)
            else:
                self._conditional(elem.verts, matrix)

    # -- primitives ------------------------------------------------------
    def _polygon(
        self,
        verts: Sequence[tuple[float, float, float]],
        matrix: tuple[float, ...],
        bfc: bool,
        invert: bool,
        sign: float,
        kind: int,
        color: int,
    ) -> None:
        pts = [self._view(v, matrix) for v in verts]
        if len(pts) < 3:
            return
        ax, ay, az = pts[0]
        bx, by, bz = pts[1]
        cx, cy, cz = pts[2]
        ux, uy, uz = bx - ax, by - ay, bz - az
        vx, vy, vz = cx - ax, cy - ay, cz - az
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        # LDraw winding is CCW seen from outside; the view mapping mirrors
        # handedness, so negate the raw cross product to get outward normals.
        flip = -1.0
        if invert:
            flip = -flip
        if sign < 0:
            flip = -flip
        nx *= flip
        ny *= flip
        nz *= flip
        facing = nx + ny + nz
        if bfc and facing <= 1e-9:
            return  # hidden backside face
        if facing < 0:
            nx, ny, nz = -nx, -ny, -nz
        area = nx * nx + ny * ny + nz * nz
        if area < 1e-16:
            return
        lambert = _shade(nx, ny, nz)
        depth = sum(p[0] + p[1] + p[2] for p in pts) / len(pts)
        pts2 = [self._project(p) for p in pts]
        if len(pts2) == 4 and _is_degenerate(pts2):
            return
        if color in (16, 24):
            gray = lambert
            face = True
        else:
            # Printed decoration / alternate colour: keep the hue's brightness
            # so patterns stay readable, but modulate it slightly by lighting.
            base = self.colours.gray(color)
            gray = min(1.0, max(0.0, base * (0.62 + 0.38 * lambert)))
            face = False
            # Coplanar decorations must win against the body face they sit on.
            depth += 0.01
        self.ops.append(
            (
                depth,
                0,
                {
                    "pts": pts2,
                    "closed": True,
                    "fill": round(gray, 4),
                    # Same tone as the fill: the stroke only hides the seam
                    # between neighbouring triangles. Real edges are LDraw
                    # type 2 lines, so no dark outline is drawn on faces.
                    "stroke": round(gray, 4),
                    "w": FACE_WEIGHT,
                    "face": face,
                },
            )
        )

    def _edge(
        self,
        a: Sequence[float],
        b: Sequence[float],
        matrix: tuple[float, ...],
        weight: float,
    ) -> None:
        pa = self._view(a, matrix)
        pb = self._view(b, matrix)
        pts = [self._project(pa), self._project(pb)]
        if _same(pts[0], pts[1]):
            return
        depth = (pa[0] + pa[1] + pa[2] + pb[0] + pb[1] + pb[2]) / 2.0
        self.ops.append(
            (
                depth + 1e-3,
                1,
                {
                    "pts": pts,
                    "closed": False,
                    "fill": None,
                    "stroke": 0,
                    "w": weight,
                    "face": False,
                },
            )
        )

    def _conditional(
        self, verts: Sequence[tuple[float, float, float]], matrix: tuple[float, ...]
    ) -> None:
        pa = self._view(verts[0], matrix)
        pb = self._view(verts[1], matrix)
        a = self._project(pa)
        b = self._project(pb)
        if _same(a, b):
            return
        c1 = self._project(self._view(verts[2], matrix))
        c2 = self._project(self._view(verts[3], matrix))
        dx, dy = b[0] - a[0], b[1] - a[1]
        len2 = dx * dx + dy * dy
        if len2 < 1e-12:
            return
        s1 = dx * (c1[1] - a[1]) - dy * (c1[0] - a[0])
        s2 = dx * (c2[1] - a[1]) - dy * (c2[0] - a[0])
        tol = 1e-7 * len2
        if s1 * s2 < 0 and abs(s1) > tol and abs(s2) > tol:
            return  # opposite-side control points: interior curve, not a contour
        depth = (pa[0] + pa[1] + pa[2] + pb[0] + pb[1] + pb[2]) / 2.0
        self.ops.append(
            (
                depth + 1e-3,
                1,
                {
                    "pts": [a, b],
                    "closed": False,
                    "fill": None,
                    "stroke": 0,
                    "w": COND_WEIGHT,
                    "face": False,
                },
            )
        )

    # -- helpers ---------------------------------------------------------
    def _view(self, p: Sequence[float], matrix: tuple[float, ...]) -> tuple[float, float, float]:
        x, y, z = p
        m = matrix
        wx = m[0] * x + m[1] * y + m[2] * z + m[9]
        wy = m[3] * x + m[4] * y + m[5] * z + m[10]
        wz = m[6] * x + m[7] * y + m[8] * z + m[11]
        # LDraw: +X right, +Y down, +Z away from the viewer, so the printed
        # front of a part faces -Z.  Map onto the frame used by ``proj`` in
        # src/lib/geometry.ts (X right, Y toward camera, Z up) so the camera
        # ends up front-right-top exactly like the hand drawn illustrations:
        #   view = (x, -z, -y)
        # This mapping mirrors handedness, so winding normals get a -1 factor.
        # A yaw here keeps projection, face culling and painter depth on one view.
        x, y = wx * SCALE, -wz * SCALE
        x, y = x * self._view_cos - y * self._view_sin, x * self._view_sin + y * self._view_cos
        return (x, y, -wy * SCALE)

    def _project(self, p: tuple[float, float, float]) -> list[float]:
        return _project(p)

    def _resolve(self, ref: str, member: str) -> str | None:
        ref = ref.strip().replace("\\", "/")
        if not ref:
            return None
        candidates: list[str] = []
        if "/" in ref:
            base_dir = member.rsplit("/", 1)[0]
            candidates.append(f"{base_dir}/{ref}")
            # LDraw search paths are parts/ and p/, not the referencing file's
            # folder: a subfile in parts/s/ that uses ``s\\x.dat`` means
            # parts/s/x.dat, not parts/s/s/x.dat.
            candidates.append(PARTS_PREFIX + ref)
            candidates.append(LDRAW_ROOT + ref.lstrip("/"))
            if ref.split("/", 1)[0] in {"8", "48"}:
                candidates.append(PRIM_PREFIX + ref)
            if ref.startswith("p/"):
                candidates.append(LDRAW_ROOT + ref)
            if ref.startswith("parts/"):
                candidates.append(LDRAW_ROOT + ref)
        else:
            candidates.append(PARTS_PREFIX + ref)
            candidates.append(PRIM_PREFIX + ref)
        for candidate in candidates:
            resolved = self._with_lod(candidate)
            if resolved is not None:
                return resolved
        return None

    def _with_lod(self, member: str) -> str | None:
        """Pick the primitive resolution for the current pass.

        High pass (``self.hi_res``): standard ``p/X`` and low ``p/8/X`` refs are
        swapped for the ``p/48/X`` equivalent when the library ships one, so
        curves keep 48 segments.  Fallback pass: explicit ``p/48`` refs drop to
        ``p/8`` to bound the work after the high pass overflowed.
        """
        if self.hi_res:
            if member.startswith(PRIM_PREFIX):
                rest = member[len(PRIM_PREFIX) :].removeprefix("8/")
                if "/" not in rest and self.source.exists(HI_RES_PREFIX + rest):
                    return HI_RES_PREFIX + rest
        elif member.startswith(HI_RES_PREFIX):
            low = LOW_RES_PREFIX + member[len(HI_RES_PREFIX) :]
            if self.source.exists(low):
                return low
        return member if self.source.exists(member) else None

    @staticmethod
    def _project(p: tuple[float, float, float]) -> list[float]:
        return _project(p)


def _project(p: tuple[float, float, float]) -> list[float]:
    x, y, z = p
    return [round((x - y) * COS30, 4), round((x + y) * 0.5 - z, 4)]


def _same(a: Sequence[float], b: Sequence[float]) -> bool:
    return abs(a[0] - b[0]) < 1e-6 and abs(a[1] - b[1]) < 1e-6


def _is_degenerate(pts: Sequence[Sequence[float]]) -> bool:
    area = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        area += x1 * y2 - x2 * y1
    return abs(area) < 1e-9


# ---------------------------------------------------------------------------
# Post processing: painter order cleanup + size control
# ---------------------------------------------------------------------------

# Anything smaller than this fraction of the drawing's diagonal is invisible
# at label size, so dropping it costs nothing visually but keeps the payload
# small enough for huge baseplates and mosaic parts.
MIN_FEATURE = 0.0015
MAX_SHAPES = 6_000


def _extent(shape: dict[str, Any]) -> float:
    pts = shape["pts"]
    if shape["fill"] is not None and len(pts) >= 3:
        area = 0.0
        for i in range(len(pts)):
            x1, y1 = pts[i]
            x2, y2 = pts[(i + 1) % len(pts)]
            area += x1 * y2 - x2 * y1
        return math.sqrt(abs(area)) * 0.5
    return math.dist(pts[0], pts[-1])


def _simplify(
    shapes: list[dict[str, Any]], *, min_feature: float | None = None
) -> list[dict[str, Any]]:
    """Cull sub-threshold features and fit the size budget.

    The part-specific profile can raise the minimum feature size to suppress
    short seams; longer LDraw edges remain as the structural outline.
    """
    if not shapes:
        return shapes
    xs = [p[0] for s in shapes for p in s["pts"]]
    ys = [p[1] for s in shapes for p in s["pts"]]
    diag = math.hypot(max(xs) - min(xs), max(ys) - min(ys))
    if diag <= 0:
        return shapes

    min_extent = diag * (MIN_FEATURE if min_feature is None else min_feature)

    kept: list[tuple[dict[str, Any], float]] = []
    for s in shapes:
        ext = _extent(s)
        if ext < min_extent:
            continue
        kept.append((s, ext))

    if len(kept) <= MAX_SHAPES:
        return [s for s, _ in kept]

    # Dense part (baseplate, mosaic, sticker sheet): the budget is split so
    # surfaces keep their shading and linework keeps its outline. Each group
    # keeps its largest features; painter order is restored afterwards.
    def by_size(indices: list[int]) -> list[int]:
        return sorted(indices, key=lambda i: kept[i][1], reverse=True)

    faces = by_size([i for i, (s, _) in enumerate(kept) if s["fill"] is not None])
    lines = by_size([i for i, (s, _) in enumerate(kept) if s["fill"] is None])
    face_quota = MAX_SHAPES // 2
    face_take = faces[:face_quota]
    line_take = lines[: MAX_SHAPES - len(face_take)]
    spare = MAX_SHAPES - len(face_take) - len(line_take)
    face_take += faces[len(face_take) : len(face_take) + spare]
    keep = set(face_take) | set(line_take)
    return [s for i, (s, _) in enumerate(kept) if i in keep]


# ---------------------------------------------------------------------------
# Bounded cache of serialised drawings
# ---------------------------------------------------------------------------


class DrawingCache:
    def __init__(self, budget: int = 64 * 1024 * 1024, max_entries: int = 256) -> None:
        self.budget = budget
        self.max_entries = max_entries
        self._data: OrderedDict[str, bytes] = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()

    def get(self, key: str) -> bytes | None:
        with self._lock:
            value = self._data.get(key)
            if value is not None:
                self._data.move_to_end(key)
            return value

    def discard(self, key: str) -> None:
        with self._lock:
            value = self._data.pop(key, None)
            if value is not None:
                self._size -= len(value)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()
            self._size = 0

    def put(self, key: str, value: bytes) -> None:
        with self._lock:
            if key in self._data:
                self._size -= len(self._data.pop(key))
            if len(value) > self.budget // 4:
                return  # single oversized drawings are not retained
            self._data[key] = value
            self._size += len(value)
            while self._data and (self._size > self.budget or len(self._data) > self.max_entries):
                _, old = self._data.popitem(last=False)
                self._size -= len(old)


# ---------------------------------------------------------------------------
# Catalog assembly: Rebrickable primary + LDraw supplementary
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class CatalogStats:
    count: int
    catalog_count: int
    drawing_count: int
    supplementary_count: int


class Catalog:
    """Rebrickable parts with an exact LDraw ``drawingId`` where one exists."""

    def __init__(
        self,
        rebrickable: RebrickableCatalog,
        ldraw: LDrawSource,
        cache_path: Path = CATALOG_CACHE,
    ) -> None:
        self.rebrickable = rebrickable
        self.ldraw = ldraw
        self.cache_path = cache_path
        self._lock = threading.Lock()
        self._entries: tuple[CatalogPart, ...] = ()
        self._payload: bytes = b""
        self._by_id: dict[str, CatalogPart] = {}
        self._starter_ids: frozenset[str] | None = None
        self._starter_memo: tuple[bytes, bytes] | None = None
        self.selected_ids: Callable[[], frozenset[str]] = lambda: frozenset()

    # -- build -----------------------------------------------------------
    def _stamp(self) -> str:
        zip_stamp = _file_stamp(self.ldraw.zip_path) if self.ldraw.available else "none"
        selected = frozenset(self.selected_ids())
        selected_digest = hashlib.sha256("\\0".join(sorted(selected)).encode()).hexdigest()[:12]
        return (
            f"v{CATALOG_SCHEMA}:{zip_stamp}:{selected_digest}"
            f":{_file_stamp(self.rebrickable.parts_path)}"
            f":{_file_stamp(self.rebrickable.categories_path)}"
        )

    def entries(self) -> tuple[CatalogPart, ...]:
        if not self._entries:
            with self._lock:
                if not self._entries and not self._load_disk_cache():
                    self._build()
            self._by_id = {entry.id: entry for entry in self._entries}
        return self._entries

    def _build(self) -> None:
        rebrickable_parts = self.rebrickable.parts()
        rebrickable_ids = {row[0] for row in rebrickable_parts}
        # Scan the archive first: one pass fills the top level index and the
        # redirect map, so resolving 65k ids below is pure dictionary lookup.
        with self.ldraw._lock:
            ldraw_parts = self.ldraw.parts() if self.ldraw.available else ()
            entries: list[CatalogPart] = []
            for part_num, name, category in rebrickable_parts:
                drawing = self.ldraw.resolve_drawing(part_num) if self.ldraw.available else None
                entries.append(CatalogPart(part_num, name, category, drawing, "rebrickable"))
            supplementary = 0
            pulled_ids = self.selected_ids()
            for part in ldraw_parts:
                if part.id in rebrickable_ids:
                    continue
                if (
                    self.ldraw._updated_archive
                    and part.id not in (self.ldraw._shipped_ids or frozenset())
                    and part.id not in pulled_ids
                ):
                    continue
                drawing = self.ldraw.resolve_drawing(part.id)
                entries.append(CatalogPart(part.id, part.name, part.cat, drawing, "ldraw"))
                supplementary += 1
        self._entries = tuple(entries)
        stats = CatalogStats(
            count=len(entries),
            catalog_count=len(rebrickable_parts),
            drawing_count=sum(1 for entry in entries if entry.drawing_id),
            supplementary_count=supplementary,
        )
        self._payload = self._serialise(stats)
        self._write_disk_cache()

    def _serialise(self, stats: CatalogStats, entries: tuple[CatalogPart, ...] | None = None) -> bytes:
        parts = [
            {
                "id": entry.id,
                "name": entry.name,
                "cat": entry.cat,
                "drawingId": entry.drawing_id,
                "source": entry.source,
            }
            for entry in (self._entries if entries is None else entries)
        ]
        document = {
            "parts": parts,
            "source": CATALOG_SOURCE,
            "count": stats.count,
            "catalogCount": stats.catalog_count,
            "drawingCount": stats.drawing_count,
            "supplementaryCount": stats.supplementary_count,
            "tier": "starter" if entries is not None else "full",
            "catalogUrl": CATALOG_URL,
            "downloadedAt": self.rebrickable.downloaded_at(),
            "geometry": {
                "source": GEOMETRY_SOURCE,
                "version": self.ldraw.library_version() or None,
                "available": self.ldraw.available,
            },
        }
        return json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode()

    def _write_disk_cache(self) -> None:
        try:
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            document = json.loads(self._payload)
            document["stamp"] = self._stamp()
            tmp = self.cache_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(document, separators=(",", ":"), ensure_ascii=False))
            tmp.replace(self.cache_path)
        except (OSError, ValueError):
            pass

    def _read_disk_cache(self) -> bytes | None:
        try:
            raw = json.loads(self.cache_path.read_text())
        except (OSError, ValueError):
            return None
        if raw.get("stamp") != self._stamp():
            return None
        raw.pop("stamp", None)
        try:
            return json.dumps(raw, separators=(",", ":"), ensure_ascii=False).encode()
        except (TypeError, ValueError):
            return None

    def _load_disk_cache(self) -> bool:
        """Populate the in-memory index from the cache file, if still valid."""
        cached = self._read_disk_cache()
        if cached is None:
            return False
        try:
            document = json.loads(cached)
            self._entries = tuple(
                CatalogPart(
                    part["id"],
                    part["name"],
                    part["cat"],
                    part.get("drawingId"),
                    part.get("source", "rebrickable"),
                )
                for part in document["parts"]
            )
        except (KeyError, TypeError, ValueError):
            return False
        self._payload = cached
        return True

    # -- queries ---------------------------------------------------------
    def payload(self) -> bytes:
        self.entries()
        return self._payload

    def starter_ids(self) -> frozenset[str]:
        """Free-tier ids: the starter set plus its direct letter variants.

        Rebrickable replaced some classic part numbers with suffixed ids (the
        plain ``3068`` row is obsolete; the brick now ships as ``3068b``), so
        the guest tier follows the same substitution.
        """
        self.entries()
        if self._starter_ids is None:
            picked: set[str] = set()
            for part_id in STARTER_IDS:
                if part_id in self._by_id:
                    picked.add(part_id)
                    continue
                moved = STARTER_ALIASES.get(part_id)
                if moved and moved in self._by_id:
                    picked.add(moved)
                    continue
                for suffix in ("b", "a", "c", "d"):
                    if part_id + suffix in self._by_id:
                        picked.add(part_id + suffix)
                        break
            self._starter_ids = frozenset(picked)
        return self._starter_ids

    def starter_payload(self) -> bytes:
        """Free tier: just the starter parts, derived from the full catalog.

        Memoised per base payload so the per-tier response cache can key on it.
        """
        self.entries()
        memo = self._starter_memo
        if memo is not None and memo[0] is self._payload:
            return memo[1]
        payload = self._starter_payload()
        self._starter_memo = (self._payload, payload)
        return payload

    def _starter_payload(self) -> bytes:
        starter_ids = self.starter_ids()
        picked = list(dict.fromkeys(
            [i for i in STARTER_IDS if i in self._by_id]
            + sorted(starter_ids - {i for i in STARTER_IDS if i in self._by_id})
        ))
        starter = tuple(self._by_id[i] for i in picked)
        stats = CatalogStats(
            count=len(starter),
            catalog_count=len(starter),
            drawing_count=sum(1 for entry in starter if entry.drawing_id),
            supplementary_count=0,
        )
        return self._serialise(stats, starter)
    def stats(self) -> CatalogStats:
        self.entries()
        return CatalogStats(
            count=len(self._entries),
            catalog_count=len(self.rebrickable.parts()),
            drawing_count=sum(1 for entry in self._entries if entry.drawing_id),
            supplementary_count=sum(1 for entry in self._entries if entry.source == "ldraw"),
        )

    def drawing_for(self, part_id: str) -> str | None:
        """Drawing id the endpoint should render for a catalog id.

        Mirrors the catalog: an exact top level archive entry is served as-is,
        a ``~Moved to`` stub resolves to its target file.
        """
        return self.ldraw.resolve_drawing(part_id)


# ---------------------------------------------------------------------------
# Application
# ---------------------------------------------------------------------------

def _activate_ldraw_update(path: Path, selected_ids: set[str]) -> None:
    """Adopt a validated full archive snapshot and invalidate derived data."""
    with _catalog_state_lock, catalog._lock, source._lock:
        source.switch_archive(path)
        source.enable_selected_updates(selected_ids)
        catalog._entries = ()
        catalog._payload = b""
        catalog._by_id.clear()
        catalog._starter_ids = None
        catalog._starter_memo = None
        cache.clear()
        _catalog_built.clear()
    admin_console._invalidate()
def _drawing_payload(part_id: str) -> bytes:
    with _catalog_state_lock:
        return _drawing_payload_unlocked(part_id)


source = LDrawSource()
rebrickable = RebrickableCatalog()
catalog = Catalog(rebrickable, source)
cache = DrawingCache()
_catalog_state_lock = threading.RLock()

# Obsolete IDs that LDraw marks "~Moved to <id>" and Rebrickable does not list.
# Mirrors STARTER_ALIASES in src/lib/starter.ts.
STARTER_ALIASES = {"4073": "6141"}

# Free tier: built-in local part IDs that are present in the Rebrickable catalog.
# Keep this list in sync with BUILT_IN_PART_IDS in src/lib/starter.ts;
# Catalog.starter_ids() resolves obsolete IDs to their LDraw move target, then to their first current b/a/c/d variant.
STARTER_IDS = (
    "3005", "3004", "3622", "3010", "3009", "3008", "6111", "6112", "2465", "3003",
    "3002", "3001", "2456", "3007", "3006", "2356", "6212", "4202", "3245", "14716",
    "22886", "2453", "2454", "49311", "3754", "30145", "2357", "87087", "11211", "30414",
    "3024", "3023", "3623", "3710", "3666", "3460", "4477", "60479", "3022", "3021",
    "3020", "3795", "3034", "3832", "2445", "4282", "11212", "3031", "3032", "3035",
    "3030", "3029", "3958", "3036", "3033", "3028", "3456", "3027", "3026", "41539",
    "92438", "91405", "2420", "2639", "15573", "87580", "3070", "3069", "63864", "2431",
    "6636", "4162", "3068", "26603", "87079", "69729", "10202", "14719", "98138", "14769",
    "25269", "27925", "3040", "3039", "3038", "3037", "4286", "3298", "4161", "3297",
    "54200", "85984", "60477", "60481", "4460", "3044", "3043", "3665", "3660", "4287",
    "3747", "11477", "50950", "61678", "42022", "15068", "24309", "93606", "6091", "3062",
    "3941", "4073", "4032", "60474", "4589", "4740", "3063", "4490", "3659", "3455",
    "6182", "3307", "3308", "41769", "41770", "43722", "43723", "99781", "44728", "3956",
    "43857", "32523", "32316", "32524", "40490", "32525", "41239", "32278", "41677", "6632",
    "32063", "32140", "32526", "6541", "3700", "3701", "3894", "3702", "2730", "3895",
    "32018", "3703", "32064", "3709", "32001", "3738", "32062", "4519", "3705", "32073",
    "3706", "44294", "3707", "60485", "3737", "3708", "2780", "3673", "6558", "43093",
    "3749", "4274", "3713", "32123", "3647", "94925", "3648", "3649",
)


def _drawing_payload_unlocked(part_id: str) -> bytes:
    drawing_id = catalog.drawing_for(part_id)
    if drawing_id is None:
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
    with source._lock:
        hit = cache.get(drawing_id)
        if hit is not None:
            return hit
        member = source.zip_member(drawing_id)
        if member is None:
            raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
        shapes = Renderer(source).render(member)
        payload = json.dumps({"shapes": shapes}, separators=(",", ":")).encode()
        cache.put(drawing_id, payload)
        return payload


def _admin_rerender(part_id: str) -> None:
    drawing_id = catalog.drawing_for(part_id)
    if drawing_id is None:
        raise HTTPException(404, "This part has no LDraw source. Upload replacement artwork instead.")
    cache.discard(drawing_id)
    _drawing_payload(part_id)


def _admin_drawing(part_id: str) -> bytes:
    if not source.available:
        raise HTTPException(status_code=503, detail="LDraw library archive is not available")
    return _drawing_payload(part_id)


admin_console.configure_admin(
    catalog_parts=lambda: json.loads(catalog.payload())["parts"],
    rerender=_admin_rerender,
    starter_ids=lambda: frozenset(catalog.starter_ids()),
    drawing=_admin_drawing,
)
catalog.selected_ids = admin_console.pulled_ldraw_ids
admin_console.configure_ldraw_updates(
    activate=_activate_ldraw_update,
    known_ids=lambda: frozenset(part.id for part in source.parts()),
)


app = FastAPI(title="LEGO Label Generator API", version="2.0.0")
app.include_router(accounts_router)
app.include_router(admin_console.router)
app.include_router(admin_console.public_router)
app.include_router(member_artwork.router)
app.include_router(part_submissions.router)
app.include_router(rebrickable_sets.router)
app.include_router(set_import.router)


@app.on_event("startup")
def _init_admin_schema() -> None:
    if admin_console.init_admin():
        part_submissions.init_submissions()


SUBMISSION_PURGE_FIRST_DELAY_SECONDS = 120
SUBMISSION_PURGE_INTERVAL_SECONDS = 6 * 60 * 60
_submission_purge_started = False
_submission_purge_guard = threading.Lock()


def _submission_retention_loop() -> None:
    """Single background worker: delays first pass so startup never waits on storage."""
    time.sleep(SUBMISSION_PURGE_FIRST_DELAY_SECONDS)
    while True:
        try:
            removed = part_submissions.purge_expired_submissions()
            if removed:
                print(f"[submissions] purged {removed} expired rejected submission(s)")
        except Exception as error:  # noqa: BLE001 - retention is best effort; next pass retries
            print(f"[submissions] retention pass skipped: {type(error).__name__}")
        time.sleep(SUBMISSION_PURGE_INTERVAL_SECONDS)


@app.on_event("startup")
def _start_submission_retention() -> None:
    global _submission_purge_started
    if not accounts_configured():
        return
    with _submission_purge_guard:
        if not _submission_purge_started:
            threading.Thread(target=_submission_retention_loop, name="submission-retention", daemon=True).start()
            _submission_purge_started = True


# ---------------------------------------------------------------------------
# Catalog response cache
#
# The member catalog is ~12.5 MB of JSON (80k parts). Building it (overlay +
# serialise) and compressing it costs ~0.5 s, so each tier's response is built
# once and reused until the base data or the admin overlay *content* changes.
# Browsers keep a copy (private, no-cache) and revalidate with If-None-Match;
# an unchanged catalog costs a 304 with no body.
# ---------------------------------------------------------------------------

BROTLI_QUALITY = 6  # ~1.23 MB for the member catalog in ~0.13 s, vs gzip-6 ~1.54 MB
CATALOG_CACHE_CONTROL = "private, no-cache"
CATALOG_VARY = "Accept-Encoding, Cookie"


class _BuiltCatalog:
    """One tier's serialised catalog in two shapes, each with lazily compressed encodings.

    ``raw`` is the object form (``parts`` as objects): the default, used by the API tests and
    any other reader. ``rows_raw`` is the frontend form: each part is one array in
    ``CATALOG_ROW_COLUMNS`` order, which the browser decodes into far fewer objects.
    """

    def __init__(
        self, base: bytes, digest: str, raw: bytes, rows_raw: bytes, tier: str, categories: list[dict] | None = None
    ) -> None:
        self.base = base
        self.digest = digest
        self.categories = categories or []
        self.raw = raw
        self.rows_raw = rows_raw
        # Weak validator: one ETag for every Content-Encoding of the same JSON.
        # The tier prefix keeps a guest copy from ever matching a member copy, and the
        # rows variant gets its own prefix so the two shapes never share a validator.
        self.etag = _weak_etag(tier, raw)
        self.rows_etag = _weak_etag(f"{tier}-rows", rows_raw)
        self._encoded: dict[tuple[bool, str], bytes] = {}
        self._lock = threading.Lock()

    def variant(self, rows: bool) -> tuple[bytes, str]:
        return (self.rows_raw, self.rows_etag) if rows else (self.raw, self.etag)

    def encoded(self, encoding: str, rows: bool = False) -> bytes:
        raw = self.rows_raw if rows else self.raw
        if encoding == "identity":
            return raw
        key = (rows, encoding)
        with self._lock:
            body = self._encoded.get(key)
            if body is None:
                if encoding == "br":
                    body = brotli.compress(raw, quality=BROTLI_QUALITY)
                else:
                    body = gzip.compress(raw, compresslevel=6, mtime=0)
                self._encoded[key] = body
            return body


def _weak_etag(tier: str, raw: bytes) -> str:
    return f'W/"{tier}-{hashlib.sha256(raw).hexdigest()[:24]}"'


# Column order of each row in the ``format=rows`` catalog.
CATALOG_ROW_COLUMNS = ["id", "name", "cat", "drawingId", "artwork", "imageHidden", "adminOverride"]


def _rows_json(document: dict) -> bytes:
    """The rows form of a catalog document. Hidden and deleted parts are dropped here, which
    is what the frontend does with them, so both forms show the same library."""
    rows = [
        [
            part["id"],
            part.get("name"),
            part.get("cat"),
            part.get("drawingId"),
            part.get("artwork"),
            bool(part.get("imageHidden")),
            bool(part.get("adminOverride")),
        ]
        for part in document["parts"]
        if not (part.get("hidden") or part.get("deleted"))
    ]
    envelope = {key: value for key, value in document.items() if key != "parts"}
    envelope["columns"] = CATALOG_ROW_COLUMNS
    envelope["rows"] = rows
    return json.dumps(envelope, separators=(",", ":")).encode()


_catalog_built: dict[str, _BuiltCatalog] = {}
_catalog_build_locks = {"member": threading.Lock(), "guest": threading.Lock(), "member-starter": threading.Lock()}


def _category_counts(parts: list[dict]) -> list[dict]:
    """Visible category names with part counts, the same parts the library would list."""
    counts = Counter(
        part["cat"] for part in parts if part.get("cat") and not (part.get("hidden") or part.get("deleted"))
    )
    return [{"name": name, "count": counts[name]} for name in sorted(counts)]


def _build_catalog_snapshot(member: bool, starter: bool = False) -> _BuiltCatalog:
    """Build one catalog variant. ``starter`` gives a member the free-tier parts, with the full catalog's categories."""
    starter = bool(member and starter)
    tier = "member-starter" if starter else ("member" if member else "guest")
    base = catalog.payload() if (member and not starter) else catalog.starter_payload()
    snap = admin_console.overlay_snapshot()
    digest = admin_console.overlay_digest(snap)
    hit = _catalog_built.get(tier)
    if hit is not None and hit.base is base and hit.digest == digest:
        return hit
    # The full member variant is built first (its own lock), so a starter build can read its categories.
    full_categories = _build_catalog_snapshot(True).categories if starter else None
    with _catalog_build_locks[tier]:
        hit = _catalog_built.get(tier)
        if hit is not None and hit.base is base and hit.digest == digest:
            return hit
        # Apply the exact overlay the digest was taken from.
        document = admin_console.apply_catalog(json.loads(base), member=member, snap=snap)
        if not member and source._updated_archive:
            baseline_ids = source._shipped_ids or frozenset()
            for part in document["parts"]:
                if part["id"] not in baseline_ids:
                    part["drawingId"] = None
        document["count"] = len(document["parts"])
        document["drawingCount"] = sum(bool(p.get("artwork") or p.get("drawingId")) for p in document["parts"])
        document["categories"] = full_categories if starter else _category_counts(document["parts"])
        raw = json.dumps(document, separators=(",", ":")).encode()
        built = _BuiltCatalog(base, digest, raw, _rows_json(document), tier, categories=document["categories"])
        _catalog_built[tier] = built
        return built


def _built_catalog(member: bool, starter: bool = False) -> _BuiltCatalog:
    with _catalog_state_lock:
        return _build_catalog_snapshot(member, starter)


def _accepted_encodings(header: str) -> set[str]:
    """Content codings the client accepts (q > 0)."""
    accepted: set[str] = set()
    for item in header.lower().split(","):
        coding, _, params = item.strip().partition(";")
        quality = 1.0
        for param in params.split(";"):
            key, _, value = param.strip().partition("=")
            if key == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0.0
        if coding and quality > 0:
            accepted.add(coding.strip())
    return accepted


def _pick_encoding(header: str) -> str:
    accepted = _accepted_encodings(header)
    if "br" in accepted:
        return "br"
    if "gzip" in accepted:
        return "gzip"
    return "identity"


def _etag_matches(if_none_match: str, etag: str) -> bool:
    """Weak comparison (RFC 9110 13.1.2): ignore W/ prefixes."""
    if not if_none_match:
        return False
    if if_none_match.strip() == "*":
        return True
    target = etag.removeprefix("W/")
    return any(tag.strip().removeprefix("W/") == target for tag in if_none_match.split(","))


def _warm_catalog() -> None:
    """Build both tiers in the background so the first sign-in after a restart is fast."""
    if not rebrickable.available and not source.available:
        return
    for member, starter in ((True, False), (False, False), (True, True)):
        try:
            built = _built_catalog(member, starter=starter)
            built.encoded("br")
            built.encoded("br", rows=True)
        except Exception as error:  # noqa: BLE001 - warming is best effort
            print(f"[catalog] warm-up skipped: {error}")
            return


@app.on_event("startup")
def _start_catalog_warmup() -> None:
    threading.Thread(target=_warm_catalog, name="catalog-warmup", daemon=True).start()
    threading.Thread(target=set_import.warm_import_maps, name="import-warmup", daemon=True).start()


@app.get("/api/catalog")
def get_catalog(request: Request) -> Response:
    if not rebrickable.available and not source.available:
        raise HTTPException(status_code=503, detail="Part catalog data is not available")
    member = optional_member(request)
    # Members can ask for the free-tier parts only; the response still carries the full category list.
    starter_scope = request.query_params.get("scope") == "starter"
    built = _built_catalog(bool(member), starter=starter_scope)
    rows = request.query_params.get("format") == "rows"
    _, etag = built.variant(rows)
    headers = {
        "Cache-Control": CATALOG_CACHE_CONTROL,
        "Vary": CATALOG_VARY,
        "ETag": etag,
    }
    if _etag_matches(request.headers.get("if-none-match", ""), etag):
        return Response(status_code=304, headers=headers)
    encoding = _pick_encoding(request.headers.get("accept-encoding", ""))
    if encoding != "identity":
        headers["Content-Encoding"] = encoding
    return Response(content=built.encoded(encoding, rows=rows), media_type="application/json", headers=headers)


@app.get("/api/drawings/{part_id:path}")
def get_drawing(part_id: str, request: Request) -> JSONResponse:
    if not source.available:
        raise HTTPException(status_code=503, detail="LDraw library archive is not available")
    if not _VALID_ID.match(part_id):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
    member = optional_member(request)
    if member is None and source._updated_archive and part_id not in (source._shipped_ids or frozenset()):
        raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
    if member is None and part_id not in catalog.starter_ids():
        # Genuinely unknown ids stay a 404 so guests cannot probe the catalog.
        if catalog.drawing_for(part_id) is None:
            raise HTTPException(status_code=404, detail=f"Unknown part id: {part_id}")
        raise HTTPException(status_code=401, detail="Sign in to use the full catalog")
    admin_console.assert_part_visible(part_id)
    override = admin_console.part_override(part_id)
    if override and override["imageHidden"]:
        raise HTTPException(404, "Artwork is hidden")
    return JSONResponse(
        content=json.loads(_drawing_payload(part_id)),
        headers={"Cache-Control": "private, no-store", "Vary": "Cookie"},
    )


@app.get("/api/license")
def get_license() -> dict[str, Any]:
    stats = catalog.stats()
    return {
        "name": CATALOG_SOURCE,
        "source": CATALOG_URL,
        "version": source.library_version(),
        "license": LICENSE_NAME,
        "license_url": LICENSE_URL,
        "attribution": f"{CATALOG_ATTRIBUTION} {ATTRIBUTION}",
        "notes": (
            "Catalog ids and names come from the Rebrickable LEGO Catalog "
            "Database. A part carries a drawingId only when the LDraw archive "
            "holds an exact top level part file for that part number (including "
            "'~Moved to' redirects and single reference aliases); decorated "
            "parts without their own file report null instead of borrowing a "
            "plain body. Geometry is rendered from the original LDraw "
            "primitives; no third-party or synthetic shapes are substituted."
        ),
        "sources": [
            {
                "name": "Rebrickable LEGO Catalog Database",
                "role": "catalog",
                "url": CATALOG_URL,
                "license": CATALOG_LICENSE_NAME,
                "license_url": CATALOG_LICENSE_URL,
                "attribution": CATALOG_ATTRIBUTION,
                "downloaded_at": rebrickable.downloaded_at(),
                "parts": stats.catalog_count,
            },
            {
                "name": GEOMETRY_SOURCE,
                "role": "geometry",
                "url": "https://library.ldraw.org/library/updates/complete.zip",
                "version": source.library_version(),
                "license": LICENSE_NAME,
                "license_url": LICENSE_URL,
                "attribution": ATTRIBUTION,
                "drawings": stats.drawing_count,
            },
        ],
    }


@app.get("/api/health")
def get_health() -> dict[str, Any]:
    if not rebrickable.available and not source.available:
        return {"ok": False, "parts": 0, "drawings": 0}
    stats = catalog.stats()
    return {"ok": True, "parts": stats.count, "drawings": stats.drawing_count}


_VALID_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


class SPAStaticFiles(StaticFiles):
    """Static file handler that falls back to index.html for client routes."""

    async def get_response(self, path: str, scope):  # type: ignore[override]
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as exc:
            if exc.status_code == 404 and not path.startswith("api"):
                return await super().get_response("index.html", scope)
            raise


if DIST_DIR.is_dir():
    app.mount("/", SPAStaticFiles(directory=str(DIST_DIR), html=True), name="app")
