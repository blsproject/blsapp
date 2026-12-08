"""Automated accessibility sweep over signed-in surfaces.

Members: a live account (sign_up, Neon Auth) on the catalog, queue, and Account dialog.
Admins: the mocked admin console from browser_admin.py (no real account or data is written),
checked on every tab. Critical and serious axe violations fail the run.

Run against the dev server: uv run python tests/browser_a11y_signed_in.py
"""
import os
import re

from browser_admin import FakeApi, admin_member, new_page
from playwright.sync_api import expect, sync_playwright
from ui_helpers import check_a11y, sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
ADD_3001 = re.compile(r'^Add Brick 2 ?[×x] ?4 3001 to labels$')
ADMIN_TABS = ['Members', 'Catalog', 'Categories', 'Features', 'Activity']


def close(page):
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)


def settle(page):
    """Wait for thumbnails still fetching their artwork; their placeholder text is not a final state."""
    expect(page.get_by_text('Loading Artwork')).to_have_count(0, timeout=60000)


def member_sweep(browser, errors):
    context = browser.new_context(viewport={'width': 1440, 'height': 1000})
    page = context.new_page()
    page.on('pageerror', lambda e: errors.append(f'member pageerror: {e}'))
    page.goto(URL)
    page.evaluate('localStorage.clear()')
    page.reload()
    sign_up(page)
    expect(page.get_by_role('textbox', name='Search Parts')).to_be_visible(timeout=60000)
    expect(page.get_by_role('combobox', name=re.compile('Part Category'))).to_have_value('__starter__', timeout=60000)
    settle(page)
    check_a11y(page, 'member home')

    page.get_by_role('textbox', name='Search Parts').fill('3001')
    page.get_by_role('button', name=ADD_3001).click()
    page.mouse.move(0, 0)
    page.wait_for_timeout(400)
    settle(page)
    check_a11y(page, 'member with a part queued')

    page.locator('header button[aria-label^="Account "]').click()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.wait_for_timeout(600)
    settle(page)
    check_a11y(page, 'member account dialog')
    close(page)

    page.get_by_role('button', name='Interface & Accessibility Settings').first.click()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.wait_for_timeout(600)
    settle(page)
    check_a11y(page, 'member interface settings')
    close(page)

    page.get_by_role('button', name='Print Preview', exact=True).first.click()
    expect(page.get_by_role('dialog', name='Print Preview')).to_be_visible(timeout=30000)
    page.wait_for_timeout(600)
    settle(page)
    check_a11y(page, 'member print preview')
    close(page)
    context.close()


def admin_sweep(browser, errors):
    api = FakeApi(admin_member())
    context, page = new_page(browser, api, errors)
    page.goto(URL)
    expect(page.get_by_role('button', name='Admin', exact=True)).to_be_visible(timeout=30000)
    page.get_by_role('button', name='Admin', exact=True).click()
    tablist = page.get_by_role('tablist', name='Admin sections')
    expect(tablist).to_be_visible()
    page.wait_for_timeout(400)
    for tab in ADMIN_TABS:
        page.get_by_role('tab', name=tab, exact=True).click()
        page.wait_for_timeout(400)
        settle(page)
        check_a11y(page, f'admin: {tab}')

    # Catalog states: quick filters, a bulk selection, and the part editor.
    page.get_by_role('tab', name='Catalog', exact=True).click()
    settle(page)
    expect(page.get_by_role('radiogroup', name='Quick filter', exact=True)).to_be_visible()
    parts = page.get_by_role('list', name='Parts', exact=True)
    parts.get_by_role('checkbox', name='Select 3001').check()
    expect(page.get_by_role('group', name='Bulk actions')).to_contain_text('1 selected')
    check_a11y(page, 'admin: catalog with bulk selection')
    parts.get_by_role('listitem').filter(has_text='3001 · Bricks').get_by_role('button').first.click()
    expect(page.get_by_role('form', name='Edit 3001')).to_be_visible()
    settle(page)
    check_a11y(page, 'admin: part editor')
    context.close()


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        member_sweep(browser, errors)
        admin_sweep(browser, errors)
        browser.close()
    assert not errors, f'page errors: {errors}'
    print('browser_a11y_signed_in: OK')


if __name__ == '__main__':
    main()
