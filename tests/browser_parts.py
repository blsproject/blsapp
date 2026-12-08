"""Recent parts for guests: added parts appear in Recent once, newest first, and survive a reload.

Run against the dev server: uv run python tests/browser_parts.py
Members (favorites, synced recents) are covered by tests/test_account_parts.py and
tests/parts-prefs.test.mts; this browser check covers the guest path only.
"""
import json
import os
import re

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
ADD_3001 = re.compile(r'^Add Brick 2 ?[×x] ?4 \(3001\) to labels$')
RECENTS_KEY = 'brick-label-studio.recents.v1'


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        auto_dismiss_thanks(page)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        page.evaluate('localStorage.clear()')
        page.reload()

        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name=ADD_3001).click()

        # The strip is shown when not searching.
        page.get_by_role('textbox', name='Search Parts').fill('')
        recent = page.get_by_role('region', name='Recent')
        expect(recent).to_be_visible()
        expect(recent.get_by_role('button', name=ADD_3001)).to_have_count(1)

        # Adding the same part again does not duplicate it.
        page.get_by_role('button', name=ADD_3001).first.click()
        expect(recent.get_by_role('button', name=ADD_3001)).to_have_count(1)

        stored = json.loads(page.evaluate(f'localStorage.getItem("{RECENTS_KEY}")') or '[]')
        assert stored == ['3001'], f'unexpected stored recents: {stored}'

        # Survives a reload, and is not shown while searching.
        page.reload()
        expect(page.get_by_role('region', name='Recent')).to_be_visible()
        page.get_by_role('textbox', name='Search Parts').fill('3001')
        expect(page.get_by_role('region', name='Recent')).to_have_count(0)

        # No favorites for guests.
        page.get_by_role('textbox', name='Search Parts').fill('')
        expect(page.get_by_role('region', name='Favorites')).to_have_count(0)
        expect(page.get_by_role('button', name=re.compile(r'^Favorite '))).to_have_count(0)

        browser.close()
    assert not errors, f'page errors: {errors}'
    print('browser_parts: OK')


if __name__ == '__main__':
    main()
