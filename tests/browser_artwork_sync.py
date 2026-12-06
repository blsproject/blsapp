"""Live two-device check of member artwork sync (real Neon Auth, Postgres and bucket).

Run against the dev server: uv run python tests/browser_artwork_sync.py
Device A uploads, device B (same account, empty localStorage) receives it,
device B deletes it, device A drops it on the next sync. Leaves no artwork behind.
"""
import os
import re

from browser_support_upload import SVG, png
from playwright.sync_api import expect, sync_playwright
from ui_helpers import sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
STATUS = '[data-testid="artwork-sync-status"]'
TILE = 'Add sync logo (uploaded artwork) to labels'


def main():
    # Real bucket + Neon round trips: page.set_default_timeout doesn't cover expect().
    expect.set_options(timeout=20000)
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        a_ctx = browser.new_context(viewport={'width': 1440, 'height': 1000})
        a = a_ctx.new_page()
        a.set_default_timeout(20000)
        a.on('pageerror', lambda e: errors.append(f'A: {e}'))
        a.goto(URL)
        a.evaluate('localStorage.clear()')
        a.reload()
        sign_up(a)
        status_a = a.locator(STATUS)
        expect(status_a).to_contain_text('Synced to your account: 0 of 30 pieces')

        upload = a.locator('[data-testid="artwork-upload-input"]')
        upload.set_input_files({'name': 'sync_logo.png', 'mimeType': 'image/png', 'buffer': png(200, 120)})
        expect(a.get_by_role('button', name=TILE)).to_be_visible()
        upload.set_input_files({'name': 'shapes.svg', 'mimeType': 'image/svg+xml', 'buffer': SVG})
        expect(status_a).to_contain_text('2 of 30 pieces')
        expect(status_a).to_contain_text('of 5 MB')

        # Device B: same session cookie, empty localStorage.
        b_ctx = browser.new_context(viewport={'width': 1440, 'height': 1000},
                                    storage_state={'cookies': a_ctx.cookies(), 'origins': []})
        b = b_ctx.new_page()
        b.set_default_timeout(20000)
        b.on('pageerror', lambda e: errors.append(f'B: {e}'))
        b.goto(URL)
        expect(b.get_by_role('button', name=TILE)).to_be_visible()
        expect(b.get_by_role('button', name='Add shapes (uploaded artwork) to labels')).to_be_visible()
        expect(b.locator(STATUS)).to_contain_text('2 of 30 pieces')
        lib = b.evaluate("JSON.parse(localStorage.getItem('brick-label-studio.custom-artwork.v1'))")
        assert len(lib) == 2, lib
        assert all(x['print'].startswith('data:image/jpeg') for x in lib), [x['print'][:30] for x in lib]
        svg = next(x for x in lib if x['name'] == 'shapes')
        assert svg['src'].startswith('data:image/svg+xml'), svg['src'][:40]

        # Device B deletes one piece; device A drops it on its next sync. The label queue
        # syncs too, so deleting asks to remove its labels: accept.
        b.once('dialog', lambda d: d.accept())
        b.get_by_role('button', name='Delete uploaded artwork sync logo').click()
        expect(b.get_by_role('button', name=TILE)).to_have_count(0)
        expect(b.locator(STATUS)).to_contain_text('1 of 30 pieces')
        a.reload()
        expect(a.get_by_role('button', name=TILE)).to_have_count(0)
        expect(a.locator(STATUS)).to_contain_text('1 of 30 pieces')

        # Clean up the remaining piece so the bucket is left as it was.
        a.once('dialog', lambda d: d.accept())
        a.get_by_role('button', name='Delete uploaded artwork shapes').click()
        expect(a.locator(STATUS)).to_contain_text(re.compile(r'0 of 30 pieces'))
        browser.close()
    assert not errors, errors
    print('browser_artwork_sync: OK')


if __name__ == '__main__':
    main()
