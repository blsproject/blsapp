"""Part Color is per selected queue label unless explicitly applied to all."""
import os

from playwright.sync_api import expect, sync_playwright


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 1400})
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate("localStorage.clear()")
        page.reload()
        cards = page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]')
        expect(cards.first).to_be_visible(timeout=30000)

        names = []
        for index in range(2):
            card = cards.nth(index)
            card_name = card.get_attribute("aria-label")
            assert card_name
            names.append(card_name.removeprefix("Add ").removesuffix(" to labels"))
            card.evaluate("el => el.click()")
            page.wait_for_timeout(250)
        preview_names = []
        for name in names:
            part_name, part_id = name.rsplit(" ", 1)
            preview_names.append(f"Preview {part_name} {part_id}")
        color_toggle = page.get_by_role("switch", name="Add Part Color", exact=True)
        expect(color_toggle).not_to_be_checked()
        color_toggle.click()
        expect(color_toggle).to_be_checked()
        expect(page.get_by_text("Applies to the selected label only.")).to_be_visible()
        expect(page.get_by_role("button", name="Apply to all labels")).to_be_enabled()

        queue_previews = page.locator('ul button[aria-label^="Preview "]')
        expect(queue_previews).to_have_count(2)
        queue_previews.nth(0).click()
        expect(color_toggle).not_to_be_checked()
        color_toggle.click()
        queue_previews.nth(1).click()
        expect(color_toggle).to_be_checked()
        page.get_by_role("button", name="Apply to all labels").click()
        queue_previews.nth(0).click()
        expect(color_toggle).to_be_checked()
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    main()
