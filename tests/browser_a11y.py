"""Automated accessibility sweep over the main guest surfaces.

Runs axe (WCAG 2.x A/AA) on the page and each header dialog. Critical and serious
violations fail the run; lower impacts are printed.

Run against the dev server: uv run python tests/browser_a11y.py
"""
import os
import re

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks, check_a11y

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
ADD_3001 = re.compile(r'^Add Brick 2 ?[×x] ?4 3001 to labels$')


def close(page):
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)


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
        expect(page.get_by_role('textbox', name='Search Parts')).to_be_visible()
        check_a11y(page, 'guest home')

        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name=ADD_3001).click()
        page.mouse.move(0, 0)  # pointer off the card so hover colour transitions settle
        page.wait_for_timeout(400)
        check_a11y(page, 'guest with a part queued')

        page.get_by_role('textbox', name='Search Parts').fill('')
        page.mouse.move(0, 0)
        page.wait_for_timeout(400)
        check_a11y(page, 'guest recent parts')

        for label, trigger in [
            ('stats', page.get_by_role('button', name='Stats', exact=True).first),
            ('donate', page.get_by_role('button', name='Donate', exact=True).first),
            ('interface settings', page.get_by_role('button', name='Interface & Accessibility Settings').first),
        ]:
            trigger.click()
            expect(page.get_by_role('dialog')).to_be_visible()
            page.wait_for_timeout(600)  # modal entrance animation
            check_a11y(page, f'dialog: {label}')
            close(page)

        page.get_by_role('button', name='Print Preview', exact=True).first.click()
        expect(page.get_by_role('dialog')).to_be_visible()
        page.wait_for_timeout(600)
        check_a11y(page, 'print preview')
        close(page)

        # About is an embedded page in the catalog area, not a dialog: check it last.
        page.get_by_role('button', name='About', exact=True).first.click()
        page.wait_for_timeout(600)
        check_a11y(page, 'about page')

        browser.close()
    assert not errors, f'page errors: {errors}'
    print('browser_a11y: OK')


if __name__ == '__main__':
    main()
