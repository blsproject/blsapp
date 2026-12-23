"""Browser caching of /api/catalog: brotli on first load, If-None-Match revalidation on reload.

Run against the dev server (Vite port): APP_PORT=3016 uv run python tests/browser_catalog_cache.py
Signs up a throwaway member (Neon Auth trusts http://localhost only).
"""
import os
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright
from ui_helpers import sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"


def catalog_requests(page):
    seen = []

    def record(response):
        if urlparse(response.url).path == '/api/catalog':
            seen.append({
                'status': response.status,
                'sent': response.request.all_headers().get('if-none-match'),
                'encoding': response.all_headers().get('content-encoding'),
                'etag': response.all_headers().get('etag'),
                'cache': response.all_headers().get('cache-control'),
            })

    page.on('response', record)
    return seen


def catalog_grid(page):
    # Renders once the catalog has loaded; the status line no longer names the starter set.
    return page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first


def reload_and_expect(page, seen, locator):
    before = len(seen)
    page.reload()
    expect(locator).to_be_attached(timeout=60000)
    # The grid can attach before the catalog request is recorded; wait for the request itself.
    for _ in range(300):
        if len(seen) > before:
            break
        page.wait_for_timeout(100)
    page.wait_for_timeout(300)
    return seen[before:]


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        seen = catalog_requests(page)

        # Guest: compressed on first load, revalidated (not re-downloaded) on reload.
        page.goto(URL)
        expect(catalog_grid(page)).to_be_visible(timeout=30000)
        page.wait_for_timeout(300)
        first = seen[-1]
        assert first['status'] == 200 and first['encoding'] == 'br', first
        assert first['cache'] == 'private, no-cache', first
        assert first['etag'].startswith('W/"guest-'), first
        again = reload_and_expect(page, seen, catalog_grid(page))
        assert again and again[-1]['sent'] == first['etag'], again

        # Member: the guest copy must not satisfy the member request. Members open on the starter set.
        sign_up(page)
        expect(catalog_grid(page)).to_be_attached(timeout=60000)
        page.wait_for_timeout(300)
        member = seen[-1]
        assert member['status'] == 200 and member['etag'].startswith('W/"member-'), member
        assert member['encoding'] == 'br', member
        again = reload_and_expect(page, seen, catalog_grid(page))
        assert again[-1]['sent'] == member['etag'], again

        assert not errors, errors
        browser.close()
    print('catalog cache: OK')


if __name__ == '__main__':
    main()
