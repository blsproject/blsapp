"""Remove the member accounts a browser test run created in the live database.

Browser tests sign up real members through the app, so the rows land in the live
Neon database and bucket. ``ui_helpers.sign_up`` records each email it creates and
registers ``cleanup_members`` to run when the process exits. Only the recorded
emails are removed, and only when they match the test-account pattern and no
matched account is an admin.

Removal reuses the app's own purge steps (artwork rows and files, submission
images, app state) and then deletes the Neon Auth rows, in one transaction. A
storage failure rolls the transaction back, so a rerun still finds the keys.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

TEST_EMAIL = re.compile(r"^bls-test-\d+@example\.com$")


def cleanup_members(emails: list[str]) -> int:
    """Delete the given test members. Returns the number of accounts removed."""
    from sqlalchemy import text

    import admin
    import member_artwork

    wanted = [e for e in dict.fromkeys(emails) if TEST_EMAIL.fullmatch(e)]
    if not wanted:
        return 0
    engine = member_artwork._db()
    with engine.connect() as conn:
        ids = [str(r.id) for r in conn.execute(
            text('SELECT id FROM neon_auth."user" WHERE email = ANY(:e)'), {"e": wanted}
        ).fetchall()]
        if not ids:
            return 0
        admins = conn.execute(
            text("SELECT count(*) FROM member_profiles WHERE is_admin AND user_id::text = ANY(:ids)"),
            {"ids": ids},
        ).scalar()
    if admins:
        raise RuntimeError("refusing to remove a test account that holds the admin role")

    with engine.connect() as conn:
        public_tables = [
            r[0] for r in conn.execute(text(
                "SELECT table_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND column_name = 'user_id'"
            )).fetchall()
        ]
    with engine.begin() as conn:
        for uid in ids:
            member_artwork.purge_member(conn, uid)
            admin._purge_submissions(conn, uid)
            for stmt in admin.DELETE_CLEANUP:
                conn.execute(text(stmt), {"u": uid})
        for table in public_tables:
            if table in {"member_artwork", "member_label_sets", "member_state", "member_parts",
                         "member_export_events", "member_profiles", "member_deletions"}:
                continue  # handled above
            conn.execute(text(f'DELETE FROM public."{table}" WHERE user_id::text = ANY(:ids)'), {"ids": ids})
        conn.execute(text('DELETE FROM neon_auth."session" WHERE "userId" = ANY(:ids)'), {"ids": ids})
        conn.execute(text('DELETE FROM neon_auth."account" WHERE "userId" = ANY(:ids)'), {"ids": ids})
        conn.execute(text('DELETE FROM neon_auth."member" WHERE "userId" = ANY(:ids)'), {"ids": ids})
        removed = conn.execute(
            text('DELETE FROM neon_auth."user" WHERE id::text = ANY(:ids)'), {"ids": ids}
        ).rowcount
    return removed
