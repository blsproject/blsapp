"""Playwright regression for member part submissions and the Admin Submissions tab.

Run against the dev server: uv run python tests/browser_submissions.py

Two browser contexts share one in-memory backend: a plain member submits parts,
and an admin reviews them (edit then approve, and reject). Every /api/* call is
answered from fixtures, so no real account, submission, or catalog row is read
or written.
"""
import base64
import json
import os
import re
from urllib.parse import unquote, urlparse

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks

PORT = os.environ.get('APP_PORT', '3001')
BASE = f'http://localhost:{PORT}'
NOW = '2026-12-01T10:00:00.000Z'
PNG = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
)

MEMBER = {'id': 'mem-plain', 'email': 'plain@example.test', 'name': 'Plain Member', 'admin': False, 'tier': 'free'}
ADMIN = {'id': 'mem-admin', 'email': 'admin@example.test', 'name': 'Test Admin', 'admin': True, 'tier': 'supporter'}


def form_fields(raw: bytes) -> dict:
    """Text and file fields from a multipart/form-data body, keyed by field name."""
    fields = {}
    pattern = rb'Content-Disposition: form-data; name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type: [^\r]*\r\n)?\r\n(.*?)\r\n--'
    for match in re.finditer(pattern, raw, re.DOTALL):
        fields[match.group(1).decode()] = match.group(2).decode('utf-8', 'replace')
    return fields


class FakeSubmissions:
    """Shared stateful /api stand-in for the member and admin contexts."""

    def __init__(self):
        self.subs = []
        self.admin_mutations = []
        self.unexpected = []
        self.seq = 0

    def install(self, context, member):
        context.route('**/api/**', lambda route: self.handle(route, member))

    def handle(self, route, member):
        req = route.request
        path = urlparse(req.url).path
        method = req.method
        body = None
        if method in ('PUT', 'POST') and req.post_data and not path.endswith('/submissions'):
            try:
                body = json.loads(req.post_data)
            except (ValueError, TypeError):
                body = None

        # --- account scaffolding shared with browser_admin.py ---
        if path == '/api/page-content/header':
            return self._send(route, 200, {'items': {}})
        if path == '/api/account/config':
            return self._send(route, 200, {'enabled': True})
        if path == '/api/account/me':
            return self._send(route, 200, member)
        if path == '/api/account/state':
            if method == 'GET':
                return self._send(route, 200, {'settings': None, 'queue': None, 'updatedAt': None})
            return self._send(route, 200, {'ok': True, 'updatedAt': NOW})
        if path in ('/api/account/sets', '/api/account/favorites'):
            return self._send(route, 200, [])
        if path == '/api/account/parts' and method == 'GET':
            return self._send(route, 200, {'favorites': [], 'recents': []})
        if path == '/api/account/artwork' and method == 'GET':
            return self._send(route, 200, {'enabled': True, 'maxPieces': 30, 'maxBytes': 5_000_000,
                                           'usedBytes': 0, 'items': []})
        if path == '/api/catalog':
            return self._send(route, 503, {'detail': 'offline'})

        # --- member submissions ---
        if path == '/api/submissions' and method == 'GET':
            mine = [self._member_view(s) for s in self.subs if s['submitterId'] == member['id']]
            return self._send(route, 200, {'items': mine})
        if path == '/api/submissions' and method == 'POST':
            return self._member_submit(route, member)
        if path.startswith('/api/submissions/') and path.endswith('/image'):
            return route.fulfill(status=200, content_type='image/png', body=PNG)

        # --- admin submissions ---
        if path.startswith('/api/admin/'):
            if member.get('admin') is not True:
                return self._send(route, 403, {'detail': 'Admin access required'})
            return self._admin(route, method, path, urlparse(req.url).query, body)

        self.unexpected.append(f'{method} {path}')
        return self._send(route, 404, {'detail': 'not mocked'})

    def _send(self, route, status, payload):
        route.fulfill(status=status, content_type='application/json', body=json.dumps(payload))

    def _member_view(self, s):
        return {'id': s['id'], 'state': s['state'], 'name': s['name'], 'size': s['size'],
                'partNumbers': s['partNumbers'], 'createdAt': s['createdAt'], 'decidedAt': s.get('decidedAt'),
                'targetPartId': s.get('targetPartId')}

    def _member_submit(self, route, member):
        raw = route.request.post_data_buffer or b''
        fields = form_fields(raw)
        if not fields.get('name', '').strip():
            return self._send(route, 422, {'detail': 'Name is required'})
        self.seq += 1
        sub_id = f'sub-{self.seq}'
        part_numbers = [n.strip() for n in [fields.get('part_number', '')] if n.strip()]
        for alt in fields.get('alternate_numbers', '').split(','):
            if alt.strip():
                part_numbers.append(alt.strip())
        self.subs.append({
            'id': sub_id, 'state': 'pending', 'name': fields['name'], 'size': fields.get('size', ''),
            'partNumbers': part_numbers, 'category': None, 'createdAt': NOW, 'decidedAt': None,
            'submitterId': member['id'], 'submittedName': fields['name'], 'submittedSize': fields.get('size', ''),
            'submittedPartNumbers': list(part_numbers), 'rejectionReason': None, 'targetPartId': None,
            'imageUrl': f'/api/submissions/{sub_id}/image', 'collisionMatches': [],
        })
        return self._send(route, 200, {'id': sub_id, 'state': 'pending'})

    def _find(self, sub_id):
        return next((s for s in self.subs if s['id'] == sub_id), None)

    def _admin(self, route, method, path, query, body):
        if method == 'GET' and path == '/api/admin/submissions/limits':
            return self._send(route, 200, {'pendingPerMember': 5, 'dailyPerMember': 10, 'imageBytes': 5_242_880})
        if method == 'GET' and path == '/api/admin/submissions':
            state = dict(p.split('=', 1) for p in query.split('&') if '=' in p).get('state', 'pending')
            items = [dict(s) for s in self.subs if state == 'all' or s['state'] == state]
            return self._send(route, 200, {'items': items})
        if path.startswith('/api/admin/submissions/') and path.endswith('/image'):
            return route.fulfill(status=200, content_type='image/png', body=PNG)

        parts = path.split('/')  # ['', 'api', 'admin', 'submissions', id, action]
        if len(parts) == 6 and method == 'PUT' and parts[5] == 'edit':
            sub = self._find(unquote(parts[4]))
            if sub is None or body is None:
                return self._send(route, 404, {'detail': 'Submission not found'})
            self.admin_mutations.append(('edit', sub['id'], body))
            sub.update(name=body['name'], size=body['size'], partNumbers=body['partNumbers'],
                       category=body.get('category') or None)
            return self._send(route, 200, dict(sub))
        if len(parts) == 6 and method == 'POST' and parts[5] == 'approve-new':
            sub = self._find(unquote(parts[4]))
            if sub is None:
                return self._send(route, 404, {'detail': 'Submission not found'})
            self.admin_mutations.append(('approve', sub['id'], None))
            sub.update(state='approved', decidedAt=NOW)
            return self._send(route, 200, dict(sub))
        if len(parts) == 6 and method == 'POST' and parts[5] == 'reject':
            sub = self._find(unquote(parts[4]))
            reason = (body or {}).get('reason', '').strip()
            if sub is None or not reason:
                return self._send(route, 422, {'detail': 'A reason is required'})
            self.admin_mutations.append(('reject', sub['id'], reason))
            sub.update(state='rejected', decidedAt=NOW, rejectionReason=reason)
            return self._send(route, 200, dict(sub))

        # Other Admin tabs load on open; empty lists keep this test scoped to Submissions.
        if method == 'GET' and path == '/api/admin/users':
            return self._send(route, 200, {'users': [], 'total': 0, 'page': 1})
        if method == 'GET' and path == '/api/admin/categories':
            return self._send(route, 200, {'categories': []})

        self.unexpected.append(f'{method} {path}')
        return self._send(route, 404, {'detail': 'not mocked'})


def open_account(page):
    page.get_by_role('button', name=re.compile(r'^Account ')).click()
    expect(page.get_by_role('heading', name='Part Submissions')).to_be_visible()


def submit_part(page, name, size, part_number, alternates=''):
    # The disclosure stays open after a send, so it is only opened when it is closed.
    toggle = page.get_by_role('button', name=re.compile(r'^(Submit a Missing Part|Close)$'))
    if toggle.get_attribute('aria-expanded') != 'true':
        toggle.click()
    page.locator('#submission-name').fill(name)
    page.locator('#submission-size').fill(size)
    page.locator('#submission-part-number').fill(part_number)
    if alternates:
        page.locator('#submission-alternates').fill(alternates)
    page.locator('#submission-image').set_input_files({
        'name': 'part.png', 'mimeType': 'image/png', 'buffer': PNG,
    })
    page.get_by_role('button', name='Send for Review', exact=True).click()


def run_member_submissions(browser, api, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    api.install(context, MEMBER)
    page = context.new_page()
    auto_dismiss_thanks(page)
    page.set_default_timeout(15000)
    page.on('pageerror', lambda error: errors.append(f'member pageerror: {error}'))
    page.goto(BASE)

    open_account(page)
    submit_part(page, 'Gear Rack', '2 x 8', 'NEW-100', 'NEW-101, NEW-102')
    expect(page.get_by_text('Gear Rack', exact=True)).to_be_visible()
    expect(page.get_by_text('Awaiting review', exact=True)).to_be_visible()

    submit_part(page, 'Bad Part', '1 x 1', 'NEW-200')
    expect(page.get_by_text('Bad Part', exact=True)).to_be_visible()
    context.close()


def run_admin_review(browser, api, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    api.install(context, ADMIN)
    page = context.new_page()
    auto_dismiss_thanks(page)
    page.set_default_timeout(15000)
    page.on('pageerror', lambda error: errors.append(f'admin pageerror: {error}'))
    page.goto(BASE)

    page.get_by_role('button', name='Admin', exact=True).click()
    page.get_by_role('tab', name='Submissions', exact=True).click()
    queue = page.get_by_role('list', name='Submission queue')
    expect(queue.get_by_role('button').filter(has_text='Gear Rack')).to_be_visible()
    expect(queue.get_by_role('button').filter(has_text='Bad Part')).to_be_visible()

    # Approve path: correct the submitted values first, then approve as new.
    queue.get_by_role('button').filter(has_text='Gear Rack').click()
    edit = page.get_by_role('form', name='Edit submission')
    edit.get_by_label('Name', exact=True).fill('Gear Rack 2 x 8')
    edit.get_by_label('Size', exact=True).fill('2 x 8')
    # Submissions arrive without a category; save requires one.
    edit.get_by_label('Category', exact=True).fill('Technic Bricks')
    edit.get_by_role('button', name='Save changes', exact=True).click()
    expect(page.get_by_text('Submission saved.', exact=True)).to_be_visible()
    page.get_by_role('button', name='Approve as new', exact=True).click()
    expect(queue.get_by_role('button').filter(has_text='Gear Rack')).to_have_count(0)

    # Reject path: a reason is required before the action enables.
    queue.get_by_role('button').filter(has_text='Bad Part').click()
    reject = page.get_by_role('form', name='Reject submission')
    reject_button = reject.get_by_role('button', name='Reject submission', exact=True)
    expect(reject_button).to_be_disabled()
    reject.get_by_label('Reject', exact=True).fill('Duplicate of an existing part')
    reject_button.click()
    expect(queue.get_by_role('button').filter(has_text='Bad Part')).to_have_count(0)
    context.close()

    edits = [m for m in api.admin_mutations if m[0] == 'edit']
    assert edits and edits[-1][2]['name'] == 'Gear Rack 2 x 8', api.admin_mutations
    assert ('approve', 'sub-1', None) in api.admin_mutations, api.admin_mutations
    assert ('reject', 'sub-2', 'Duplicate of an existing part') in api.admin_mutations, api.admin_mutations


def run_member_outcomes(browser, api, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    api.install(context, MEMBER)
    page = context.new_page()
    auto_dismiss_thanks(page)
    page.set_default_timeout(15000)
    page.on('pageerror', lambda error: errors.append(f'member pageerror: {error}'))
    page.goto(BASE)

    open_account(page)
    expect(page.get_by_text('Accepted', exact=True)).to_be_visible()
    expect(page.get_by_text('Gear Rack 2 x 8', exact=True)).to_be_visible()
    expect(page.get_by_text('Not accepted', exact=True)).to_be_visible()
    context.close()


def run_guest_gate(browser, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    page = context.new_page()
    auto_dismiss_thanks(page)
    page.on('pageerror', lambda error: errors.append(f'guest pageerror: {error}'))

    def unauthenticated(route):
        if '/api/account/me' in route.request.url:
            return route.fulfill(status=401, content_type='application/json', body='{"detail":"Sign in required"}')
        if '/api/catalog' in route.request.url:
            return route.fulfill(status=503, body='offline')
        if '/api/account/config' in route.request.url:
            return route.fulfill(status=200, content_type='application/json', body='{"enabled":true}')
        if '/api/submissions' in route.request.url:
            return route.fulfill(status=401, content_type='application/json', body='{"detail":"Sign in required"}')
        return route.continue_()

    context.route('**/api/**', unauthenticated)
    page.set_default_timeout(15000)
    page.goto(BASE)
    expect(page.get_by_role('button', name='Admin', exact=True)).to_have_count(0)
    expect(page.get_by_role('button', name=re.compile(r'^Account '))).to_have_count(0)
    context.close()


def main():
    errors = []
    api = FakeSubmissions()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        try:
            run_member_submissions(browser, api, errors)
            run_admin_review(browser, api, errors)
            run_member_outcomes(browser, api, errors)
            run_guest_gate(browser, errors)
        finally:
            browser.close()
    assert not api.unexpected, f'unmocked calls: {api.unexpected}'
    assert not errors, errors
    print('browser_submissions: OK')


if __name__ == '__main__':
    main()
