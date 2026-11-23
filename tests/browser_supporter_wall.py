"""Supporter Wall: About page support actions, responsive layout, modal dismissal, focus restore and focus trap."""
import os
from playwright.sync_api import expect, sync_playwright

BASE = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
DONATE_URL = 'https://buymeacoffee.com/bricklabelstudio'
WALL_IMG = '#supporter-wall-body img'
ANIMATION_MS = 600
WIDTHS = [1440, 375, 320]


def settle(page):
    # Dialogs animate in (fade / slide / zoom ~200ms); wait past that before measuring geometry.
    page.wait_for_timeout(ANIMATION_MS)


def wall_dialog(page):
    return page.get_by_role('dialog', name='Supporter Wall', exact=True)


def donate_dialog(page):
    return page.get_by_role('dialog', name='Help Support Brick Label Studio', exact=True)


def no_horizontal_overflow(page, label):
    overflow = page.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
    assert overflow <= 0, f'{label}: horizontal overflow of {overflow}px'


def active_text(page):
    return page.evaluate('() => (document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.textContent || "").trim()) || ""')


def test_about_wall_at_width(browser, width, errors):
    page = browser.new_page(viewport={'width': width, 'height': 900})
    page.on('pageerror', lambda e: errors.append(f'{width}px: {e}'))
    page.goto(BASE + '/about')
    expect(page.get_by_role('heading', level=1)).to_have_text('About This Project')

    # Donation link present in About support section.
    tip_links = page.locator(f'a[href="{DONATE_URL}"]')
    assert tip_links.count() >= 1, 'no buymeacoffee link on /about'
    expect(page.get_by_role('link', name='Studio Tip Jar (opens in a new tab)')).to_have_attribute('href', DONATE_URL)

    # About artwork loads.
    about_art = page.locator('img[alt="Illustration supporting the Studio Tip Jar"]')
    about_art.scroll_into_view_if_needed()
    assert about_art.evaluate('e => e.complete && e.naturalWidth > 0'), f'{width}px: about artwork failed to load'
    no_horizontal_overflow(page, f'{width}px /about')

    trigger = page.get_by_role('button', name='Supporter Wall', exact=True)
    trigger.scroll_into_view_if_needed()
    trigger.click()
    dialog = wall_dialog(page)
    expect(dialog).to_be_visible()
    settle(page)

    # Portalled directly under body (fixed overlay is a direct child of body).
    assert dialog.evaluate('e => e.parentElement.parentElement === document.body'), f'{width}px: wall not portalled to body'
    expect(dialog.get_by_role('heading', name='Supporter Wall', exact=True)).to_be_visible()

    img = page.locator(WALL_IMG)
    expect(img).to_be_visible()
    dims = img.evaluate('e => ({ complete: e.complete, w: e.naturalWidth, h: e.naturalHeight, src: e.getAttribute("src") })')
    assert dims['complete'] and dims['w'] == 372 and dims['h'] == 413, f'{width}px: wall artwork dims {dims}'
    assert dims['src'] == '/bls-thank-you-supporters.png', dims

    # Right aligned: image right edge sits at the body's content right edge, and stays inside the viewport.
    geo = img.evaluate('''e => {
        const b = e.parentElement.getBoundingClientRect(), r = e.getBoundingClientRect();
        return { bodyRight: b.right, imgRight: r.right, imgLeft: r.left, vw: document.documentElement.clientWidth, floatRight: getComputedStyle(e).float === 'right' };
    }''')
    assert geo['floatRight'], f'{width}px: wall image not float right'
    assert abs(geo['imgRight'] - geo['bodyRight']) <= 1, f'{width}px: image not right aligned {geo}'
    assert geo['imgLeft'] >= 0 and geo['imgRight'] <= geo['vw'], f'{width}px: image outside viewport {geo}'

    body = page.locator('#supporter-wall-body')
    expect(body).to_contain_text('Coming soon')
    expect(body).to_contain_text('Make a contribution to see your name and city here.')
    expect(dialog.get_by_role('link', name='Studio Tip Jar (opens in a new tab)')).to_have_attribute('href', DONATE_URL)
    no_horizontal_overflow(page, f'{width}px wall open')

    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    assert active_text(page) == 'Supporter Wall', f'{width}px: focus not restored to trigger, got {active_text(page)!r}'
    page.close()
    print(f'PASS: /about {width}px wall, artwork, link, overflow, Escape, focus restore')


def test_focus_trap(browser, errors):
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.on('pageerror', lambda e: errors.append(f'trap: {e}'))
    page.goto(BASE + '/about')
    page.get_by_role('button', name='Supporter Wall', exact=True).click()
    dialog = wall_dialog(page)
    expect(dialog).to_be_visible()
    settle(page)

    focusables = ['Close', 'Studio Tip Jar (opens in a new tab)']
    assert active_text(page) == 'Close', f'initial focus {active_text(page)!r}'
    seen = []
    # Forward cycle: Close -> Tip Jar -> Close (wrap) ... stays inside dialog.
    for _ in range(6):
        page.keyboard.press('Tab')
        seen.append(active_text(page))
        inside = dialog.evaluate('d => d.contains(document.activeElement)')
        assert inside, f'focus escaped dialog on Tab: {seen}'
    assert seen == [focusables[1], focusables[0]] * 3, f'forward cycle {seen}'

    # Reverse: from Close, Shift+Tab wraps to last focusable.
    page.keyboard.press('Shift+Tab')
    assert active_text(page) == focusables[1], f'Shift+Tab wrap got {active_text(page)!r}'
    assert dialog.evaluate('d => d.contains(document.activeElement)')

    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    print('PASS: wall focus trap cycles Tab/Shift+Tab inside dialog')
    page.close()


def test_nested_escape(browser, errors):
    page = browser.new_page(viewport={'width': 1440, 'height': 900})
    page.on('pageerror', lambda e: errors.append(f'nested: {e}'))
    page.goto(BASE + '/')
    donate_trigger = page.get_by_role('button', name='Donate', exact=True)
    donate_trigger.click()
    donate = donate_dialog(page)
    expect(donate).to_be_visible()
    settle(page)

    # Wall opened from inside Donate dialog.
    donate.get_by_role('button', name='Supporter Wall', exact=True).click()
    wall = wall_dialog(page)
    expect(wall).to_be_visible()
    settle(page)
    assert page.locator('[role="dialog"][aria-modal="true"]').count() == 2, 'expected two stacked dialogs'

    page.keyboard.press('Escape')
    expect(wall).to_have_count(0)
    expect(donate).to_be_visible()
    settle(page)
    assert page.locator('[role="dialog"][aria-modal="true"]').count() == 1, 'Donate should remain open after wall Escape'
    assert active_text(page) == 'Supporter Wall', f'focus after wall close: {active_text(page)!r}'

    page.keyboard.press('Escape')
    expect(donate).to_have_count(0)
    assert active_text(page) == 'Donate', f'focus after Donate close: {active_text(page)!r}'
    page.close()
    print('PASS: nested Escape closes only the wall, then Donate; focus restored at each level')


def main():
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        for width in WIDTHS:
            test_about_wall_at_width(browser, width, errors)
        test_focus_trap(browser, errors)
        test_nested_escape(browser, errors)
        browser.close()
    assert not errors, f'page errors: {errors}'
    print('PASS: Supporter Wall browser checks')


if __name__ == '__main__':
    main()
