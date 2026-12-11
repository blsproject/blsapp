"""Playwright regression for the About-page stats banner and admin pencil editing.

Run against the dev server: uv run python tests/browser_stats_content.py

Every /api/* call is answered from in-memory fixtures (no real account or
database): no admin account exists in this environment, so the member is
mocked the same way browser_admin.py mocks it. The only live backend check
is the unauthenticated stats endpoint at the end.
"""
import json
import os
import re
import struct
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from playwright.sync_api import expect, sync_playwright

PORT = os.environ.get('APP_PORT', '3001')
BASE = f'http://localhost:{PORT}'


def admin_member():
    return {'id': 'mem-admin', 'email': 'admin@example.test', 'name': 'Test Admin',
            'admin': True, 'tier': 'supporter', 'emailVerified': True}


def one_by_one_png():
    def chunk(typ, data):
        return (struct.pack('>I', len(data)) + typ + data
                + struct.pack('>I', zlib.crc32(typ + data) & 0xffffffff))
    ihdr = struct.pack('>IIBBBBB', 1, 1, 8, 6, 0, 0, 0)
    idat = zlib.compress(b'\x00\xff\x00\x00\x00')
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', idat) + chunk(b'IEND', b'')


PNG = one_by_one_png()

STATS = {
    'week': {'window': 'week', 'labelsExported': 1284, 'exports': 96, 'members': 31, 'popularParts': [
        {'partId': '3001', 'name': 'Brick 2 x 4', 'cat': 'Brick', 'qty': 412, 'exports': 58},
        {'partId': '3003', 'name': 'Brick 2 x 2', 'cat': 'Brick', 'qty': 150, 'exports': 22},
    ]},
    'month': {'window': 'month', 'labelsExported': 5060, 'exports': 210, 'members': 64, 'popularParts': [
        {'partId': '3024', 'name': 'Plate 1 x 1', 'cat': 'Plate', 'qty': 900, 'exports': 121},
        {'partId': '3001', 'name': 'Brick 2 x 4', 'cat': 'Brick', 'qty': 640, 'exports': 77},
    ]},
    'year': {'window': 'year', 'labelsExported': 42_000, 'exports': 1_900, 'members': 300, 'popularParts': []},
}


class FakeApi:
    """Stateful /api stand-in covering account, catalog, stats and page content."""

    def __init__(self, member, stats_status=200):
        self.member = member
        self.stats_status = stats_status
        self.stats_windows = []
        self.overrides = {}
        self.content = {}            # (page, key) -> {'kind': 'text'|'image', 'value'|'image_key'}
        self.content_reads = []
        self.content_mutations = []
        self.image_uploads = []
        self.unexpected = []
        self.fail_text_put = False

    def expected_errors(self):
        """HTTP statuses the scenario deliberately triggers (see new_page console filter)."""
        expected = set()
        if self.member is None:
            expected.add(401)  # guest /api/account/me probe
        if self.stats_status != 200:
            expected.add(self.stats_status)  # banner error state
        return expected | {422}  # text-length validation test

    def install(self, context):
        context.route('**/api/**', self.handle)

    def handle(self, route):
        req = route.request
        url = urlparse(req.url)
        path = url.path
        body = None
        if req.post_data and 'json' in (req.headers.get('content-type') or ''):
            body = json.loads(req.post_data)

        if path == '/api/account/config':
            return self._send(route, 200, {'enabled': True})
        if path == '/api/account/me':
            if self.member is None:
                return self._send(route, 401, {'detail': 'Sign in required'})
            return self._send(route, 200, self.member)
        if path == '/api/account/state':
            if req.method == 'GET':
                return self._send(route, 200, {'settings': None, 'queue': None, 'updatedAt': None})
            return self._send(route, 200, {'ok': True, 'updatedAt': '2026-12-01T10:00:00.000Z'})
        if path == '/api/account/sets':
            return self._send(route, 200, [])
        if path == '/api/catalog':
            parts = [{'id': p, 'name': n, 'cat': 'Brick', 'drawingId': None}
                     for p, n in (('3001', 'Brick 2 x 4'), ('3003', 'Brick 2 x 2'), ('3024', 'Plate 1 x 1'))]
            return self._send(route, 200, {'source': 'mock', 'count': 3, 'drawingCount': 0, 'catalogCount': 3, 'parts': parts})
        if path == '/api/stats/exports':
            window = parse_qs(url.query).get('window', ['week'])[0]
            self.stats_windows.append(window)
            if self.stats_status != 200:
                return self._send(route, self.stats_status, {'detail': 'unavailable'})
            result = dict(STATS.get(window, STATS['week']))
            if window in self.overrides:
                result.update(self.overrides[window])
                result['edited'] = True
            return self._send(route, 200, result)
        if path == '/api/admin/stats/exports' and req.method == 'PUT':
            if not self.member or not self.member.get('admin'):
                return self._send(route, 403, {'detail': 'Admin access required'})
            self.overrides[body['window']] = {
                'labelsExported': body['labelsExported'], 'exports': body['exports'],
                'members': body['members'], 'popularParts': [
                    {**next((p for p in STATS[body['window']]['popularParts'] if p['partId'] == part['partId']), {}), **part}
                    for part in body['popularParts']],
            }
            return self._send(route, 200, {'ok': True})
        if path == '/api/admin/stats/exports' and req.method == 'DELETE':
            if not self.member or not self.member.get('admin'):
                return self._send(route, 403, {'detail': 'Admin access required'})
            self.overrides.clear()
            return self._send(route, 200, {'ok': 1, 'eventsDeleted': 3, 'partLinesDeleted': 4})
        if path.startswith('/api/admin/stats/exports/') and req.method == 'DELETE':
            if not self.member or not self.member.get('admin'):
                return self._send(route, 403, {'detail': 'Admin access required'})
            self.overrides.pop(path.rsplit('/', 1)[-1], None)
            return self._send(route, 200, {'ok': True})
        if path == '/api/account/parts' and req.method == 'GET':
            return self._send(route, 200, {'favorites': [], 'recents': []})
        if path == '/api/account/artwork' and req.method == 'GET':
            return self._send(route, 200, {'enabled': True, 'maxPieces': 30, 'maxBytes': 5_000_000,
                                           'usedBytes': 0, 'items': []})
        if path.startswith('/api/page-content/'):
            return self._public_content(route, req.method, path[len('/api/page-content/'):])
        if path.startswith('/api/admin/content'):
            return self._admin_content(route, req, path[len('/api/admin/content'):], body)

        self.unexpected.append(f'{req.method} {path}')
        return self._send(route, 404, {'detail': 'not mocked'})

    # -- public content ---------------------------------------------------------

    def _public_content(self, route, method, rest):
        if method != 'GET':
            return self._send(route, 405, {'detail': 'method not allowed'})
        parts = [p for p in rest.split('/') if p]
        if len(parts) == 1:
            self.content_reads.append(parts[0])
            items = [{'key': k, **v} for (page, k), v in self.content.items() if page == parts[0]]
            return self._send(route, 200, {'page': parts[0], 'items': items})
        if len(parts) == 2:
            # Overridden image bytes; the UI fetches these after an upload.
            return route.fulfill(status=200, content_type='image/png', body=PNG)
        return self._send(route, 404, {'detail': 'not mocked'})

    # -- admin content ----------------------------------------------------------

    def _admin_content(self, route, req, rest, body):
        if self.member is None:
            return self._send(route, 401, {'detail': 'Sign in required'})
        if not self.member.get('admin'):
            return self._send(route, 403, {'detail': 'Admin access required'})
        method = req.method
        parts = [p for p in rest.split('/') if p]
        page, key = unquote(parts[0]), unquote(parts[1])

        if method == 'GET':
            items = [{'key': k, **v} for (pg, k), v in self.content.items() if pg == page]
            return self._send(route, 200, {'page': page, 'items': items})
        if method == 'PUT' and len(parts) == 2:
            value = body['value']
            if len(value) > 600:
                return self._send(route, 422, {'detail': 'Text must be 600 characters or fewer'})
            if self.fail_text_put:
                return self._send(route, 500, {'detail': 'Database is unavailable.'})
            self.content[(page, key)] = {'kind': 'text', 'value': value}
            self.content_mutations.append(('text', f'{page}/{key}', value))
            return self._send(route, 200, {'page': page, 'key': key, 'kind': 'text', 'value': value})
        if method == 'PUT' and parts[-1] == 'image':
            ctype = req.headers.get('content-type', '')
            if not ctype.startswith('multipart/form-data'):
                return self._send(route, 400, {'detail': 'expected multipart upload'})
            # Extract the file part's bytes from the multipart body; its length
            # is asserted so a truncated or text-mangled upload fails here.
            buf = req.post_data_buffer or b''
            marker = b'\x89PNG\r\n\x1a\n'
            start = buf.find(marker)
            # The file part ends at its terminating CRLF boundary; PNG bytes run
            # from the magic to the part's closing \r\n--boundary marker.
            uploaded = b''
            if start >= 0:
                end = buf.find(b'\r\n------', start)
                uploaded = buf[start:end if end >= 0 else len(buf)]
            self.image_uploads.append((page, key, len(uploaded)))
            self.content[(page, key)] = {'kind': 'image', 'value': '', 'url': f'/api/page-content/{page}/{key}'}
            self.content_mutations.append(('image', f'{page}/{key}', len(uploaded)))
            return self._send(route, 200, {'page': page, 'key': key, 'kind': 'image',
                                           'url': f'/api/page-content/{page}/{key}'})
        if method == 'DELETE':
            self.content.pop((page, key), None)
            self.content_mutations.append(('reset', f'{page}/{key}', ''))
            return self._send(route, 200, {'page': page, 'key': key, 'reset': True})
        self.unexpected.append(f'{method} /api/admin/content{rest}')
        return self._send(route, 404, {'detail': 'not mocked'})

    def _send(self, route, status, payload):
        route.fulfill(status=status, content_type='application/json', body=json.dumps(payload))


def new_page(browser, api, errors, width=1440):
    context = browser.new_context(viewport={'width': width, 'height': 1000})
    api.install(context)
    page = context.new_page()
    page.set_default_timeout(15000)
    page.on('pageerror', lambda error: errors.append(f'pageerror: {error}'))

    # Error-path tests intentionally trigger 4xx/5xx responses; only record
    # failures with statuses the scenarios do not expect.
    expected = getattr(api, 'expected_errors', lambda: set())

    def on_console(msg):
        if msg.type != 'error':
            return
        match = re.search(r'status of (\d+)', msg.text)
        if match and int(match.group(1)) in expected():
            return
        errors.append(f'console.error: {msg.text}')

    page.on('console', on_console)
    return context, page


def open_stats(page):
    """Open the Stats popup; returns the export-statistics region inside it."""
    page.locator('header').get_by_role('button', name='Stats', exact=True).click()
    dialog = page.get_by_role('dialog', name='Labels Exported')
    expect(dialog).to_be_visible()
    banner = dialog.get_by_role('region', name='Export statistics')
    expect(banner).to_be_visible()
    return banner


def close_stats(page):
    """Dismiss the popup via its Close button (scoped to the dialog for strictness)."""
    page.get_by_role('dialog', name='Labels Exported').get_by_role('button', name='Close', exact=True).click()
    expect(page.get_by_role('dialog', name='Labels Exported')).to_have_count(0)


def run_admin_scenario(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    with page.expect_response(lambda r: r.url.endswith('/api/account/me')):
        page.goto(BASE)
    page.wait_for_load_state('networkidle')
    page.screenshot(path='.cache/stats-content-test/admin-before-about.png', full_page=False)

    banner = open_stats(page)

    # Window switching refetches per window and swaps copy + data.
    group = banner.get_by_role('radiogroup', name='Stats time range')
    expect(group.get_by_role('radio', name='This Week')).to_have_attribute('aria-checked', 'true')
    expect(banner.get_by_text('past 7 days')).to_be_visible()
    expect(banner.get_by_text('Brick 2 x 4')).to_be_visible()
    expect(banner.get_by_text('· 3001')).to_be_visible()
    group.get_by_role('radio', name='This Month').click()
    expect(group.get_by_role('radio', name='This Month')).to_have_attribute('aria-checked', 'true')
    expect(banner.get_by_text('past 30 days')).to_be_visible()
    expect(banner.get_by_text('Plate 1 x 1')).to_be_visible()
    assert 'month' in api.stats_windows, api.stats_windows

    # Editing is tied to a range; changing range discards the draft before another edit can start.
    group.get_by_role('radio', name='This Week').click()
    banner.get_by_role('button', name='Edit numbers').click()
    banner.get_by_label('Labels Exported (week)').fill('9999')
    group.get_by_role('radio', name='This Month').click()
    expect(banner.get_by_role('button', name='Edit numbers')).to_be_visible()
    expect(banner.get_by_role('button', name='Save numbers')).to_have_count(0)
    group.get_by_role('radio', name='This Week').click()
    banner.get_by_role('button', name='Edit numbers').click()
    banner.get_by_label('Labels Exported (week)').fill('4321')
    banner.get_by_label('Brick 2 x 4 3001 labels').fill('321')
    banner.get_by_label('Brick 2 x 4 3001 exports').fill('45')
    banner.get_by_role('button', name='Save numbers').click()
    expect(banner.get_by_text('Stats updated.')).to_be_visible()
    expect(banner.get_by_text('4,321')).to_be_visible()
    expect(banner.get_by_text('321 labels')).to_be_visible()
    assert api.overrides['week']['popularParts'][0]['exports'] == 45
    page.once('dialog', lambda confirm: confirm.accept())
    banner.get_by_role('button', name='Use live values').click()
    expect(banner.get_by_text('Live stats restored for this range.')).to_be_visible()
    page.once('dialog', lambda confirm: confirm.accept())
    banner.get_by_role('button', name='Reset all stats').click()
    expect(banner.get_by_text('All tracked stats were reset.')).to_be_visible()
    close_stats(page)

    # The stats region lives in the popup only; the About page no longer hosts it.
    page.locator('header').get_by_role('button', name='About', exact=True).click()
    expect(page.locator('#catalog-area').get_by_role('heading', name='About This Project', exact=True)).to_be_visible()
    assert page.get_by_role('region', name='Export statistics').count() == 0, 'stats banner on About page'

    # Admin pencils exist for text and images.
    intro_pencil = page.get_by_role('button', name='Edit intro text')
    expect(intro_pencil).to_be_visible()
    expect(page.get_by_role('button', name='Edit image: sortingPhoto')).to_be_visible()
    expect(page.get_by_role('button', name='Edit image: logo')).to_be_visible()

    # -- text edit: 422 error surfaces, then a successful save swaps the copy --
    intro_pencil.click()
    dialog = page.get_by_role('dialog', name=re.compile('Edit'))
    textarea = dialog.locator('textarea')
    textarea.fill('x' * 601)
    dialog.get_by_role('button', name='Save', exact=True).click()
    expect(dialog.get_by_role('alert')).to_contain_text('600 characters or fewer')
    textarea.fill('Edited by the test admin.')
    dialog.get_by_role('button', name='Save', exact=True).click()
    expect(dialog).to_have_count(0)
    expect(page.get_by_text('Edited by the test admin.')).to_be_visible()
    assert ('text', 'about/intro', 'Edited by the test admin.') in api.content_mutations

    # Restore puts the built-in rich copy back.
    page.get_by_role('button', name='Edit intro text').click()
    dialog = page.get_by_role('dialog', name=re.compile('Edit'))
    dialog.get_by_role('button', name='Restore original', exact=True).click()
    expect(dialog).to_have_count(0)
    expect(page.get_by_text('is a free, independent label generator', exact=False)).to_be_visible()

    # -- image edit: upload a PNG, the img swaps to the override URL, restore --
    photo = page.locator('img[alt="Sorting drawers for a LEGO parts collection"]')
    expect(photo).to_have_attribute('src', re.compile(r'bls-joe-sorting-bins\.png'))
    page.get_by_role('button', name='Edit image: sortingPhoto').click()
    dialog = page.get_by_role('dialog', name=re.compile('Replace'))
    # Dict-buffer form: a path-based set_input_files loses the bytes in this sandbox.
    dialog.locator('input[type="file"]').set_input_files(
        {'name': 'pixel.png', 'mimeType': 'image/png', 'buffer': PNG})
    dialog.get_by_role('button', name='Upload', exact=True).click()
    expect(dialog).to_have_count(0)
    expect(photo).to_have_attribute('src', re.compile(r'/api/page-content/about/sortingPhoto\?v='))
    assert ('about', 'sortingPhoto', len(PNG)) in api.image_uploads, api.image_uploads

    page.get_by_role('button', name='Edit image: sortingPhoto').click()
    dialog = page.get_by_role('dialog', name=re.compile('Replace'))
    dialog.get_by_role('button', name='Restore original', exact=True).click()
    expect(dialog).to_have_count(0)
    expect(photo).to_have_attribute('src', re.compile(r'bls-joe-sorting-bins\.png'))

    # -- header logo pencil: must open the editor, not follow the Home link ---
    page.get_by_role('button', name='Edit image: logo').click()
    dialog = page.get_by_role('dialog', name=re.compile('Replace'))
    expect(dialog).to_be_visible()
    assert page.url.startswith(BASE), f'logo pencil navigated away: {page.url}'
    dialog.get_by_role('button', name='Done', exact=True).click()
    expect(dialog).to_have_count(0)

    assert not api.unexpected, api.unexpected
    context.close()


def run_guest_scenario(browser, errors):
    api = FakeApi(None, stats_status=503)
    context, page = new_page(browser, api, errors)
    page.goto(BASE)
    page.wait_for_load_state('networkidle')

    banner = open_stats(page)

    # Guests still see the public banner (error state on a 503)…
    expect(banner.get_by_text('Usage stats are unavailable right now.')).to_be_visible()
    close_stats(page)
    # …the public overrides endpoint was read for them on the About page…
    page.locator('header').get_by_role('button', name='About', exact=True).click()
    expect(page.locator('#catalog-area').get_by_role('heading', name='About This Project', exact=True)).to_be_visible()
    assert 'about' in api.content_reads, api.content_reads
    assert page.get_by_role('button', name=re.compile('^Edit numbers')).count() == 0
    assert page.get_by_role('button', name='Reset all stats').count() == 0
    # …but no editing controls anywhere, including the header logo.
    assert page.get_by_role('button', name=re.compile('^Edit ')).count() == 0, 'guest sees pencils'
    expect(page.get_by_text('is a free, independent label generator', exact=False)).to_be_visible()

    assert not api.unexpected, api.unexpected
    context.close()


def http_status(path):
    try:
        with urllib.request.urlopen(BASE + path, timeout=10) as res:
            return res.status
    except urllib.error.HTTPError as e:
        return e.code
    except (urllib.error.URLError, ConnectionError, TimeoutError):
        return None


def check_live_backend():
    """The real endpoint must be public and shape-checked without any cookie."""
    status = http_status('/api/stats/exports?window=week')
    problems = []
    if status not in (200, 503):
        problems.append(f'GET /api/stats/exports returned {status}, expected 200 or 503')
    status = http_status('/api/admin/content/about')
    if status != 401:
        problems.append(f'GET /api/admin/content/about without auth returned {status}, expected 401')
    return problems


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'],
                                    executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        try:
            run_admin_scenario(browser, errors)
            run_guest_scenario(browser, errors)
        except Exception:
            snapshot = Path('.cache/stats-content-test/failure.png')
            snapshot.parent.mkdir(parents=True, exist_ok=True)
            print(f'errors so far: {errors}')
            import glob
            for shot in sorted(glob.glob('.cache/stats-content-test/*.png')):
                print(f'  shot: {shot}')
            raise
        finally:
            browser.close()
    problems = check_live_backend()
    assert not errors, errors
    assert not problems, problems
    print('browser_stats_content: OK')


if __name__ == '__main__':
    main()
