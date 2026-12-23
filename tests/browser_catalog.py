"""Run against the dev server: uv run python tests/browser_catalog.py.

Full-catalog expectations need a signed-in member, so the run signs in first on
http://localhost (Neon Auth only trusts localhost). Set BLS_TEST_EMAIL and
BLS_TEST_PASSWORD to sign in to an existing account; without them the
browser_accounts identity is created once per run.
"""
import os
import re
from pathlib import Path

from browser_accounts import sign_in
from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks, select_profile

ROOT = Path(__file__).resolve().parents[1]
# Root of each mounted catalog card: rows are [data-index] children of the grid.
CARD_SEL = '[data-testid="catalog-grid"] > div[data-index] > div > *'


def main():
    errors = []
    email = os.environ.get('BLS_TEST_EMAIL')
    password = os.environ.get('BLS_TEST_PASSWORD')
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        auto_dismiss_thanks(page)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f"http://localhost:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        expect(page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first).to_be_visible()
        expect(page.get_by_text('Sign in for a larger catalog of over 20,000 parts')).to_be_visible()
        # Guests only have starter parts, so the extra option would just repeat "All Categories".
        expect(page.get_by_label('Part category').locator('option[value="__starter__"]')).to_have_count(0)
        expect(page.get_by_label('Part category')).to_have_value('All')
        guest = page.request.get(f"http://localhost:{os.environ.get('APP_PORT', '3001')}/api/catalog")
        guest_payload = guest.json()
        assert guest_payload['count'] == len(guest_payload['parts']) == 178
        assert {'2357', '3068b'} <= {part['id'] for part in guest_payload['parts']}
        if email and password:
            sign_in(page, email=email, password=password)
        else:
            sign_in(page, create=True)
        # The account is a full view in place of the catalog; close it to reach the catalog.
        account = page.get_by_role('region', name='Account', exact=True)
        account.get_by_role('button', name='Back to Label Studio', exact=True).click()
        expect(account).to_have_count(0)
        select_profile(page, 'a4')
        # Members open on the starter set; the full catalog loads lazily on search or a non-starter category.
        expect(page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first).to_be_attached(timeout=60000)
        expect(page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first).to_be_visible(timeout=60000)
        expect(page.get_by_role('checkbox', name='Only Show Parts with Artwork')).to_be_checked()
        # Members start on the starter parts, then widen to every category.
        # The value flips to the starter option only once the member catalog has loaded.
        category = page.get_by_label('Part category')
        expect(category).to_have_value('__starter__', timeout=60000)
        assert category.locator('option').count() > 60
        expect(category.locator('option:checked')).to_have_text('Essential Parts (178)')
        expect(page.get_by_text('178 parts in Essential Parts')).to_be_visible()
        # Continuous grid: only a window of rows is mounted, never the whole list.
        expect(page.get_by_role('navigation', name='Catalog pages')).to_have_count(0)
        expect(page.get_by_role('button', name=re.compile(r'^Add First'))).to_have_count(0)
        mounted = page.locator(CARD_SEL).count()
        assert 1 <= mounted <= 120, f'Starter grid mounted {mounted} cards'
        # A search outside the starter parts offers a one-click widen to every category.
        page.get_by_role('textbox', name='Search parts').fill('0901')
        page.get_by_role('button', name='Search All Categories').click()
        expect(category).to_have_value('All')
        expect(page.get_by_role('button', name=re.compile(r'0901 to labels$')).first).to_be_visible(timeout=30000)
        expect(page.get_by_role('status').filter(has_text='Rebrickable + LDraw')).to_be_attached(timeout=60000)
        page.get_by_role('button', name='Clear Search').click()
        category.select_option('All')
        # Scroll far down the full catalog: the mounted window moves, the DOM stays bounded.
        expect(page.get_by_text(re.compile(r'[\d,]{5,} parts$'))).to_be_visible(timeout=30000)
        top_name = page.locator(CARD_SEL).first.inner_text()
        page.evaluate('window.scrollTo(0, document.body.scrollHeight * 0.6)')
        expect(page.locator(CARD_SEL).first).not_to_have_text(top_name, timeout=15000)
        mounted = page.locator(CARD_SEL).count()
        assert 1 <= mounted <= 120, f'Full grid mounted {mounted} cards after scroll'
        # A part deep in the list is reachable and queues like any other.
        deep = page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first
        deep.wait_for()
        deep_label = deep.get_attribute('aria-label') or ''
        deep_base = re.split(r' \(| to labels', deep_label)[0]  # "Add <name> <id>"
        # Click by the exact name read above: the grid is virtualized, so a lazy locator can resolve to another card.
        page.get_by_role('button', name=deep_label, exact=True).click()
        expect(page.get_by_role('button', name=re.compile('^' + re.escape(deep_base) + r' 1 queued'))).to_be_visible(timeout=15000)
        page.evaluate('window.scrollTo(0, 0)')
        search = page.get_by_role('textbox', name='Search parts')
        search.fill('3001')
        add = page.get_by_role('button', name='Add Brick 2 x 4 3001 to labels', exact=True)
        expect(add).to_be_visible(timeout=30000)
        add.click()
        page.wait_for_timeout(2000)
        with page.expect_download(timeout=60000) as download:
            page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
        downloaded = download.value
        content = Path(downloaded.path()).read_bytes()
        assert content.startswith(b'%PDF-1.4'), 'Invalid PDF'
        assert b'LDraw.org' in content, 'Missing geometry attribution'
        assert b'NaN' not in content, 'Invalid geometry in PDF'
        assert len(content) > 10000, 'Expected full vector geometry'
        search.fill('003381')
        unmatched = page.get_by_role('button', name=re.compile(r'^Add Sticker Sheet for Set 663-1 003381 .*to labels$'))
        expect(unmatched).not_to_be_visible()
        page.get_by_role('checkbox', name='Only Show Parts with Artwork').uncheck()
        expect(unmatched).to_be_visible(timeout=30000)
        expect(unmatched).to_contain_text('Text-Only Label Available')
        page.get_by_role('checkbox', name='Only Show Parts with Artwork').check()
        expect(unmatched).not_to_be_visible()
        page.get_by_role('checkbox', name='Only Show Parts with Artwork').uncheck()
        unmatched.click()
        page.get_by_role('switch', name='Artwork', exact=True).filter(visible=True).first.click()
        with page.expect_download(timeout=60000):
            page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile horizontal overflow'
        page.get_by_role('button', name=re.compile(r'^Account .*: ')).click()
        page.get_by_role('dialog').get_by_role('button', name='Sign Out', exact=True).click()
        expect(page.get_by_role('button', name='Sign In', exact=True)).to_be_visible(timeout=15000)
        expect(page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first).to_be_visible()
        search.fill('003381')
        expect(unmatched).not_to_be_visible()
        assert page.request.get(f"http://localhost:{os.environ.get('APP_PORT', '3001')}/api/drawings/0901").status == 401
        assert not errors, errors
        print(f'Browser passed: full Rebrickable catalog, virtual scroll (bounded DOM), search, vector-only filter, queue, vector PDF ({len(content)} bytes), unmatched text-only PDF, mobile, no runtime errors')
        browser.close()


if __name__ == '__main__':
    main()
