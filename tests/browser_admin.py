"""Playwright regression for the Admin console (AdminPanel) integration.

Run against the dev server: uv run python tests/browser_admin.py

Every /api/* call the browser makes is answered from in-memory fixtures, so no
real account, role, part, or category is read or written. The only real backend
calls are the unauthenticated and cross-origin checks at the end; both are
rejected before any database work.
"""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks

PORT = os.environ.get('APP_PORT', '3001')
BASE = f'http://localhost:{PORT}'
NOW = '2026-12-01T10:00:00.000Z'
NEW_NAME = 'Brick 2 x 4 Edited'


def admin_member():
    return {'id': 'mem-admin', 'email': 'admin@example.test', 'name': 'Test Admin', 'admin': True, 'tier': 'supporter'}


def plain_member():
    return {'id': 'mem-plain', 'email': 'plain@example.test', 'name': 'Plain Member', 'admin': False, 'tier': 'free'}


class FakeApi:
    """Stateful /api stand-in. Mutations change this state so the UI can be asserted against it."""

    def __init__(self, member):
        self.member = member
        self.users = [
            {'id': 'mem-free', 'name': 'Ada Free', 'email': 'ada@example.test', 'createdAt': NOW,
             'emailVerified': True, 'lastSignInAt': None, 'tier': 'free', 'admin': False},
        ]
        self.parts = [
            {'id': '3001', 'name': 'Brick 2 x 4', 'cat': 'Bricks', 'hidden': False, 'deleted': False,
             'imageHidden': False, 'artworkUrl': None},
            {'id': '3003', 'name': 'Brick 2 x 2', 'cat': 'Bricks', 'hidden': False, 'deleted': False,
             'imageHidden': False, 'artworkUrl': None},
            {'id': '3022', 'name': 'Plate 2 x 2', 'cat': 'Plates', 'hidden': False, 'deleted': False,
             'imageHidden': False, 'artworkUrl': None},
            # No built-in builders: these exercise the admin LDraw preview route.
            {'id': 'zz100', 'name': 'LDraw Only Part', 'cat': 'Tiles', 'hidden': True, 'deleted': True,
             'imageHidden': True, 'artworkUrl': None, 'drawingUrl': '/api/admin/parts/zz100/drawing'},
            {'id': 'zz200', 'name': 'Broken Drawing Part', 'cat': 'Tiles', 'hidden': False, 'deleted': False,
             'imageHidden': False, 'artworkUrl': None, 'drawingUrl': '/api/admin/parts/zz200/drawing'},
            {'id': 'zz300', 'name': 'No Source Part', 'cat': 'Tiles', 'hidden': False, 'deleted': False,
             'imageHidden': False, 'artworkUrl': None},
        ]
        self.categories = [
            {'name': 'Bricks', 'hidden': False, 'deleted': False, 'count': 2},
            {'name': 'Plates', 'hidden': False, 'deleted': False, 'count': 1},
            {'name': 'Tiles', 'hidden': False, 'deleted': False, 'count': 3},
        ]
        self.drawing_reads = []
        self.part_filters = []
        self.drawing_fail = {'zz200'}
        self.audit = []
        self.artwork_sync = {'enabled': True}
        self.brand_choice = {'enabled': True}
        self.artwork_list_reads = 0
        self.mutations = []
        self.admin_reads = 0
        self.unexpected = []

    def install(self, context):
        context.route('**/api/**', self.handle)

    def handle(self, route):
        req = route.request
        url = urlparse(req.url)
        path = url.path
        body = None
        if req.post_data:
            try:
                body = json.loads(req.post_data)
            except (ValueError, TypeError):
                body = None  # multipart form data (artwork uploads)

        if path == '/api/page-content/header':
            return self._send(route, 200, {'items': {}})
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
            self.artwork_list_reads += 1
            if not self.artwork_sync['enabled']:
                return self._send(route, 200, {'enabled': False, 'maxPieces': 30, 'maxBytes': 5_000_000,
                                               'usedBytes': 0, 'items': []})
            return self._send(route, 200, {'enabled': True, 'maxPieces': 30, 'maxBytes': 5_000_000,
                                           'usedBytes': 0, 'items': []})
        if path == '/api/catalog':
            return self._send(route, 200, self._catalog())
        if path.startswith('/api/catalog-artwork/'):
            # Uploaded-artwork thumbs; a tiny transparent PNG keeps the <img> happy.
            png = base64.b64decode(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
            )
            route.fulfill(status=200, content_type='image/png', body=png)
            return None
        if path.startswith('/api/admin/'):
            return self._admin(route, req.method, path[len('/api/admin'):], parse_qs(url.query), body)

        self.unexpected.append(f'{req.method} {path}')
        return self._send(route, 404, {'detail': 'not mocked'})

    def _send(self, route, status, payload):
        route.fulfill(status=status, content_type='application/json', body=json.dumps(payload))

    def _catalog(self):
        parts = [{'id': p['id'], 'name': p['name'], 'cat': p['cat'], 'drawingId': None}
                 for p in self.parts if not (p['hidden'] or p['deleted'])]
        return {'source': 'mock', 'count': len(parts), 'drawingCount': 0, 'catalogCount': len(parts), 'parts': parts}

    def _audit_event(self, action, target):
        self.audit.append({'id': len(self.audit) + 1, 'actor': self.member['email'], 'action': action,
                           'target': target, 'createdAt': NOW})

    def _admin(self, route, method, path, query, body):
        if self.member is None:
            return self._send(route, 401, {'detail': 'Sign in required'})
        if not self.member.get('admin'):
            return self._send(route, 403, {'detail': 'Admin access required'})
        self.admin_reads += method == 'GET'

        if method == 'GET' and path == '/users':
            return self._send(route, 200, {'users': self.users, 'total': len(self.users), 'page': 1})
        if method == 'PATCH' and path.startswith('/users/'):
            user = next((u for u in self.users if u['id'] == unquote(path.split('/')[2])), None)
            if user is None or body is None:
                return self._send(route, 404, {'detail': 'Member not found'})
            self.mutations.append((method, path, body))
            user['tier'] = body['tier']
            self._audit_event('user.tier', user['email'])
            return self._send(route, 200, user)

        if method == 'GET' and path == '/parts':
            needle = (query.get('q', [''])[0]).lower()
            category = query.get('category', [''])[0]
            quick = query.get('filter', ['all'])[0]
            self.part_filters.append(quick)

            def matches_filter(p):
                if quick == 'hidden':
                    return p['hidden'] and not p['deleted']
                if quick == 'deleted':
                    return p['deleted']
                if quick == 'imageHidden':
                    return p['imageHidden']
                if quick == 'uploaded':
                    return bool(p['artworkUrl'])
                if quick == 'noArtwork':
                    return not (p['artworkUrl'] or p.get('drawingUrl') or p['imageHidden'])
                return True

            items = [p for p in self.parts if needle in f"{p['id']} {p['name']}".lower()
                     and (not category or p['cat'] == category) and matches_filter(p)]
            return self._send(route, 200, {'parts': items, 'total': len(items), 'page': 1})
        if method == 'PUT' and path == '/parts/bulk':
            if body is None or not body.get('ids') or body.get('action') not in ('hide', 'unhide', 'category'):
                return self._send(route, 422, {'detail': 'invalid body'})
            if body['action'] == 'category' and not (body.get('cat') or '').strip():
                return self._send(route, 422, {'detail': 'Category is required'})
            self.mutations.append((method, path, body))
            changed, missing = [], []
            for part_id in body['ids']:
                part = next((p for p in self.parts if p['id'] == part_id), None)
                if part is None:
                    missing.append(part_id)
                    continue
                if body['action'] == 'category':
                    part['cat'] = body['cat'].strip()
                else:
                    part['hidden'] = body['action'] == 'hide'
                self._audit_event('part.update', part_id)
                changed.append(part_id)
            return self._send(route, 200, {'changed': len(changed), 'missing': missing, 'action': body['action']})
        if method == 'GET' and path.startswith('/parts/') and path.endswith('/drawing'):
            part_id = unquote(path.split('/')[2])
            self.drawing_reads.append(part_id)
            if part_id in self.drawing_fail:
                return self._send(route, 503, {'detail': 'LDraw library archive is not available'})
            return self._send(route, 200, {'shapes': [
                {'pts': [[0, 0], [1.7, -1], [3.4, 0], [1.7, 1]], 'closed': True, 'fill': 0.85, 'stroke': 0.85,
                 'w': 0.45, 'face': True},
                {'pts': [[0, 0], [0, 1.2], [1.7, 2.2], [1.7, 1]], 'closed': True, 'fill': 0.55, 'stroke': 0,
                 'w': 1, 'face': True},
            ]})
        if method == 'PUT' and path.startswith('/parts/'):
            part = next((p for p in self.parts if p['id'] == unquote(path.split('/')[2])), None)
            if part is None or body is None:
                return self._send(route, 404, {'detail': 'Part not found'})
            self.mutations.append((method, path, body))
            part.update({k: v for k, v in body.items() if k in ('name', 'cat', 'hidden', 'deleted', 'imageHidden')})
            self._audit_event('part.update', part['id'])
            return self._send(route, 200, part)

        if method == 'POST' and path.startswith('/parts/') and path.endswith('/artwork'):
            part_id = unquote(path.split('/')[2])
            part = next((p for p in self.parts if p['id'] == part_id), None)
            if part is None:
                return self._send(route, 404, {'detail': 'Part not found'})
            self.mutations.append((method, path, {'upload': 'artwork'}))
            part['artworkUrl'] = f'/api/catalog-artwork/{part_id}?thumb=true&v={len(self.mutations)}'
            self._audit_event('artwork.upload', part_id)
            return self._send(route, 201, {'partId': part_id, 'artwork': part['artworkUrl']})

        if method == 'GET' and path == '/missing-artwork':
            return self._send(route, 200, {'parts': [], 'limit': 20})
        if method == 'GET' and path == '/categories':
            return self._send(route, 200, {'categories': self.categories})
        if method == 'PUT' and path.startswith('/categories/'):
            name = unquote(path[len('/categories/'):])
            cat = next((c for c in self.categories if c['name'] == name), None)
            if cat is None or body is None:
                return self._send(route, 404, {'detail': 'Category not found'})
            self.mutations.append((method, path, body))
            cat.update({k: v for k, v in body.items() if k in ('hidden', 'deleted')})
            self._audit_event('category.update', cat['name'])
            return self._send(route, 200, cat)

        if method == 'GET' and path == '/audit':
            return self._send(route, 200, {'events': list(reversed(self.audit))})

        if path == '/artwork-sync' and method in ('GET', 'PUT'):
            if method == 'PUT':
                if body is None or set(body) != {'enabled'}:
                    return self._send(route, 422, {'detail': 'invalid body'})
                self.mutations.append((method, path, body))
                self.artwork_sync['enabled'] = body['enabled']
                self._audit_event('artwork-sync.enable' if body['enabled'] else 'artwork-sync.disable',
                                  'artwork-sync')
            return self._send(route, 200, {
                'enabled': self.artwork_sync['enabled'],
                'brandChoiceEnabled': self.brand_choice['enabled'],
                'limits': {'pieces': 30, 'bytes': 5_000_000},
                'usage': {'members': 2, 'pieces': 7, 'bytes': 1_250_000},
                'top': [{'id': 'mem-free', 'email': 'ada@example.test', 'pieces': 5, 'bytes': 1_000_000},
                        {'id': 'mem-2', 'email': 'bo@example.test', 'pieces': 2, 'bytes': 250_000}],
            })

        if path == '/brand-label-choice' and method in ('GET', 'PUT'):
            if method == 'PUT':
                if body is None or set(body) != {'enabled'}:
                    return self._send(route, 422, {'detail': 'invalid body'})
                self.mutations.append((method, path, body))
                self.brand_choice['enabled'] = body['enabled']
                self._audit_event('brand-label-choice.enable' if body['enabled'] else 'brand-label-choice.disable',
                                  'brand-label-choice')
            return self._send(route, 200, {'enabled': self.brand_choice['enabled']})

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


def notice(page, text):
    expect(page.get_by_text(text, exact=True)).to_be_visible()


def run_admin_flow(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    page.goto(BASE)

    # Admin edit on a catalog card opens the console straight to that part.
    edit_btn = page.get_by_role('button', name='Admin edit 3001', exact=True)
    expect(edit_btn).to_be_visible(timeout=30000)
    expect(page.get_by_role('button', name='Admin', exact=True)).to_be_visible()
    edit_btn.click()
    expect(page.get_by_role('tablist', name='Admin sections')).to_be_visible()
    form = page.get_by_role('form', name='Edit 3001')
    expect(form).to_be_visible()
    expect(page.get_by_role('button', name='Regenerate', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='LDraw Regenerate', exact=True)).to_have_count(0)

    # Category and text search combine; switching category resets to all matching parts.
    search = page.get_by_role('searchbox', name='Search parts', exact=True)
    search.fill('')
    category = page.get_by_role('combobox', name='Filter parts by category')
    category.select_option('Plates')
    parts = page.get_by_role('list', name='Parts', exact=True)
    expect(parts.get_by_role('listitem')).to_have_count(1)
    expect(parts).to_contain_text('3022')
    search.fill('3001')
    expect(page.get_by_text('No parts match this search.', exact=True)).to_be_visible()
    category.select_option('Bricks')
    expect(parts.get_by_role('listitem')).to_have_count(1)
    expect(parts).to_contain_text('3001')
    search.fill('')
    category.select_option('')
    expect(parts.get_by_role('listitem')).to_have_count(6)

    # Quick filters: server-side, exclusive, combine with search and category.
    quick = page.get_by_role('radiogroup', name='Quick filter', exact=True)
    expect(quick.get_by_role('radio')).to_have_count(7)
    expect(quick.get_by_role('radio', name='All')).to_have_attribute('aria-checked', 'true')

    def chip(label):
        return quick.get_by_role('radio', name=re.compile(rf'^{label}\b'))

    chip('Deleted').click()
    expect(chip('Deleted')).to_have_attribute('aria-checked', 'true')
    expect(chip('Deleted')).to_contain_text('1')
    expect(parts.get_by_role('listitem')).to_have_count(1)
    expect(parts).to_contain_text('zz100')
    chip('Hidden').click()  # hidden-but-not-deleted: none in the mock
    expect(page.get_by_text('No parts match this filter and search.', exact=True)).to_be_visible()
    chip('No artwork').click()
    expect(chip('No artwork')).to_contain_text('4')
    expect(parts.get_by_role('listitem')).to_have_count(4)
    search.fill('zz')
    expect(parts.get_by_role('listitem')).to_have_count(1)
    expect(parts).to_contain_text('zz300')
    category.select_option('Plates')
    expect(page.get_by_text('No parts match this filter and search.', exact=True)).to_be_visible()
    category.select_option('')
    search.fill('')
    chip('All').click()
    expect(parts.get_by_role('listitem')).to_have_count(6)
    assert api.part_filters[0] == 'all', api.part_filters
    assert {'deleted', 'hidden', 'noArtwork'} <= set(api.part_filters), api.part_filters

    # Bulk actions: checkboxes, select page, hide/show/move in one step; the
    # mock records one part.update audit per part, mirroring the real server.
    parts.get_by_role('checkbox', name='Select 3001').check()
    parts.get_by_role('checkbox', name='Select 3003').check()
    bulk = page.get_by_role('group', name='Bulk actions')
    expect(bulk).to_contain_text('2 selected')
    bulk.get_by_role('button', name='Hide', exact=True).click()
    notice(page, 'Updated 2 parts.')
    expect(parts.get_by_role('listitem').filter(has_text='3001 · Bricks')).to_contain_text('Hidden')
    assert api.mutations[-1] == ('PUT', '/parts/bulk', {'ids': ['3001', '3003'], 'action': 'hide'}), api.mutations[-1]
    assert [(e['action'], e['target']) for e in api.audit[-2:]] == [
        ('part.update', '3001'),
        ('part.update', '3003'),
    ], api.audit[-2:]

    # Selection persists across reloads; unchecking removes it from the bar.
    expect(bulk).to_contain_text('2 selected')
    parts.get_by_role('checkbox', name='Select 3003').uncheck()
    expect(bulk).to_contain_text('1 selected')
    bulk.get_by_role('button', name='Show', exact=True).click()
    notice(page, 'Updated 1 part.')
    expect(parts.get_by_role('listitem').filter(has_text='3001 · Bricks')).not_to_contain_text('Hidden')
    expect(bulk).to_contain_text('1 selected')
    bulk.get_by_role('button', name='Clear', exact=True).click()
    expect(bulk).to_have_count(0)

    # Select page checks every visible row at once. (The header checkbox sits
    # above the list, so it is located from the page, not the list.)
    page.get_by_role('checkbox', name='Select all parts on this page').check()
    expect(bulk).to_contain_text('6 selected')
    bulk.get_by_role('button', name='Clear', exact=True).click()
    expect(bulk).to_have_count(0)

    # Move to category via the picker; the select resets after the action.
    parts.get_by_role('checkbox', name='Select 3022').check()
    bulk.get_by_label('Move to').select_option('Bricks')
    notice(page, 'Updated 1 part.')
    expect(parts.get_by_role('listitem').filter(has_text='3022 · Bricks')).to_be_visible()
    expect(bulk.get_by_label('Move to')).to_have_value('')
    bulk.get_by_role('button', name='Clear', exact=True).click()
    # Previews: built-in drawings render locally, LDraw parts load from the admin-only
    # route (even when hidden/deleted), failures show an error, no-source parts a placeholder.
    def thumb(text):
        return parts.get_by_role('listitem').filter(has_text=text).locator('[data-preview]')

    expect(thumb('3001 · Bricks')).to_have_attribute('data-preview', 'drawing')
    expect(thumb('3001 · Bricks').locator('svg path').first).to_be_attached()
    expect(thumb('zz100')).to_have_attribute('data-preview', 'drawing')
    expect(thumb('zz100').locator('svg path')).to_have_count(2)
    expect(thumb('zz200')).to_have_attribute('data-preview', 'error')
    expect(thumb('zz300')).to_have_attribute('data-preview', 'none')
    assert '3001' not in api.drawing_reads, api.drawing_reads
    assert api.drawing_reads.count('zz100') == 1, api.drawing_reads

    # The editor's large preview offers Retry for a failed load.
    parts.get_by_role('listitem').filter(has_text='zz200').get_by_role('button').click()
    expect(page.get_by_role('form', name='Edit zz200')).to_be_visible()
    retry = page.get_by_role('button', name='Retry', exact=True)
    expect(retry).to_be_visible()
    api.drawing_fail.clear()
    retry.click()
    expect(thumb('zz200')).to_have_attribute('data-preview', 'drawing')
    expect(retry).to_have_count(0)
    parts.get_by_role('listitem').filter(has_text='3001 · Bricks').get_by_role('button').click()
    expect(form).to_be_visible()

    # Part details save.
    form.get_by_label('Name', exact=True).fill(NEW_NAME)
    form.get_by_role('button', name='Save details', exact=True).click()
    notice(page, f'Saved {NEW_NAME}.')

    # Hide, then show again.
    hide = page.get_by_role('switch', name='Hide part', exact=True)
    hide.click()
    notice(page, 'Part hidden.')
    expect(hide).to_have_attribute('aria-checked', 'true')
    hide.click()
    notice(page, 'Part shown.')
    expect(hide).to_have_attribute('aria-checked', 'false')

    # Delete (recoverable), then restore.
    page.get_by_role('button', name='Delete part', exact=True).click()
    dialog = page.get_by_role('alertdialog')
    dialog.get_by_role('button', name='Delete part', exact=True).click()
    notice(page, f'{NEW_NAME} deleted. Restore it at any time.')
    page.get_by_role('button', name='Restore part', exact=True).click()
    notice(page, f'{NEW_NAME} restored.')

    # Artwork replacement: picking a file stages it for a before/after compare
    # instead of uploading immediately.
    compare = page.get_by_label('Compare artwork')
    expect(compare).to_have_count(0)
    png = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAF0lEQVR4nGP8z8DwnwEKmBhUIctQoR0Aarn4E+/uU6cAAAAASUVORK5CYII='
    file_input = page.locator('input[type=file]').first
    file_input.set_input_files({'name': 'brick.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(png)})
    expect(compare).to_be_visible()
    expect(compare).to_contain_text('Compare artwork')
    expect(compare).to_contain_text('brick.png')
    expect(compare).to_contain_text('Current')
    expect(compare).to_contain_text('Replacement')
    expect(compare.get_by_role('img', name='Replacement artwork brick.png')).to_be_visible()
    # Current tile keeps the part's existing (drawing) preview: no upload has happened.
    assert not any(m[0] == 'POST' for m in api.mutations), api.mutations

    # Cancel discards the staged file without uploading.
    compare.get_by_role('button', name='Cancel', exact=True).click()
    expect(compare).to_have_count(0)
    assert not any(m[0] == 'POST' for m in api.mutations), api.mutations

    # Re-pick, then save: one upload mutation, tile switches to the uploaded image.
    uploads_before = sum(1 for m in api.mutations if m[0] == 'POST')
    file_input.set_input_files({'name': 'brick.png', 'mimeType': 'image/png', 'buffer': base64.b64decode(png)})
    expect(compare).to_be_visible()
    compare.get_by_role('button', name='Save replacement', exact=True).click()
    notice(page, 'Artwork replaced.')
    expect(compare).to_have_count(0)
    uploads = [m for m in api.mutations if m[0] == 'POST']
    assert len(uploads) == uploads_before + 1, api.mutations
    assert uploads[-1][2] == {'upload': 'artwork'}, uploads[-1]
    # The editor's header tile flips from the drawing preview to the uploaded image.
    editor = page.get_by_label('Part editor', exact=True)
    expect(editor.locator('[data-preview="image"]')).to_have_count(1)
    expect(editor.locator('[data-preview="image"] img')).to_be_visible()

    # Members: Free -> Supporter.
    page.get_by_role('tab', name='Members', exact=True).click()
    row = page.get_by_role('list', name='Members').get_by_role('listitem').filter(has_text='ada@example.test')
    tier = row.get_by_label('Membership tier for ada@example.test')
    expect(tier).to_have_value('free')
    tier.select_option(label='Supporter')
    notice(page, 'Ada Free is now Supporter.')
    expect(tier).to_have_value('supporter')

    # Categories: hide, then show again.
    page.get_by_role('tab', name='Categories', exact=True).click()
    cat_row = page.get_by_role('list', name='Categories').get_by_role('listitem').filter(has_text='Plates')
    cat_row.get_by_role('button', name='Hide', exact=True).click()
    notice(page, 'Plates hidden.')
    cat_row.get_by_role('button', name='Show', exact=True).click()
    notice(page, 'Plates shown.')

    # Features: member artwork sync switch with storage usage.
    assert api.artwork_list_reads >= 1, 'signed-in member never synced artwork'
    page.get_by_role('tab', name='Features', exact=True).click()
    sync = page.get_by_role('switch', name='Member artwork sync', exact=True)
    expect(sync).to_have_attribute('aria-checked', 'true')
    usage = page.get_by_label('Artwork storage usage')
    expect(usage).to_contain_text('1.25 MB')
    expect(usage).to_contain_text('Of 10 GB plan')
    expect(usage).to_contain_text('0.01%')
    libs = page.get_by_role('list', name='Largest artwork libraries')
    expect(libs.get_by_role('listitem')).to_have_count(2)
    expect(libs.get_by_role('listitem').first).to_contain_text('ada@example.test')
    expect(libs.get_by_role('listitem').first).to_contain_text('5 / 30')
    sync.click()
    notice(page, 'Member artwork sync is off. Stored artwork is kept.')
    expect(sync).to_have_attribute('aria-checked', 'false')
    sync.click()
    notice(page, 'Member artwork sync is on.')
    expect(sync).to_have_attribute('aria-checked', 'true')

    # Features: "Members can hide the brand label" switch (default on).
    brand = page.get_by_role('switch', name='Members can hide the brand label', exact=True)
    expect(brand).to_have_attribute('aria-checked', 'true')
    brand.click()
    notice(page, 'Brand label is always printed. Saved member choices are kept.')
    expect(brand).to_have_attribute('aria-checked', 'false')
    brand.click()
    notice(page, 'Members can now hide the brand label.')
    expect(brand).to_have_attribute('aria-checked', 'true')

    # Activity reflects the recorded mutations.
    page.get_by_role('tab', name='Activity', exact=True).click()
    expect(page.get_by_role('list', name='Audit events')).to_contain_text('ada@example.test')

    expected = [
        ('PUT', '/parts/bulk', {'ids': ['3001', '3003'], 'action': 'hide'}),
        ('PUT', '/parts/bulk', {'ids': ['3001'], 'action': 'unhide'}),
        ('PUT', '/parts/bulk', {'ids': ['3022'], 'action': 'category', 'cat': 'Bricks'}),
        ('PUT', '/parts/3001', {'name': NEW_NAME}),
        ('PUT', '/parts/3001', {'hidden': True}),
        ('PUT', '/parts/3001', {'hidden': False}),
        ('PUT', '/parts/3001', {'deleted': True}),
        ('PUT', '/parts/3001', {'deleted': False}),
        ('POST', '/parts/3001/artwork', {'upload': 'artwork'}),
        ('PATCH', '/users/mem-free', {'tier': 'supporter'}),
        ('PUT', '/categories/Plates', {'hidden': True}),
        ('PUT', '/categories/Plates', {'hidden': False}),
        ('PUT', '/artwork-sync', {'enabled': False}),
        ('PUT', '/artwork-sync', {'enabled': True}),
        ('PUT', '/brand-label-choice', {'enabled': False}),
        ('PUT', '/brand-label-choice', {'enabled': True}),
    ]
    # Bulk audits were recorded first (one part.update per part), before the editor flows.
    bulk_audits = [(e['target'], e['action']) for e in api.audit[:4]]
    assert bulk_audits == [
        ('3001', 'part.update'),
        ('3003', 'part.update'),
        ('3001', 'part.update'),
        ('3022', 'part.update'),
    ], api.audit[:4]
    assert api.mutations == expected, api.mutations
    # The single bulk hide request logs two audits (one per changed part), so the
    # audit count is one higher than the mutation count.
    assert len(api.audit) == len(expected) + 1, len(api.audit)
    assert not api.unexpected, api.unexpected
    context.close()


class FakeLdraw(FakeApi):
    """Adds the /ldraw-updates routes to FakeApi. Other admin routes fall through to FakeApi."""

    def __init__(self, member):
        super().__init__(member)
        self.ldraw_mutations = []
        self.ldraw_settings = {'enabled': False, 'cadence': 'weekly', 'nextDue': None, 'lastSuccess': None}
        self.ldraw_run = None
        self.ldraw_status_reads = 0
        self.ldraw_pulled = 0

    def _admin(self, route, method, path, query, body):
        if not path.startswith('/ldraw-updates'):
            return super()._admin(route, method, path, query, body)
        if method == 'GET' and path == '/ldraw-updates/status':
            # The first read after a scan reports it in flight; the next one reports it complete.
            if self.ldraw_run and self.ldraw_run['status'] == 'running':
                self.ldraw_status_reads += 1
                if self.ldraw_status_reads >= 2:
                    self.ldraw_run.update(status='complete', finishedAt=NOW, candidateCount=2, version='2026.12.01')
            return self._send(route, 200, {
                'settings': self.ldraw_settings,
                'lastRun': self.ldraw_run,
                'archiveVersion': self.ldraw_run['version'] if self.ldraw_run and self.ldraw_run['status'] == 'complete' else None,
                'pulledCount': self.ldraw_pulled,
            })
        if method == 'GET' and path == '/ldraw-updates/candidates':
            if not self.ldraw_run or self.ldraw_run['status'] != 'complete':
                return self._send(route, 409, {'detail': 'Run is not complete'})
            return self._send(route, 200, {'candidates': [
                {'partId': '3001', 'name': 'Brick 2 x 4'},
                {'partId': '3003', 'name': 'Brick 2 x 2'},
            ]})
        if method == 'POST' and path == '/ldraw-updates/scan':
            self.ldraw_mutations.append(('scan', None, None))
            self.ldraw_status_reads = 0
            self.ldraw_run = {'id': 'run-1', 'status': 'running', 'trigger': 'manual', 'startedAt': NOW,
                              'finishedAt': None, 'candidateCount': 0, 'error': None, 'version': None}
            return self._send(route, 202, {'runId': 'run-1'})
        if method == 'PUT' and path == '/ldraw-updates/settings':
            if body is None or set(body) != {'enabled', 'cadence'}:
                return self._send(route, 422, {'detail': 'invalid body'})
            self.ldraw_mutations.append(('settings', None, body))
            self.ldraw_settings.update(enabled=body['enabled'], cadence=body['cadence'])
            return self._send(route, 200, dict(self.ldraw_settings))
        if method == 'POST' and path == '/ldraw-updates/pull':
            if body is None or body.get('runId') != 'run-1' or not body.get('partIds'):
                return self._send(route, 422, {'detail': 'invalid body'})
            self.ldraw_mutations.append(('pull', body['runId'], body['partIds']))
            self.ldraw_pulled += len(body['partIds'])
            return self._send(route, 200, {'pulled': len(body['partIds'])})
        self.unexpected.append(f'{method} /api/admin{path}')
        return self._send(route, 404, {'detail': 'not mocked'})


def run_ldraw_flow(browser, errors):
    api = FakeLdraw(admin_member())
    context, page = new_page(browser, api, errors)
    page.goto(BASE)
    page.get_by_role('button', name='Admin', exact=True).click()
    page.get_by_role('tab', name='LDraw', exact=True).click()
    expect(page.get_by_text('No LDraw check has run yet.', exact=True)).to_be_visible()

    # Manual scan: the button shows progress while in flight, then candidates appear.
    page.get_by_role('button', name='Scan now', exact=True).click()
    expect(page.get_by_role('checkbox', name='Select all (2)', exact=True)).to_be_visible(timeout=30000)
    # Candidates are a plain <ul> labelled by the card heading.
    candidates = page.locator('ul[aria-labelledby$="-candidates"]')
    expect(candidates.locator('li')).to_have_count(2)
    expect(candidates.get_by_role('listitem')).to_have_count(2)

    # Pull is gated on at least one selected candidate.
    pull = page.get_by_role('button', name='Pull selected', exact=True)
    expect(pull).to_be_disabled()
    candidates.locator('li').filter(has_text='3001').get_by_role('checkbox').check()
    pull.click()
    expect(page.get_by_text('Pulled 1 part from LDraw.', exact=True)).to_be_visible()

    # Cadence and the automatic-checks switch both save through the settings route.
    page.get_by_label('Check cadence', exact=True).select_option('monthly')
    expect(page.get_by_text('Check cadence set to monthly.', exact=True)).to_be_visible()
    page.get_by_role('switch', name='Automatic checks', exact=True).click()
    expect(page.get_by_text('Automatic LDraw checks are on.', exact=True)).to_be_visible()

    assert api.ldraw_mutations == [
        ('scan', None, None),
        ('pull', 'run-1', ['3001']),
        ('settings', None, {'enabled': False, 'cadence': 'monthly'}),
        ('settings', None, {'enabled': True, 'cadence': 'monthly'}),
    ], api.ldraw_mutations
    assert not api.unexpected, api.unexpected
    context.close()


def run_no_admin_scenario(browser, errors, label, member):
    api = FakeApi(member)
    context, page = new_page(browser, api, errors)
    with page.expect_response(lambda r: r.url.endswith('/api/account/me')):
        page.goto(BASE)
    page.wait_for_load_state('networkidle')
    expect(page.get_by_role('button', name='Admin edit 3001', exact=True)).to_have_count(0)
    assert page.get_by_role('button', name='Admin', exact=True).count() == 0, f'{label}: Admin button visible'
    assert page.get_by_role('button', name='Admin edit 3001', exact=True).count() == 0, f'{label}: Admin edit visible'
    assert api.admin_reads == 0, f'{label}: admin endpoints were read'
    assert not api.unexpected, api.unexpected
    context.close()


def http_status(method, path, headers=None, data=None):
    """Status code from the live backend. Retries while the parent restarts the server."""
    for _ in range(6):
        req = urllib.request.Request(BASE + path, method=method, headers=headers or {}, data=data)
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return res.status
        except urllib.error.HTTPError as e:
            return e.code
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(5)
    raise RuntimeError(f'backend unreachable at {BASE}')


def check_backend_guards():
    problems = []
    for path in ('/api/admin/users', '/api/admin/parts', '/api/admin/categories', '/api/admin/audit',
                 '/api/admin/artwork-sync', '/api/admin/brand-label-choice', '/api/account/artwork'):
        status = http_status('GET', path)
        if status != 401:
            problems.append(f'GET {path} without auth returned {status}, expected 401')
    # Rejected before auth or database work: no real row is touched.
    status = http_status('PATCH', '/api/admin/users/no-such-member', headers={
        'Content-Type': 'application/json', 'Origin': 'https://evil.example'}, data=b'{"tier":"supporter"}')
    if status != 403:
        problems.append(f'cross-origin PATCH returned {status}, expected 403')
    status = http_status('PUT', '/api/admin/parts/3001', headers={
        'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site'}, data=b'{"hidden":true}')
    if status != 403:
        problems.append(f'cross-site PUT returned {status}, expected 403')
    return problems


def main():
    errors = []
    with sync_playwright() as p:
        # BLS_CHROMIUM_PATH optionally points at an installed Chromium when the
        # bundled Playwright build is missing.
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        try:
            run_admin_flow(browser, errors)
            run_ldraw_flow(browser, errors)
            run_no_admin_scenario(browser, errors, 'guest', None)
            run_no_admin_scenario(browser, errors, 'signed-in non-admin', plain_member())
        finally:
            browser.close()
    problems = check_backend_guards()
    assert not errors, errors
    assert not problems, problems
    print('browser_admin: OK')


if __name__ == '__main__':
    main()
