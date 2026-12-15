"""Guards for the browser-test account cleanup (tests/member_cleanup.py)."""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

import member_cleanup

import member_artwork


def _no_db(monkeypatch):
    def boom():
        raise AssertionError("database must not be touched")

    monkeypatch.setattr(member_artwork, "_db", boom)


@pytest.mark.parametrize(
    "emails",
    [
        ["owner@example.com"],
        ["bls-test-123@example.org"],
        ["bls-test-abc@example.com"],
        ["bls-test-1@example.com.evil.net"],
        ["x bls-test-1@example.com"],
        [],
    ],
)
def test_non_test_emails_never_reach_the_database(monkeypatch, emails):
    _no_db(monkeypatch)
    assert member_cleanup.cleanup_members(emails) == 0


def test_cleanup_with_no_recorded_accounts_is_a_no_op(monkeypatch):
    import ui_helpers

    _no_db(monkeypatch)
    monkeypatch.setattr(ui_helpers, "_CREATED_EMAILS", [])
    ui_helpers._remove_created_members()
