"""Regression: queue-row previews must not nest interactive/block elements in <button>.

Forces the artwork loading and error states (where LabelSvg used to render a
<button> inside the row's preview <button>) and fails on any React
DOM-nesting warning.
"""
import os
import re

from playwright.sync_api import expect, sync_playwright

NESTING = ("cannot be a descendant of", "cannot contain a nested")
PART = "32064b"


def check(browser, mode: str, expected: str):
    page = browser.new_page(viewport={"width": 1400, "height": 1000})
    errors: list[str] = []
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))

    def drawings(route):
        if mode == "fail":
            route.fulfill(status=500, body="nope")
        # "hang": never answer, so artwork stays in its loading state.

    page.route("**/api/drawings/**", drawings)
    page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
    page.evaluate("localStorage.clear()")
    page.reload()
    expect(page.locator('[data-testid="catalog-grid"] button[aria-label$="to labels"]').first).to_be_visible(timeout=60000)
    # 32064b is a starter letter variant that is not in the built-in library, so its
    # geometry comes from /api/drawings (built-in parts such as 3001 never fetch it).
    page.get_by_role("textbox", name="Search parts").fill(PART)
    # Keyboard activation: in the error state a centre click hits the tile's retry hotspot.
    tile = page.get_by_role("button", name=re.compile(rf"^Add .* {PART} to labels"))
    tile.first.focus(timeout=30000)
    page.keyboard.press("Enter")

    row = page.get_by_role("button", name=re.compile(rf"^Preview .* {PART}"))
    expect(row).to_contain_text(expected, timeout=20000)
    assert row.locator("button, p, div").count() == 0, "block/interactive content inside row button"

    page.wait_for_timeout(500)
    bad = [e for e in errors if any(n in e for n in NESTING)]
    assert not bad, bad
    page.close()


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        check(browser, "hang", "Loading Artwork")
        check(browser, "fail", "Drawing Unavailable")
        browser.close()
        print("browser_nesting: OK")


if __name__ == "__main__":
    main()
