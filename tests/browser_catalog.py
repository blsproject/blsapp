"""Run against the dev server: uv run python tests/browser_catalog.py."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        page.get_by_label('Export Layout', exact=True).select_option('a4')
        expect(page.get_by_role('status')).to_contain_text('Rebrickable + LDraw', timeout=60000)
        assert page.get_by_label('Part category').locator('option').count() > 60
        expect(page.get_by_role('button', name='Next', exact=True)).to_be_enabled()
        page.get_by_role('button', name='Next', exact=True).click()
        expect(page.get_by_role('navigation', name='Catalog pages')).to_contain_text('Page 2 of')
        search = page.get_by_role('textbox', name='Search parts')
        search.fill('3001')
        add = page.get_by_role('button', name='Add Brick 2 x 4 (3001) to labels', exact=True)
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
        unmatched = page.get_by_role('button', name='Add Sticker Sheet for Set 663-1 (003381) to labels', exact=True)
        expect(unmatched).to_be_visible(timeout=30000)
        expect(unmatched).to_contain_text('Text-Only Label Available')
        page.get_by_role('checkbox', name='Only parts with vector drawings').check()
        expect(unmatched).not_to_be_visible()
        page.get_by_role('checkbox', name='Only parts with vector drawings').uncheck()
        unmatched.click()
        page.get_by_role('switch', name='Part Drawing', exact=True).filter(visible=True).first.click()
        with page.expect_download(timeout=60000):
            page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile horizontal overflow'
        assert not errors, errors
        print(f'Browser passed: full Rebrickable catalog, pagination, search, vector-only filter, queue, vector PDF ({len(content)} bytes), unmatched text-only PDF, mobile, no runtime errors')
        browser.close()


if __name__ == '__main__':
    main()
