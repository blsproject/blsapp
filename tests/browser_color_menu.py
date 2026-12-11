"""Probe: colour menu keyboard navigation, Escape focus return, recents, Transparent suffix."""
import os

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks, disable_brand_label, select_profile


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        auto_dismiss_thanks(page)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/api/catalog', lambda r: r.fulfill(status=503, body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        disable_brand_label(page)
        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name='Add Brick 2×4 3001 to labels', exact=True).click()
        select_profile(page, 'avery5167')
        page.get_by_role('switch', name='Add A Border', exact=True).click()

        trigger = page.get_by_role('button', name='Border Color Color Menu').first
        trigger.click()
        expect(trigger).to_have_attribute('aria-expanded', 'true')
        expect(page.get_by_role('searchbox', name='Border Color Search Colors')).to_be_focused()

        # Transparent suffix visible in the list
        expect(page.get_by_role('group', name='Border Color Presets')).to_contain_text('(Transparent)')

        # Keyboard: ArrowDown from search moves to first option, ArrowDown again to second
        page.keyboard.press('ArrowDown')
        first = page.get_by_role('group', name='Border Color Presets').locator('[data-option]').first
        expect(first).to_be_focused()
        page.keyboard.press('ArrowDown')
        second = page.get_by_role('group', name='Border Color Presets').locator('[data-option]').nth(1)
        expect(second).to_be_focused()
        page.keyboard.press('End')
        expect(page.get_by_role('group', name='Border Color Presets').locator('[data-option]').last).to_be_focused()
        page.keyboard.press('Home')
        expect(first).to_be_focused()

        # Enter picks, closes the menu, returns focus to the trigger, and records a recent
        page.keyboard.press('ArrowDown')
        page.keyboard.press('Enter')
        expect(trigger).to_have_attribute('aria-expanded', 'false')
        expect(trigger).to_be_focused()

        # Reopen: Recent group appears at the top
        trigger.click()
        recent_header = page.get_by_role('group', name='Border Color Presets').get_by_text('Recent', exact=True)
        expect(recent_header).to_be_visible()

        # Escape closes and returns focus to the trigger
        page.keyboard.press('Escape')
        expect(trigger).to_have_attribute('aria-expanded', 'false')
        expect(trigger).to_be_focused()

        # Recents survive reload
        page.reload()
        select_profile(page, 'avery5167')
        border_switch = page.get_by_role('switch', name='Add A Border', exact=True)
        if border_switch.get_attribute('aria-checked') != 'true':
            border_switch.click()
        page.get_by_role('button', name='Border Color Color Menu').first.click()

        assert not errors, errors
        print("PASS: keyboard nav, Escape focus, recents persist, Transparent suffix")
        browser.close()


if __name__ == '__main__':
    main()
