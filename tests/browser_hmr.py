"""Check App's reported module URL and Vite HMR without changing source content."""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page()
        errors = []
        navigations = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.on('console', lambda msg: errors.append(msg.text) if msg.type == 'error' else None)
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.wait_for_timeout(2000)
        page.on('framenavigated', lambda frame: navigations.append(frame.url) if frame == page.main_frame else None)
        result = page.evaluate("async () => typeof (await import('/src/App.tsx?t=1795063576557')).default")
        assert result == 'function'
        # Touch a generated index file: it must not cause full page reloads.
        os.utime(ROOT / '.cache/print-stock-build/index.html', None)
        page.wait_for_timeout(1000)
        assert not navigations, f'Generated build triggered navigation: {navigations}'
        # Request a real HMR update without altering the module's source.
        os.utime(ROOT / 'src/App.tsx', None)
        page.wait_for_timeout(2000)
        assert page.get_by_role('heading', name='Brick Label Studio').is_visible()
        assert not errors, errors
        print('PASS: exact App module import, generated-build watch exclusion, App hot reload, no console/runtime errors')
        browser.close()


if __name__ == '__main__':
    main()
