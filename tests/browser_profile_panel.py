"""Print profile panel: More… tile, Avery-prefixed dropdown, tape-only controls, centred sheet icons."""
import os

from playwright.sync_api import sync_playwright, expect

from ui_helpers import select_profile


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 1400})
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/api/catalog", lambda r: r.fulfill(status=503, body="offline"))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate("localStorage.clear()")
        page.reload()

        # More… tile wording.
        more = page.get_by_role("button", name="More Print Profiles")
        expect(more).to_contain_text("More…")
        expect(more).to_contain_text("Print Profiles")
        assert page.get_by_text("More Options").count() == 0
        assert page.get_by_text("All Avery Stocks").count() == 0

        # Dropdown: every Small / Medium & Large option starts with "Avery".
        more.click()
        dropdown = page.get_by_role("combobox", name="Select a Print Profile")
        for group in ("Small Labels (Great for Storage Drawers & Bins)", "Medium & Large Labels (Great for Totes & Boxes)"):
            texts = dropdown.locator(f'optgroup[label="{group}"] option').all_text_contents()
            assert texts and all(t.startswith("Avery ") for t in texts), texts

        # Tape: Tape Width, then Tape Print Layout, then Label Length.
        select_profile(page, "tape")
        for tape_width in (6, 9, 12, 18, 24, 36):
            expect(page.get_by_role("radio", name=f"{tape_width} mm", exact=True)).to_be_visible()
        width = page.get_by_text("Tape Width (mm)", exact=True)
        layout = page.get_by_text("Tape Print Layout", exact=True)
        length = page.get_by_text("Label Length", exact=True)
        y = lambda loc: loc.bounding_box()["y"]
        assert y(width) < y(layout) < y(length), "Tape Print Layout sits under Tape Width"

        # Sheets and Avery stocks hide all tape-only controls.
        for profile in ("a4", "letter", "avery5160"):
            select_profile(page, profile)
            for label in ("Tape Width (mm)", "Label Length", "Tape Print Layout"):
                expect(page.get_by_text(label, exact=True)).to_have_count(0)

        # A4 / Letter icon grids are centred on their page outline.
        for name in ("A4 Sheet", "Letter Sheet"):
            svg = page.get_by_role("button", name=name).locator("svg").first
            offsets = svg.evaluate("""svg => {
              const [page, ...cells] = [...svg.querySelectorAll('rect')].map(r => r.getBBox());
              const l = Math.min(...cells.map(c => c.x)), r = Math.max(...cells.map(c => c.x + c.width));
              const t = Math.min(...cells.map(c => c.y)), b = Math.max(...cells.map(c => c.y + c.height));
              return { left: l - page.x, right: page.x + page.width - r, top: t - page.y, bottom: page.y + page.height - b,
                       inside: l >= page.x && r <= page.x + page.width && t >= page.y && b <= page.y + page.height,
                       pageCentre: page.x + page.width / 2 };
            }""")
            assert offsets["inside"], (name, offsets)
            assert abs(offsets["left"] - offsets["right"]) < 0.01, (name, offsets)
            assert abs(offsets["top"] - offsets["bottom"]) < 0.01, (name, offsets)
            assert abs(offsets["pageCentre"] - 22) < 0.01, (name, offsets)

        assert not errors, errors
        browser.close()
        print("browser_profile_panel: OK")


if __name__ == "__main__":
    main()
