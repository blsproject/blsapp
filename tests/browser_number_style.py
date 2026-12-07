"""Bold and Add Prefix (Part Number Options): weights, prefix segment, bounds and persistence."""
import json
import os

from playwright.sync_api import sync_playwright, expect

from ui_helpers import select_profile

SETTINGS_KEY = "brick-label-studio.settings.v1"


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

        select_profile(page, "avery5163")
        page.get_by_role("textbox", name="Search Parts").fill("3001")
        page.get_by_role("button", name="Add Brick 2×4 (3001) to labels", exact=True).click()

        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()

        bold_toggle = page.get_by_role("switch", name="Bold", exact=True)
        prefix_toggle = page.get_by_role("switch", name="Add Prefix", exact=True)
        prefix_input = page.get_by_role("textbox", name="Prefix Text")

        def segs():
            """Rendered text runs with weight, size, baseline and measured bounds."""
            return preview.evaluate("""svg => [...svg.querySelectorAll('text')].map(t => {
              const b = t.getBBox();
              return {
                text: t.textContent,
                weight: Number(t.getAttribute('font-weight')),
                size: Number(t.getAttribute('font-size')),
                x: Number(t.getAttribute('x')),
                y: Number(t.getAttribute('y')),
                left: b.x,
                right: b.x + b.width,
              };
            })""")

        def label_width():
            return preview.evaluate("svg => svg.viewBox.baseVal.width")

        def pick(text):
            found = [s for s in segs() if s["text"] == text]
            assert len(found) == 1, f"expected one '{text}' run, got {segs()}"
            return found[0]

        def assert_fits():
            w = label_width()
            for s in segs():
                assert s["left"] >= -0.5, f"{s['text']} starts at {s['left']}"
                assert s["right"] <= w + 0.5, f"{s['text']} ends at {s['right']} > {w}"

        # --- Defaults: both toggles exist, off, and the number is regular. ---
        heading = page.get_by_text("Additional Options", exact=True)
        y = lambda loc: loc.bounding_box()["y"]
        expect(heading).to_be_visible()
        expect(bold_toggle).to_be_visible()
        expect(prefix_toggle).to_be_visible()
        number_opts = page.get_by_role("group", name="Part Number Options")
        expect(number_opts.get_by_role("switch", name="Bold", exact=True)).to_be_visible()
        expect(number_opts.get_by_role("switch", name="Add Prefix", exact=True)).to_be_visible()
        number_row = page.get_by_role("switch", name="Part Number", exact=True)
        assert y(number_row) < y(bold_toggle) < y(heading), "Bold nested under Part Number"
        assert y(number_row) < y(prefix_toggle) < y(heading), "Add Prefix nested under Part Number"
        expect(bold_toggle).not_to_be_checked()
        expect(prefix_toggle).not_to_be_checked()
        expect(prefix_input).to_have_count(0)
        assert pick("Brick")["weight"] == 700, "name bold by default"
        assert pick("2 x 4")["weight"] == 700, "size bold by default"
        assert pick("3001")["weight"] == 400, "number regular by default"
        assert not any(s["text"] == "Part #" for s in segs()), segs()

        # --- Emphasis does not change the number's weight. ---
        start = page.get_by_role("radiogroup", name="Start With")
        placement = page.get_by_role("radiogroup", name="Part Type Placement")
        for emphasis in ("Part Type", "Part Size", "Part #"):
            start.get_by_role("radio", name=emphasis, exact=True).click()
            assert pick("3001")["weight"] == 400, f"number stays regular with {emphasis} first"
            assert pick("Brick")["weight"] == 700, f"name bold with {emphasis} first"
            assert pick("2 x 4")["weight"] == 700, f"size bold with {emphasis} first"

        # --- Bold override applies in every type order. ---
        start.get_by_role("radio", name="Part #", exact=True).click()
        expect(placement).to_be_visible()
        bold_toggle.click()
        expect(bold_toggle).to_be_checked()
        for order in ("Part type before size", "Part type after size"):
            placement.get_by_role("radio", name=order, exact=True).click()
            assert pick("3001")["weight"] == 700, f"number bold ({order})"
            assert pick("Brick")["weight"] == 700 and pick("2 x 4")["weight"] == 700
        # Prefix off -> still no prefix run anywhere.
        assert not any(s["text"] == "Part #" for s in segs()), segs()

        # --- Prefix on: separate, regular, same size, baseline aligned, before the number. ---
        prefix_toggle.click()
        expect(prefix_toggle).to_be_checked()
        expect(prefix_input).to_be_visible()
        expect(prefix_input).to_have_value("Part #")
        expect(prefix_input).to_have_attribute("maxlength", "40")
        # Suggestion buttons prefill the field.
        expect(page.get_by_role("button", name="ID", exact=True)).to_have_count(0)
        page.get_by_role("button", name="ID:", exact=True).click()
        expect(prefix_input).to_have_value("ID:")
        page.get_by_role("button", name="Part #", exact=True).click()
        expect(prefix_input).to_have_value("Part #")

        def check_prefix(label):
            runs = segs()
            texts = [s["text"] for s in runs]
            prefix = pick("Part #")
            number = pick("3001")
            assert texts.index("Part #") == texts.index("3001") - 1, f"{label}: prefix not adjacent {texts}"
            assert prefix["weight"] == 400, f"{label}: prefix regular"
            assert prefix["y"] == number["y"], f"{label}: baseline {prefix['y']} vs {number['y']}"
            assert abs(prefix["size"] - number["size"]) < 0.02, f"{label}: size {prefix['size']} vs {number['size']}"
            assert prefix["x"] < number["x"], f"{label}: prefix not left of number"
            assert prefix["right"] <= number["left"] + 1.5, f"{label}: prefix overlaps number"
            assert_fits()

        check_prefix("number first / next")
        placement.get_by_role("radio", name="Part type before size", exact=True).click()
        check_prefix("number first / last")
        for emphasis in ("Part Type", "Part Size"):
            start.get_by_role("radio", name=emphasis, exact=True).click()
            check_prefix(f"{emphasis} first")
        start.get_by_role("radio", name="Part #", exact=True).click()

        # --- Blank prefix renders nothing; toggling off removes the segment. ---
        prefix_input.fill("   ")
        assert not any(s["text"] == "Part #" for s in segs()), segs()
        assert pick("3001")["weight"] == 700, "number survives a blank prefix"
        prefix_input.fill("Part #")
        check_prefix("prefix restored")
        prefix_toggle.click()
        assert not any(s["text"] == "Part #" for s in segs()), "prefix off removes the segment"
        prefix_toggle.click()

        # --- Hidden number: no number and no prefix. ---
        part_number = page.get_by_role("switch", name="Part Number", exact=True)
        part_number.click()
        texts = [s["text"] for s in segs()]
        assert "3001" not in texts and "Part #" not in texts, texts
        assert pick("Brick")["weight"] == 700 and pick("2 x 4")["weight"] == 700
        assert_fits()
        part_number.click()
        expect(bold_toggle).to_be_checked()

        # --- Long prefix typed in the UI stays inside the label. ---
        prefix_input.fill("Part number of this brick, printed for the bin")
        assert len(prefix_input.input_value()) <= 40
        assert_fits()

        # --- Long legacy value from storage must still fit. ---
        stored = json.loads(page.evaluate(f"localStorage.getItem('{SETTINGS_KEY}')"))
        stored["showNumberPrefix"] = True
        stored["numberBold"] = False
        stored["numberPrefix"] = "Part number of this brick, printed on the label for the storage bin"
        page.evaluate(
            "([k, v]) => localStorage.setItem(k, v)",
            [SETTINGS_KEY, json.dumps(stored)],
        )
        page.reload()
        expect(prefix_toggle).to_be_checked()
        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()
        long_text = segs()
        assert any("Part number" in s["text"] for s in long_text), long_text
        assert pick("3001")["weight"] == 400
        assert_fits()

        # --- Persistence of the new fields. ---
        prefix_input.fill("ID:")
        bold_toggle.click()
        page.reload()
        expect(bold_toggle).to_be_checked()
        expect(prefix_toggle).to_be_checked()
        expect(page.get_by_role("textbox", name="Prefix Text")).to_have_value("ID:")
        preview = page.locator('aside svg[role="img"]').first
        texts = [s["text"] for s in segs()]
        assert "ID:" in texts and texts.index("ID:") == texts.index("3001") - 1, texts
        assert pick("3001")["weight"] == 700
        assert_fits()

        page.screenshot(path="/tmp/number-style.png", full_page=False)
        assert not errors, errors
        browser.close()
        print("browser_number_style: OK")


if __name__ == "__main__":
    main()
