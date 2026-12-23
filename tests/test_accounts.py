"""Account API guards that don't need a database connection."""

from fastapi.testclient import TestClient
from starlette.requests import Request

import accounts
import features
from main import app

client = TestClient(app)


def _request(cookie: str) -> Request:
    return Request({"type": "http", "headers": [(b"cookie", cookie.encode())]})


def test_config_reports_enabled_flag():
    res = client.get("/api/account/config")
    assert res.status_code == 200
    assert res.json() == {"enabled": accounts.accounts_configured()}


def test_member_routes_require_sign_in():
    for method, path in [
        ("get", "/api/account/me"),
        ("get", "/api/account/state"),
        ("get", "/api/account/sets"),
        ("get", "/api/account/sets/abc"),
        ("delete", "/api/account/sets/abc"),
        ("get", "/api/account/defaults"),
        ("put", "/api/account/defaults"),
        ("delete", "/api/account/defaults"),
        ("put", "/api/account/supporter-preferences"),
    ]:
        call = getattr(client, method)
        res = call(path, json={"settings": {}}) if method == "put" else call(path)
        assert res.status_code in (401, 503), (path, res.status_code)


def test_default_body_accepts_settings_only():
    ok = accounts.DefaultIn.model_validate({"settings": {"style": "shaded"}})
    assert ok.settings == {"style": "shaded"}
    assert accounts.DefaultIn.model_validate({}).settings == {}


def test_session_token_strips_signature_and_decodes():
    assert accounts._session_token(_request("__Secure-neon-auth.session_token=abc123.sig%2Bpart")) == "abc123"
    assert accounts._session_token(_request("neon-auth.session_token=tok.sig")) == "tok"
    assert accounts._session_token(_request("other=1")) == ""


def test_state_validation_rejects_bad_queue():
    bad = accounts.StateIn.model_validate
    try:
        bad({"settings": {}, "queue": [{"uid": "a", "partId": "3001", "qty": 0}]})
    except ValueError:
        pass
    else:
        raise AssertionError("qty 0 should be rejected")
    ok = bad({"settings": {"tape": 12}, "queue": [{"uid": "a", "partId": "3001", "qty": 3, "name": "Brick"}]})
    assert accounts._queue(ok) == [{"uid": "a", "partId": "3001", "qty": 3, "name": "Brick"}]


def test_set_names_are_trimmed():
    assert accounts._clean_name("  Drawer   1 ") == "Drawer 1"


def test_part_color_survives_account_state_validation():
    body = accounts.StateIn.model_validate({
        "settings": {},
        "queue": [
            {"uid": "a", "partId": "3001", "qty": 1, "partColor": {
                "color": "#0055BF", "name": "Blue", "customName": "Blu",
                "swatch": True, "swatchShape": "rectangle", "bold": True,
                "underline": False,
            }},
            {"uid": "b", "partId": "3002", "qty": 2},
        ],
    })
    queue = accounts._queue(body)
    assert queue[0]["partColor"] == {
        "color": "#0055BF", "name": "Blue", "customName": "Blu",
        "swatch": True, "swatchShape": "rectangle", "bold": True,
        "underline": False,
    }
    assert "partColor" not in queue[1]


def test_me_reports_email_verification_without_session_time(monkeypatch):
    monkeypatch.setattr(
        accounts,
        "require_member",
        lambda request: {
            "id": "u1",
            "email": "owner@example.com",
            "name": "Owner",
            "emailVerified": False,
            "sessionCreatedAt": "2026-01-01T00:00:00",
        },
    )
    monkeypatch.setattr(accounts, "member_flags", lambda user_id: {
        "admin": False, "tier": "free", "supporterHideBrandLabel": False, "supporterHideThanks": False,
    })
    monkeypatch.setattr(features, "brand_label_choice", lambda: False)
    res = client.get("/api/account/me")
    assert res.status_code == 200
    assert res.json() == {
        "id": "u1",
        "email": "owner@example.com",
        "name": "Owner",
        "emailVerified": False,
        "brandLabelChoice": False,
        "admin": False,
        "tier": "free",
        "supporterHideBrandLabel": False,
        "supporterHideThanks": False,
    }
    monkeypatch.setattr(features, "brand_label_choice", lambda: True)
    assert client.get("/api/account/me").json()["brandLabelChoice"] is True


def test_supporter_preferences_are_tier_gated_and_persisted(monkeypatch):
    from types import SimpleNamespace

    monkeypatch.setattr(accounts, "require_member", lambda request: {"id": "u1"})

    class FakeEngine:
        def __init__(self, row):
            self.row = row
            self.statement = ""
            self.params = {}

        def begin(self):
            return self

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            return False

        def execute(self, statement, params):
            self.statement = str(statement)
            self.params = params
            return SimpleNamespace(fetchone=lambda: self.row)

    free_engine = FakeEngine(None)
    monkeypatch.setattr(accounts, "get_engine", lambda: free_engine)
    denied = client.put("/api/account/supporter-preferences", json={"hideBrandLabel": True, "hideThanks": True})
    assert denied.status_code == 403
    assert "tier = 'supporter'" in free_engine.statement
    assert free_engine.params["u"] == "u1"

    supporter_engine = FakeEngine(SimpleNamespace(supporter_hide_brand_label=True, supporter_hide_thanks=False))
    monkeypatch.setattr(accounts, "get_engine", lambda: supporter_engine)
    saved = client.put("/api/account/supporter-preferences", json={"hideBrandLabel": True, "hideThanks": False})
    assert saved.status_code == 200
    assert saved.json() == {"hideBrandLabel": True, "hideThanks": False}
    assert supporter_engine.params == {"u": "u1", "brand": True, "thanks": False}


def test_brand_label_choice_fails_closed(monkeypatch):
    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(features, "_cache", None)
    monkeypatch.setattr(features.member_artwork, "_db", boom)
    assert features.brand_label_choice(force=True) is False
