"""Label Elements order, border thickness/padding, Use Plural for Parts, First/Last, Brother P-touch tile."""
import os

from playwright.sync_api import sync_playwright, expect

from ui_helpers import select_profile


def y(loc):
    return loc.bounding_box()["y"]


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

        # Renamed tape tile.
        expect(page.get_by_role("button", name="Brother P-touch", exact=False).first).to_be_visible()
        assert page.get_by_text("P-touch Tape", exact=True).count() == 0

        select_profile(page, "avery5163")

        text_color = page.get_by_role("switch", name="Change Text Color")
        plural = page.get_by_role("switch", name="Use Plural for Parts")
        border = page.get_by_role("switch", name="Add A Border", exact=True)
        bold = page.get_by_role("switch", name="Bold", exact=True)
        prefix = page.get_by_role("switch", name="Add Prefix", exact=True)
        qr = page.get_by_role("switch", name="BrickLink QR Code")
        artwork_only = page.get_by_role("switch", name="Artwork Only", exact=True)
        assert y(artwork_only) < y(plural) < y(text_color) < y(border) < y(qr), "Additional Options order"
        # They live in "Additional Options", below Start With and after the Label Elements rows.
        start_with = page.get_by_role("radiogroup", name="Start With")
        heading = page.get_by_text("Additional Options", exact=True)
        part_number_row = page.get_by_role("switch", name="Part Number", exact=True)
        assert y(part_number_row) < y(start_with) < y(heading) < y(artwork_only), "Additional Options below Start With"
        # Bold / Add Prefix are nested under the Part Number row, not in Additional Options.
        number_opts = page.get_by_role("group", name="Part Number Options")
        expect(number_opts.get_by_role("switch", name="Bold", exact=True)).to_be_visible()
        expect(number_opts.get_by_role("switch", name="Add Prefix", exact=True)).to_be_visible()
        assert y(part_number_row) < y(bold) < y(heading) and y(part_number_row) < y(prefix) < y(heading), "Part Number Options under Part Number"

        # Use Plural for Parts pluralizes the preview text.
        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_contain_text("Brick")
        assert "Bricks" not in preview.text_content()
        plural.click()
        expect(preview).to_contain_text("Bricks")

        # Border thickness + padding presets.
        border.click()
        thickness = page.get_by_role("radiogroup", name="Border Thickness")
        padding = page.get_by_role("radiogroup", name="Border Padding")
        expect(thickness.get_by_role("radio", name="Regular")).to_be_checked()
        expect(padding.get_by_role("radio", name="Normal")).to_be_checked()

        def border_width():
            return float(preview.locator("path[fill='none']").first.get_attribute("stroke-width"))

        regular = border_width()
        thickness.get_by_role("radio", name="Thick").click()
        expect(thickness.get_by_role("radio", name="Thick")).to_be_checked()
        assert border_width() > regular
        thickness.get_by_role("radio", name="Thin").click()
        assert border_width() < regular

        def text_x():
            """Gap between the border and the nearest artwork/text, in SVG units."""
            return preview.evaluate("""svg => {
              const border = svg.querySelector("path[fill='none']").getBBox();
              let left = Infinity, top = Infinity;
              for (const el of svg.querySelectorAll("path, text")) {
                if (el.getAttribute("fill") === "none") continue;
                const b = el.getBBox();
                left = Math.min(left, b.x); top = Math.min(top, b.y);
              }
              return Math.min(left - border.x, top - border.y);
            }""")

        normal_x = text_x()
        padding.get_by_role("radio", name="Roomy").click()
        expect(padding.get_by_role("radio", name="Roomy")).to_be_checked()
        assert text_x() > normal_x
        padding.get_by_role("radio", name="Tight").click()
        assert text_x() < normal_x

        # Persisted.
        page.reload()
        expect(page.get_by_role("radiogroup", name="Border Thickness").get_by_role("radio", name="Thin")).to_be_checked()
        expect(page.get_by_role("radiogroup", name="Border Padding").get_by_role("radio", name="Tight")).to_be_checked()
        expect(page.get_by_role("switch", name="Use Plural for Parts")).to_be_checked()

        # Part Type Placement reads First / Last, keeping the aria labels.
        page.get_by_role("radiogroup", name="Start With").get_by_role("radio", name="Part #").click()
        placement = page.get_by_role("radiogroup", name="Part Type Placement")
        expect(placement.get_by_role("radio", name="Part type before size")).to_have_text("First")
        expect(placement.get_by_role("radio", name="Part type after size")).to_have_text("Last")

        page.screenshot(path="/tmp/border-plural.png", full_page=False)
        assert not errors, errors
        browser.close()
        print("browser_border_plural: OK")


if __name__ == "__main__":
    main()
