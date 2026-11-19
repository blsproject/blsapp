"""Center Artwork: hides text, centres the artwork, keeps the element switches and persists."""
import os

from playwright.sync_api import sync_playwright, expect

SETTINGS_KEY = "brick-label-studio.settings.v1"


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

        center = page.get_by_role("switch", name="Center Artwork", exact=True)
        artwork = page.get_by_role("switch", name="Artwork", exact=True)
        elements = {name: page.get_by_role("switch", name=name, exact=True) for name in ("Artwork", "Type", "Size", "Part Number")}

        def texts():
            return preview.evaluate("svg => [...svg.querySelectorAll('text')].map(t => t.textContent)")

        def bbox():
            """Union of the rendered path boxes, in label millimetres (viewBox units)."""
            return preview.evaluate("""svg => {
              const paths = [...svg.querySelectorAll('path')];
              if (!paths.length) return null;
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const path of paths) {
                const b = path.getBBox();
                x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
                x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
              }
              return { x0, y0, x1, y1, w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height };
            }""")

        def assert_centred(label):
            box = bbox()
            assert box, f"{label}: no artwork rendered"
            cx = (box["x0"] + box["x1"]) / 2
            cy = (box["y0"] + box["y1"]) / 2
            tol = max(0.05, box["w"] * 0.002)
            assert abs(cx - box["w"] / 2) <= tol, f"{label}: x-centre {cx} vs {box['w'] / 2}"
            assert abs(cy - box["h"] / 2) <= tol, f"{label}: y-centre {cy} vs {box['h'] / 2}"

        # --- Default off, text visible, artwork on the left. ---
        expect(center).not_to_be_checked()
        assert texts() == ["Brick", "2 x 4", "3001"], texts()
        before = bbox()
        assert before and (before["x0"] + before["x1"]) / 2 < before["w"] / 2, ("artwork is not pre-centred", before)

        # --- On: every text run disappears, the artwork lands on the label centre. ---
        center.click()
        expect(center).to_be_checked()
        page.wait_for_timeout(200)
        assert texts() == [], texts()
        assert_centred("no border, no QR")
        for name, toggle in elements.items():
            expect(toggle).to_be_checked()

        # --- Element switches are untouched, so turning it off restores the text. ---
        page.reload()
        expect(center).to_be_checked()
        expect(artwork).to_be_checked()
        expect(page.get_by_role("switch", name="Type", exact=True)).to_be_checked()
        expect(page.get_by_role("switch", name="Size", exact=True)).to_be_checked()
        expect(page.get_by_role("switch", name="Part Number", exact=True)).to_be_checked()
        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()
        page.wait_for_timeout(400)
        assert texts() == [], texts()
        assert_centred("after reload")
        stored = page.evaluate(f"() => JSON.parse(localStorage.getItem({SETTINGS_KEY!r})).centerArtwork")
        assert stored is True, stored

        center = page.get_by_role("switch", name="Center Artwork", exact=True)
        center.click()
        expect(center).not_to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == ["Brick", "2 x 4", "3001"], texts()
        restored = bbox()
        assert restored and (restored["x0"] + restored["x1"]) / 2 < restored["w"] / 2, ("artwork did not move back", restored)

        # --- Centring on, Artwork off: nothing is drawn, artwork never comes back. ---
        center.click()
        expect(center).to_be_checked()
        artwork = page.get_by_role("switch", name="Artwork", exact=True)
        artwork.click()
        expect(artwork).not_to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == [], texts()
        assert bbox() is None, ("artwork must stay hidden when Artwork is off", bbox())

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
