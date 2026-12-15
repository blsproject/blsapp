"""Playwright regression for Manage Member (Admin console > Members).

Run against the dev server: uv run python tests/browser_member_management.py

Every /api/* call is answered from in-memory fixtures, so no real account is read
or written. The fake records every admin mutation (method, path, JSON body) so the
tests can assert the exact request contracts.
"""
import json
import os
import re
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks

PORT = os.environ.get('APP_PORT', '3001')
BASE = f'http://localhost:{PORT}'
NOW = '2026-12-01T10:00:00.000Z'

SESSION_MESSAGE = 'admin changes require a sign-in within the last 60 minutes'
NEON_DETAIL = (
    'Neon Auth refused this action. Member administration needs the Neon Auth admin role on your account, '
    'which is separate from the app admin role. Grant it in the Neon console, then sign out and sign back in.'
)
PROTECTED_NOTE = 'Admin accounts can\u2019t be edited, suspended, or deleted from this console.'
SELF_NOTE = 'This is your own account.'


def admin_member():
    return {'id': 'mem-admin', 'email': 'admin@example.test', 'name': 'Test Admin', 'admin': True, 'tier': 'supporter'}


class FakeApi:
    """Stateful /api stand-in for member management."""

    def __init__(self, member):
        self.member = member
        self.users = [
            {'id': 'mem-free', 'name': 'Ada Free', 'email': 'ada@example.test', 'createdAt': NOW,
             'emailVerified': True, 'lastSignInAt': NOW, 'tier': 'free', 'admin': False, 'suspended': False,
             'labelsExported': 42, 'exportCount': 7, 'lastExportAt': NOW},
            {'id': 'mem-other-admin', 'name': 'Ben Admin', 'email': 'ben@example.test', 'createdAt': NOW,
             'emailVerified': False, 'lastSignInAt': None, 'tier': 'supporter', 'admin': True, 'suspended': False,
             'labelsExported': 3, 'exportCount': 1, 'lastExportAt': NOW},
            # Old response shape: no usage or suspension fields at all.
            {'id': 'mem-legacy', 'name': 'Cy Legacy', 'email': 'cy@example.test', 'createdAt': NOW,
             'emailVerified': True, 'lastSignInAt': None, 'tier': 'free', 'admin': False},
            {'id': 'mem-admin', 'name': 'Test Admin', 'email': 'admin@example.test', 'createdAt': NOW,
             'emailVerified': True, 'lastSignInAt': NOW, 'tier': 'supporter', 'admin': True, 'suspended': False,
             'labelsExported': 0, 'exportCount': 0, 'lastExportAt': None},
        ]
        self.mutations = []
        self.errors = {}
        self.hold_next = False
        self.held = []
        self.unexpected = []

    def install(self, context):
        context.route('**/api/**', self.handle)

    def release(self):
        held, self.held = self.held, []
        for route, status, payload in held:
            route.fulfill(status=status, content_type='application/json', body=json.dumps(payload))

    def handle(self, route):
        req = route.request
        url = urlparse(req.url)
        path = url.path
        body = json.loads(req.post_data) if req.post_data else None

        if path == '/api/account/config':
            return self._send(route, 200, {'enabled': True})
        if path == '/api/account/me':
            if self.member is None:
                return self._send(route, 401, {'detail': 'Sign in required'})
            return self._send(route, 200, self.member)
        if path == '/api/account/state':
            if req.method == 'GET':
                return self._send(route, 200, {'settings': None, 'queue': None, 'updatedAt': None})
            return self._send(route, 200, {'ok': True, 'updatedAt': NOW})
        if path == '/api/account/sets':
            return self._send(route, 200, [])
        if path == '/api/account/parts' and req.method == 'GET':
            return self._send(route, 200, {'favorites': [], 'recents': []})
        if path == '/api/account/artwork' and req.method == 'GET':
            return self._send(route, 200, {'enabled': True, 'maxPieces': 30, 'maxBytes': 5_000_000,
                                           'usedBytes': 0, 'items': []})
        if path == '/api/page-content/header':
            return self._send(route, 200, {'items': {}})
        if path == '/api/catalog':
            return self._send(route, 200, {'source': 'mock', 'count': 0, 'drawingCount': 0, 'catalogCount': 0, 'parts': []})
        if path.startswith('/api/admin/'):
            return self._admin(route, req.method, path[len('/api/admin'):], parse_qs(url.query), body)

        self.unexpected.append(f'{req.method} {path}')
        return self._send(route, 404, {'detail': 'not mocked'})

    def _send(self, route, status, payload):
        if self.hold_next:
            self.hold_next = False
            self.held.append((route, status, payload))
            return None
        route.fulfill(status=status, content_type='application/json', body=json.dumps(payload))
        return None

    def _admin(self, route, method, path, query, body):
        if self.member is None:
            return self._send(route, 401, {'detail': 'Sign in required'})
        if not self.member.get('admin'):
            return self._send(route, 403, {'detail': 'Admin access required'})

        if method == 'GET' and path == '/users':
            return self._send(route, 200, {'users': self.users, 'total': len(self.users), 'page': 1})

        if method != 'GET':
            self.mutations.append((method, path, body))
            forced = self.errors.pop((method, path), None)
            if forced:
                return self._send(route, forced[0], {'detail': forced[1]})

        parts = path.strip('/').split('/')
        if len(parts) < 2 or parts[0] != 'users':
            self.unexpected.append(f'{method} /api/admin{path}')
            return self._send(route, 404, {'detail': 'not mocked'})
        user = next((u for u in self.users if u['id'] == unquote(parts[1])), None)
        if user is None:
            return self._send(route, 404, {'detail': 'User not found'})
        sub = parts[2] if len(parts) > 2 else None

        if method == 'PATCH' and sub is None:
            user['tier'] = body['tier']
            return self._send(route, 200, user)
        if method == 'PUT' and sub == 'account':
            if body['email'] != user['email']:
                user['emailVerified'] = False
            user['name'], user['email'] = body['name'], body['email']
            return self._send(route, 200, {'id': user['id'], 'name': user['name'], 'email': user['email'],
                                           'emailVerified': user['emailVerified']})
        if method == 'POST' and sub == 'verification-email':
            return self._send(route, 200, {'id': user['id'], 'sent': True})
        if method == 'POST' and sub == 'revoke-sessions':
            return self._send(route, 200, {'id': user['id'], 'revoked': True})
        if method == 'POST' and sub == 'suspension':
            user['suspended'] = body['suspended']
            return self._send(route, 200, {'id': user['id'], 'suspended': body['suspended']})
        if method == 'DELETE' and sub is None:
            if body.get('confirmEmail') != user['email']:
                return self._send(route, 422, {'detail': 'Type the account\'s email address exactly to confirm'})
            self.users.remove(user)
            return self._send(route, 200, {'id': user['id'], 'deleted': True})

        self.unexpected.append(f'{method} /api/admin{path}')
        return self._send(route, 404, {'detail': 'not mocked'})


def new_page(browser, api, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    api.install(context)
    page = context.new_page()
    auto_dismiss_thanks(page)
    page.set_default_timeout(15000)
    page.on('pageerror', lambda error: errors.append(f'pageerror: {error}'))
    return context, page


def open_members(page):
    page.goto(BASE)
    admin_btn = page.get_by_role('button', name='Admin', exact=True)
    expect(admin_btn).to_be_visible(timeout=30000)
    admin_btn.click()
    expect(page.get_by_role('tablist', name='Admin sections')).to_be_visible()
    expect(page.get_by_role('list', name='Members')).to_be_visible()


def manage(page, email):
    page.get_by_role('button', name=f'Manage {email}', exact=True).click()
    dialog = page.get_by_role('dialog')
    expect(dialog).to_be_visible()
    return dialog


def close_dialog(page):
    page.get_by_role('button', name='Close member details', exact=True).click()
    expect(page.get_by_role('dialog')).to_have_count(0)


def run_manage_free(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    open_members(page)
    dialog = manage(page, 'ada@example.test')
    expect(dialog.get_by_role('heading', name='Manage Ada Free')).to_be_visible()

    # Usage labels reflect the server values.
    expect(dialog.get_by_text('Labels Exported', exact=True)).to_be_visible()
    expect(dialog.locator('dd').nth(0)).to_have_text('42')
    expect(dialog.locator('dd').nth(1)).to_have_text('7')

    name_in = dialog.get_by_label('Name', exact=True)
    email_in = dialog.get_by_label('Email', exact=True)
    save = dialog.get_by_role('button', name='Save account', exact=True)

    # Invalid email keeps Save disabled.
    email_in.fill('not-an-email')
    expect(email_in).to_have_attribute('aria-invalid', 'true')
    expect(save).to_be_disabled()

    email_in.fill('ada.new@example.test')
    name_in.fill('Ada Edited')
    expect(save).to_be_enabled()
    save.click()
    expect(dialog.get_by_text('Saved details for Ada Edited.', exact=True)).to_be_visible()
    expect(dialog.get_by_text('Email not verified', exact=True)).to_be_visible()

    dialog.get_by_label('Tier', exact=True).select_option(label='Supporter')
    expect(dialog.get_by_text('Ada Edited is now Supporter.', exact=True)).to_be_visible()

    dialog.get_by_role('button', name='Resend', exact=True).click()
    expect(dialog.get_by_text('Verification email sent to ada.new@example.test.', exact=True)).to_be_visible()

    dialog.get_by_role('button', name='Revoke sessions', exact=True).click()
    expect(dialog.get_by_text('Signed Ada Edited out of every session.', exact=True)).to_be_visible()

    # Suspend, then restore.
    dialog.get_by_role('button', name='Suspend', exact=True).click()
    expect(dialog.get_by_text('Ada Edited is suspended.', exact=True)).to_be_visible()
    expect(dialog.get_by_text('Suspended', exact=True)).to_be_visible()
    dialog.get_by_role('button', name='Restore access', exact=True).click()
    expect(dialog.get_by_text('Ada Edited is restored.', exact=True)).to_be_visible()
    expect(dialog.get_by_text('Suspended', exact=True)).to_have_count(0)

    # Permanent delete needs the exact current email.
    delete = dialog.get_by_role('button', name='Delete permanently', exact=True)
    confirm = dialog.get_by_label(re.compile('^Type '))
    expect(delete).to_be_disabled()
    confirm.fill('ada@example.test')
    expect(delete).to_be_disabled()
    confirm.fill('ada.new@example.test')
    expect(delete).to_be_enabled()
    delete.click()
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(page.get_by_text('ada.new@example.test was permanently deleted.', exact=True)).to_be_visible()
    expect(page.get_by_role('list', name='Members').get_by_text('ada.new@example.test')).to_have_count(0)

    expected = [
        ('PUT', '/users/mem-free/account', {'name': 'Ada Edited', 'email': 'ada.new@example.test'}),
        ('PATCH', '/users/mem-free', {'tier': 'supporter'}),
        ('POST', '/users/mem-free/verification-email', {}),
        ('POST', '/users/mem-free/revoke-sessions', {}),
        ('POST', '/users/mem-free/suspension', {'suspended': True}),
        ('POST', '/users/mem-free/suspension', {'suspended': False}),
        ('DELETE', '/users/mem-free', {'confirmEmail': 'ada.new@example.test'}),
    ]
    assert api.mutations == expected, api.mutations
    assert not api.unexpected, api.unexpected
    context.close()


def run_protected_targets(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    open_members(page)

    # Another app admin: account, revoke, suspend, delete are unavailable; resend still works.
    dialog = manage(page, 'ben@example.test')
    expect(dialog.get_by_text(PROTECTED_NOTE, exact=False)).to_be_visible()
    expect(dialog.get_by_label('Name', exact=True)).to_be_disabled()
    expect(dialog.get_by_label('Email', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Save account', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Revoke sessions', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Suspend', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Delete permanently', exact=True)).to_have_count(0)
    expect(dialog.get_by_text('Delete account', exact=True)).to_have_count(0)
    expect(dialog.get_by_role('button', name='Resend', exact=True)).to_be_enabled()
    dialog.get_by_role('button', name='Resend', exact=True).click()
    expect(dialog.get_by_text('Verification email sent to ben@example.test.', exact=True)).to_be_visible()

    # Escape closes and focus returns to the row's Manage button.
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(page.get_by_role('button', name='Manage ben@example.test', exact=True)).to_be_focused()

    # The signed-in admin's own row behaves the same way.
    dialog = manage(page, 'admin@example.test')
    expect(dialog.get_by_text(SELF_NOTE, exact=False)).to_be_visible()
    expect(dialog.get_by_label('Name', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Save account', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Revoke sessions', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Suspend', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Delete permanently', exact=True)).to_have_count(0)
    expect(dialog.get_by_role('button', name='Resend', exact=True)).to_be_enabled()
    close_dialog(page)

    assert api.mutations == [('POST', '/users/mem-other-admin/verification-email', {})], api.mutations
    assert not api.unexpected, api.unexpected
    context.close()


def run_legacy_errors_and_busy(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    open_members(page)
    dialog = manage(page, 'cy@example.test')

    # Old response shape falls back to zero / none.
    expect(dialog.locator('dd').nth(0)).to_have_text('0')
    expect(dialog.locator('dd').nth(1)).to_have_text('0')
    expect(dialog.locator('dd').nth(2)).to_have_text('—')
    expect(dialog.get_by_role('button', name='Suspend', exact=True)).to_be_enabled()

    # Upstream Neon Auth permission error is shown intact.
    api.errors[('POST', '/users/mem-legacy/revoke-sessions')] = (403, NEON_DETAIL)
    dialog.get_by_role('button', name='Revoke sessions', exact=True).click()
    expect(dialog.get_by_role('alert')).to_contain_text(NEON_DETAIL)

    # Recent sign-in requirement uses the session wording.
    api.errors[('POST', '/users/mem-legacy/suspension')] = (403, 'Recent sign-in required')
    dialog.get_by_role('button', name='Suspend', exact=True).click()
    expect(dialog.get_by_role('alert')).to_contain_text(SESSION_MESSAGE)

    # Busy protection: controls lock while a request is in flight.
    api.hold_next = True
    dialog.get_by_role('button', name='Resend', exact=True).click()
    expect(dialog.get_by_role('button', name='Resend', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Revoke sessions', exact=True)).to_be_disabled()
    expect(dialog.get_by_role('button', name='Save account', exact=True)).to_be_disabled()
    expect(dialog.get_by_label('Tier', exact=True)).to_be_disabled()
    api.release()
    expect(dialog.get_by_text('Verification email sent to cy@example.test.', exact=True)).to_be_visible()
    expect(dialog.get_by_role('button', name='Resend', exact=True)).to_be_enabled()

    assert ('POST', '/users/mem-legacy/revoke-sessions', {}) in api.mutations, api.mutations
    assert not api.unexpected, api.unexpected
    context.close()


def run_details_reset(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    open_members(page)

    dialog = manage(page, 'ada@example.test')
    dialog.get_by_label('Name', exact=True).fill('Typed Draft')
    close_dialog(page)

    dialog = manage(page, 'cy@example.test')
    expect(dialog.get_by_label('Name', exact=True)).to_have_value('Cy Legacy')
    dialog.get_by_label(re.compile('^Type ')).fill('cy@example.test')
    expect(dialog.get_by_role('button', name='Delete permanently', exact=True)).to_be_enabled()
    close_dialog(page)

    dialog = manage(page, 'ada@example.test')
    expect(dialog.get_by_label('Name', exact=True)).to_have_value('Ada Free')
    expect(dialog.get_by_role('button', name='Delete permanently', exact=True)).to_be_disabled()
    expect(dialog.get_by_label(re.compile('^Type '))).to_have_value('')
    close_dialog(page)

    assert api.mutations == [], api.mutations
    assert not api.unexpected, api.unexpected
    context.close()


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        try:
            run_manage_free(browser, errors)
            run_protected_targets(browser, errors)
            run_legacy_errors_and_busy(browser, errors)
            run_details_reset(browser, errors)
        finally:
            browser.close()
    assert not errors, errors
    print('browser_member_management: OK')


if __name__ == '__main__':
    main()
