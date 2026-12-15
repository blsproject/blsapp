"""Admin feature switches stored in ``app_settings`` (shared with member artwork sync).

``brand_label_choice``: when on, signed-in members may hide the small
"Printed at BrickLabelStudio.com" label on their exports via a toggle in
Additional Options. Off is the default: a missing setting row or a failed read
leaves the switch off, so members cannot hide the label. Turning the switch off
prints the brand label again for everyone; members' saved choices are kept for
when it is re-enabled. Guests never get the toggle (their stored preference keeps
applying).
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any

from sqlalchemy import text

import member_artwork

__all__ = ["BRAND_KEY", "brand_label_choice", "set_brand_label_choice"]

BRAND_KEY = "brand_label_choice"
TTL = 5.0

_log = logging.getLogger(__name__)
_lock = threading.Lock()
_cache: tuple[float, bool] | None = None


def brand_label_choice(force: bool = False) -> bool:
    """Whether members may hide the brand label. Missing setting or read failure means off. Cached briefly."""
    global _cache
    now = time.monotonic()
    with _lock:
        if not force and _cache is not None and now - _cache[0] < TTL:
            return _cache[1]
    try:
        with member_artwork._db().connect() as conn:
            row = conn.execute(text("SELECT value FROM app_settings WHERE key = :k"), {"k": BRAND_KEY}).fetchone()
    except Exception:  # noqa: BLE001 - fail closed: members keep the brand label
        _log.warning("could not read %s", BRAND_KEY, exc_info=True)
        return False
    value = row.value if row is not None else None
    enabled = bool(value.get("enabled", False)) if isinstance(value, dict) else False
    with _lock:
        _cache = (now, enabled)
    return enabled


def set_brand_label_choice(conn: Any, enabled: bool, actor: str) -> None:
    """Persist the switch inside the caller's transaction (so it is audited with it)."""
    global _cache
    conn.execute(
        text(
            """
            INSERT INTO app_settings (key, value, updated_at, updated_by)
            VALUES (:k, CAST(:v AS JSONB), NOW(), :a)
            ON CONFLICT (key) DO UPDATE
            SET value = EXCLUDED.value, updated_at = NOW(), updated_by = EXCLUDED.updated_by
            """
        ),
        {"k": BRAND_KEY, "v": '{"enabled":true}' if enabled else '{"enabled":false}', "a": actor},
    )
    with _lock:
        _cache = None
