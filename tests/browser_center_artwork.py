"""Artwork Only: hides the text controls, centres the artwork, keeps Border/QR, restores values."""
import os

from playwright.sync_api import sync_playwright, expect

SETTINGS_KEY = "brick-label-studio.settings.v1"

# Controls that disappear while "Artwork Only" is on.
HIDDEN_CONTROLS = (
    "Type",
    "Size",
    "Part Number",
    "Change Text Color",
    "Use Plural for Parts",
    "Bold Part Number",
    "Part Number Prefix",
)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1440, "height": 1400})
        errors: list[str] = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.route("**/api/catalog", lambda r: r.fulfill(status=503, body="offline"))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate("localStorage.clear()")
        page.reload()

        page.get_by_role("textbox", name="Search Parts").fill("3001")
        page.get_by_role("button", name="Add Brick 2×4 (3001) to labels", exact=True).click()

        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()
        page.wait_for_timeout(400)

        artwork_only = page.get_by_role("switch", name="Artwork Only", exact=True)
        artwork = page.get_by_role("switch", name="Artwork", exact=True)
        border = page.get_by_role("switch", name="Border", exact=True)
        qr = page.get_by_role("switch", name="BrickLink QR Code", exact=True)

        def switch(name):
            return page.get_by_role("switch", name=name, exact=True)

        def texts():
            return preview.evaluate("svg => [...svg.querySelectorAll('text')].map(t => t.textContent)")

        def artwork_box():
            """Union of the artwork boxes in label millimetres, ignoring the border and the QR square."""
            return preview.evaluate("""svg => {
              const paths = [...svg.querySelectorAll('path')];
              const qr = paths
                .filter(p => { const b = p.getBBox(); return Math.abs(b.width - b.height) < 0.05 && b.width > 4; })
                .map(p => p.getBBox())
                .sort((a, b) => b.width - a.width)[0];
              const insideQr = b => qr && b.x >= qr.x - 0.01 && b.y >= qr.y - 0.01
                && b.x + b.width <= qr.x + qr.width + 0.01 && b.y + b.height <= qr.y + qr.height + 0.01;
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const path of paths) {
                if (path.getAttribute('fill') === 'none') continue;  // border outline
                const b = path.getBBox();
                if (!b.width && !b.height) continue;
                if (insideQr(b)) continue;  // QR field and modules
                x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
                x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
              }
              if (x0 === Infinity) return null;
              return { x0, y0, x1, y1, w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height };
            }""")

        def border_box():
            """Union of the border outlines, or None when no border is drawn."""
            return preview.evaluate("""svg => {
              const outlines = [...svg.querySelectorAll('path')].filter(p => p.getAttribute('fill') === 'none');
              if (!outlines.length) return null;
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const path of outlines) {
                const b = path.getBBox();
                x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
                x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
              }
              return { x0, y0, x1, y1, w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height };
            }""")

        def qr_box():
            """The white QR field square, or None when no QR is drawn."""
            return preview.evaluate("""svg => {
              const squares = [...svg.querySelectorAll('path')]
                .map(p => p.getBBox())
                .filter(b => Math.abs(b.width - b.height) < 0.05 && b.width > 4)
                .sort((a, b) => b.width - a.width);
              const b = squares[0];
              return b ? { x: b.x, y: b.y, w: b.width, h: b.height } : null;
            }""")

        def assert_centred(label):
            box = artwork_box()
            assert box, f"{label}: no artwork rendered"
            cx = (box["x0"] + box["x1"]) / 2
            cy = (box["y0"] + box["y1"]) / 2
            tol = max(0.05, box["w"] * 0.002)
            assert abs(cx - box["w"] / 2) <= tol, f"{label}: x-centre {cx} vs {box['w'] / 2}"
            assert abs(cy - box["h"] / 2) <= tol, f"{label}: y-centre {cy} vs {box['h'] / 2}"

        def assert_text_controls_hidden(label):
            assert page.get_by_role("button", name="Edit Label Text", exact=True).count() == 0
            for name in HIDDEN_CONTROLS:
                assert switch(name).count() == 0, f"{label}: {name} must be hidden"
            for name in ("Type Size", "Size Size", "Part Number Size"):
                assert page.get_by_role("radiogroup", name=name, exact=True).count() == 0, f"{label}: {name} hidden"
            assert page.get_by_role("radiogroup", name="Start With").count() == 0, f"{label}: Start With hidden"
            assert page.get_by_role("radiogroup", name="Part Type Placement").count() == 0, (
                f"{label}: Part Type Placement hidden"
            )
            assert page.get_by_role("textbox", name="Prefix Text").count() == 0, f"{label}: Prefix Text hidden"

        # --- Default off, text visible, artwork on the left. ---
        expect(artwork_only).not_to_be_checked()
        assert texts() == ["Brick", "2 x 4", "3001"], texts()
        before = artwork_box()
        assert before and (before["x0"] + before["x1"]) / 2 < before["w"] / 2, ("artwork is not pre-centred", before)

        # --- Text options the label keeps while only the artwork shows. ---
        page.get_by_role("radiogroup", name="Start With").get_by_role("radio", name="Part #", exact=True).click()
        placement = page.get_by_role("radiogroup", name="Part Type Placement")
        placement.get_by_role("radio", name="Part type after size", exact=True).click()
        page.get_by_role("radiogroup", name="Size Size").get_by_role("radio", name="Large", exact=True).click()
        switch("Change Text Color").click()
        switch("Use Plural for Parts").click()
        switch("Bold Part Number").click()
        switch("Part Number Prefix").click()
        page.get_by_role("button", name="ID:", exact=True).click()
        expect(page.get_by_role("textbox", name="Prefix Text")).to_have_value("ID:")
        page.wait_for_timeout(200)
        configured = ["ID:", "3001", "2 x 4", "Bricks"]
        assert texts() == configured, texts()

        # --- On: text and its controls disappear, the artwork lands on the label centre. ---
        artwork_only.click()
        expect(artwork_only).to_be_checked()
        page.wait_for_timeout(200)
        assert texts() == [], texts()
        assert_centred("no border, no QR")
        assert_text_controls_hidden("enabled")
        # The artwork row itself stays, so it can still be switched off.
        expect(artwork).to_be_visible()
        expect(artwork).to_be_checked()
        expect(border).to_be_visible()
        expect(qr).to_be_visible()

        # --- Border and QR are retained while the text is gone. ---
        border.click()
        expect(border).to_be_checked()
        qr.click()
        expect(qr).to_be_checked()
        page.wait_for_timeout(200)
        assert texts() == [], texts()
        assert border_box(), "border must still draw with Artwork Only on"
        assert qr_box(), "QR must still draw with Artwork Only on"
        assert_centred("border and QR on")

        # --- Persisted, and still hiding the text controls. ---
        page.reload()
        expect(artwork_only).to_be_checked()
        expect(artwork).to_be_visible()
        expect(artwork).to_be_checked()
        expect(border).to_be_checked()
        expect(qr).to_be_checked()
        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()
        page.wait_for_timeout(400)
        assert texts() == [], texts()
        assert border_box(), "border must survive a reload"
        assert qr_box(), "QR must survive a reload"
        assert_centred("after reload")
        assert_text_controls_hidden("after reload")
        stored = page.evaluate(f"() => JSON.parse(localStorage.getItem({SETTINGS_KEY!r})).centerArtwork")
        assert stored is True, stored

        # --- Off: every control comes back holding the values set before. ---
        artwork_only = page.get_by_role("switch", name="Artwork Only", exact=True)
        artwork_only.click()
        expect(artwork_only).not_to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == configured, texts()
        restored = artwork_box()
        assert restored and (restored["x0"] + restored["x1"]) / 2 < restored["w"] / 2, ("artwork did not move back", restored)
        expect(page.get_by_role("radiogroup", name="Start With").get_by_role("radio", name="Part #", exact=True)).to_be_checked()
        expect(
            page.get_by_role("radiogroup", name="Part Type Placement").get_by_role(
                "radio", name="Part type after size", exact=True
            )
        ).to_be_checked()
        expect(
            page.get_by_role("radiogroup", name="Size Size").get_by_role("radio", name="Large", exact=True)
        ).to_be_checked()
        expect(switch("Change Text Color")).to_be_checked()
        expect(switch("Use Plural for Parts")).to_be_checked()
        expect(switch("Bold Part Number")).to_be_checked()
        expect(switch("Part Number Prefix")).to_be_checked()
        expect(page.get_by_role("textbox", name="Prefix Text")).to_have_value("ID:")

        # --- Artwork Only on, Artwork off: nothing is drawn, artwork never comes back. ---
        artwork_only.click()
        expect(artwork_only).to_be_checked()
        artwork = page.get_by_role("switch", name="Artwork", exact=True)
        artwork.click()
        expect(artwork).not_to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == [], texts()
        assert artwork_box() is None, ("artwork must stay hidden when Artwork is off", artwork_box())

        artwork.click()
        expect(artwork).to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == [], texts()
        assert_centred("artwork re-enabled")

        page.screenshot(path="/tmp/center-artwork.png", full_page=False)
        assert not errors, errors
        browser.close()
        print("browser_center_artwork: OK")


if __name__ == "__main__":
    main()
