"""Label preview geometry: enlarged mobile preview on the Labels tab, larger desktop frame, no horizontal overflow."""
import os

from playwright.sync_api import sync_playwright, expect


def open_app(browser, width, height, errors):
    context = browser.new_context(viewport={"width": width, "height": height})
    page = context.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/api/catalog", lambda r: r.fulfill(status=503, body="offline"))
    page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
    page.evaluate("localStorage.clear()")
    page.reload()
    return context, page


def preview_card(page):
    """The visible "Preview" card (desktop sidebar or mobile sticky card): deepest div holding heading and label SVG."""
    heading = page.get_by_role("heading", name="Preview", exact=True).filter(visible=True)
    expect(heading).to_have_count(1)
    return page.locator("div").filter(has=heading).filter(has=page.locator('svg[role="img"]')).last


def preview_svg(page):
    svg = preview_card(page).locator('svg[role="img"]').first
    expect(svg).to_be_visible()
    return svg


def assert_no_horizontal_overflow(page, label):
    overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 0, f"{label}: horizontal overflow of {overflow}px"


def main():
    errors: list[str] = []
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])

        # Mobile 390x844: the preview only lives on the Labels to Print tab.
        context, page = open_app(browser, 390, 844, errors)
        assert_no_horizontal_overflow(page, "mobile catalog")
        expect(page.get_by_role("heading", name="Preview", exact=True).filter(visible=True)).to_have_count(0)

        page.get_by_role("radio", name="Labels to Print", exact=False).click()
        svg = preview_svg(page)
        expect(svg).to_be_visible()
        box = svg.bounding_box()
        assert box["width"] >= 280, f"mobile preview too small: {box}"
        assert box["width"] > 132 * 2, f"mobile preview not notably larger than 132px: {box}"
        assert box["x"] >= 0 and box["x"] + box["width"] <= 390, f"mobile preview outside viewport: {box}"
        assert box["height"] <= 0.24 * 844 + 1, f"mobile preview taller than 24dvh: {box}"
        assert_no_horizontal_overflow(page, "mobile labels")

        # The sticky card must not run under the fixed Export dock.
        dock = page.locator("div.fixed").get_by_role("button", name="Export", exact=False).filter(visible=True).first
        dock_top = dock.bounding_box()["y"]
        card_box = preview_card(page).bounding_box()
        assert card_box["y"] + card_box["height"] <= dock_top, (card_box, dock_top)

        # Scrolling to the end keeps the page within the viewport width.
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        page.wait_for_timeout(150)
        assert_no_horizontal_overflow(page, "mobile scrolled")
        context.close()

        # Desktop 1440x900: the pinned sidebar preview is visibly larger.
        context, page = open_app(browser, 1440, 900, errors)
        svg = preview_svg(page)
        expect(svg).to_be_visible()
        box = svg.bounding_box()
        assert box["width"] >= 330, f"desktop preview too narrow: {box}"
        assert box["height"] <= 0.30 * 900 + 1, f"desktop preview taller than 30dvh: {box}"
        assert box["x"] + box["width"] <= 1440, f"desktop preview outside viewport: {box}"
        assert_no_horizontal_overflow(page, "desktop")
        context.close()

        browser.close()

    assert not errors, errors
    print("browser_preview_size: OK")


if __name__ == "__main__":
    main()
