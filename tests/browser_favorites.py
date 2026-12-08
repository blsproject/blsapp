"""Favorites page for members: star a part, open Favorites from the header, add all to labels.

Uses a live member account (sign_up, Neon Auth). Run against the dev server:
uv run python tests/browser_favorites.py
"""
import os
import re

from playwright.sync_api import expect, sync_playwright
from ui_helpers import check_a11y, sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
STAR_3001 = re.compile(r'^Favorite Brick 2 ?[×x] ?4 \(3001\)$')
ADD_3001 = re.compile(r'^Add Brick 2 ?[×x] ?4 3001( \d+ queued)?( \(No Artwork Text-Only Label Available\))? to labels$')


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        context = browser.new_context(viewport={'width': 1440, 'height': 1000})
        page = context.new_page()
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        page.evaluate('localStorage.clear()')
        page.reload()
        sign_up(page)
        expect(page.get_by_role('combobox', name=re.compile('Part Category'))).to_have_value('__starter__', timeout=60000)

        # Star 3001 in the catalog; the header Favorites button appears for members.
        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name=STAR_3001).click()
        expect(page.get_by_role('button', name=re.compile(r'^Unfavorite Brick 2 ?[×x] ?4 \(3001\)$'))).to_have_count(1)

        # Open the Favorites page: it lists the starred part with the catalog card markup.
        page.get_by_role('button', name='Favorites', exact=True).click()
        expect(page.get_by_role('heading', name='Favorites', exact=True)).to_be_focused()
        favorites = page.get_by_role('region', name='Favorites')
        expect(favorites.get_by_role('button', name=ADD_3001)).to_have_count(1)
        page.wait_for_timeout(400)
        check_a11y(page, 'member favorites page')

        # Search narrows the grid; the action then covers only the matches.
        search = page.get_by_role('searchbox', name='Search Favorites')
        search.fill('zzz-no-such-part')
        expect(page.get_by_text('No favorites match', exact=False)).to_be_visible()
        expect(page.get_by_role('button', name=re.compile(r'^Add Shown to Labels'))).to_have_count(0)
        search.fill('3001')
        expect(favorites.get_by_role('button', name=ADD_3001)).to_have_count(1)
        expect(page.get_by_role('button', name='Add Shown to Labels (1)', exact=True)).to_be_visible()
        search.fill('')
        expect(page.get_by_role('button', name='Add All to Labels (1)', exact=True)).to_be_visible()

        # Add all to labels queues it and returns to the catalog.
        page.get_by_role('button', name='Add All to Labels (1)', exact=True).click()
        page.get_by_role('button', name='Back to Parts Catalog', exact=True).click()
        expect(page.get_by_role('button', name=re.compile(r'^Add Brick 2 ?[×x] ?4 3001 1 queued'))).to_have_count(1)

        # Unstarring from the Favorites page leaves the empty state.
        page.get_by_role('button', name='Favorites', exact=True).click()
        page.get_by_role('button', name=re.compile(r'^Unfavorite Brick 2 ?[×x] ?4 \(3001\)$')).click()
        expect(page.get_by_text('No favorites yet.', exact=True)).to_be_visible()
        expect(page.get_by_role('button', name='Add All to Labels (0)', exact=True)).to_have_count(0)
        page.wait_for_timeout(400)
        check_a11y(page, 'member favorites empty')

        browser.close()
    assert not errors, f'page errors: {errors}'
    print('browser_favorites: OK')


if __name__ == '__main__':
    main()
