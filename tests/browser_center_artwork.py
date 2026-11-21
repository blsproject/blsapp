"""Artwork Only: hides text and QR, centres the artwork, keeps Border, restores saved values."""
import os

from playwright.sync_api import sync_playwright, expect

from ui_helpers import select_profile

SETTINGS_KEY = "brick-label-studio.settings.v1"

# Controls that disappear while "Artwork Only" is on.
HIDDEN_CONTROLS = (
    "Part Type",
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
        border = page.get_by_role("switch", name="Add A Border", exact=True)
        qr = page.get_by_role("switch", name="BrickLink QR Code", exact=True)

        def switch(name):
            return page.get_by_role("switch", name=name, exact=True)

        def texts():
            return preview.evaluate("svg => [...svg.querySelectorAll('text')].map(t => t.textContent)")

        def label_length():
            """The label length in millimetres, straight from the preview viewBox."""
            return preview.evaluate("svg => svg.viewBox.baseVal.width")

        def signature():
            """Path count plus the union box: identical output means identical drawing."""
            return preview.evaluate("""svg => {
              const paths = [...svg.querySelectorAll('path')];
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const path of paths) {
                const b = path.getBBox();
                x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
                x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height);
              }
              return { count: paths.length, x0, y0, x1, y1 };
            }""")

        def artwork_box():
            """Union of the artwork boxes in label millimetres, ignoring the border and the QR square."""
            return preview.evaluate("""svg => {
              const W = svg.viewBox.baseVal.width;
              const paths = [...svg.querySelectorAll('path')];
              const isBorder = p => p.getAttribute('fill') === 'none' && p.getBBox().width >= W * 0.9;
              const modules = paths
                .map(p => p.getBBox())
                .filter(b => b.width > 0 && b.width < 1.2 && Math.abs(b.width - b.height) < 0.02);
              let qr = null;
              if (modules.length >= 20) {
                // The QR field is the smallest square that holds every module.
                qr = paths
                  .map(p => p.getBBox())
                  .filter(b => Math.abs(b.width - b.height) < 0.05 && b.width > 4)
                  .filter(b => modules.every(m => m.x >= b.x - 0.01 && m.y >= b.y - 0.01
                    && m.x + m.width <= b.x + b.width + 0.01 && m.y + m.height <= b.y + b.height + 0.01))
                  .sort((a, b) => a.width - b.width)[0] ?? null;
              }
              const insideQr = b => qr && b.x >= qr.x - 0.01 && b.y >= qr.y - 0.01
                && b.x + b.width <= qr.x + qr.width + 0.01 && b.y + b.height <= qr.y + qr.height + 0.01;
              let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
              for (const path of paths) {
                if (isBorder(path)) continue;  // border outline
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
              const W = svg.viewBox.baseVal.width;
              const outlines = [...svg.querySelectorAll('path')]
                .filter(p => p.getAttribute('fill') === 'none' && p.getBBox().width >= W * 0.9);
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
              const paths = [...svg.querySelectorAll('path')];
              const modules = paths
                .map(p => p.getBBox())
                .filter(b => b.width > 0 && b.width < 1.2 && Math.abs(b.width - b.height) < 0.02);
              if (modules.length < 20) return null;  // no QR module grid
              const field = paths
                .map(p => p.getBBox())
                .filter(b => Math.abs(b.width - b.height) < 0.05 && b.width > 4)
                .filter(b => modules.every(m => m.x >= b.x - 0.01 && m.y >= b.y - 0.01
                  && m.x + m.width <= b.x + b.width + 0.01 && m.y + m.height <= b.y + b.height + 0.01))
                .sort((a, b) => a.width - b.width)[0];
              return field ? { x: field.x, y: field.y, w: field.width, h: field.height } : null;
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
            for name in ("Part Type Size", "Size Size", "Part Number Size"):
                assert page.get_by_role("radiogroup", name=name, exact=True).count() == 0, f"{label}: {name} hidden"
            assert page.get_by_role("radiogroup", name="Start With").count() == 0, f"{label}: Start With hidden"
            assert page.get_by_role("radiogroup", name="Part Type Placement").count() == 0, (
                f"{label}: Part Type Placement hidden"
            )
            assert page.get_by_role("textbox", name="Prefix Text").count() == 0, f"{label}: Prefix Text hidden"

        def assert_qr_controls_suppressed(label):
            """The QR switch stays visible but is disabled and reads as unchecked."""
            expect(qr).to_be_visible()
            expect(qr).not_to_be_checked()
            disabled = qr.get_attribute("disabled")
            aria = qr.get_attribute("aria-disabled")
            assert disabled is not None or aria == "true", f"{label}: QR switch must be disabled ({disabled!r}, {aria!r})"
            assert page.get_by_role("radiogroup", name="QR Code Placement").count() == 0, (
                f"{label}: QR placement must be hidden"
            )
            assert page.get_by_label("QR Code Color Custom", exact=True).count() == 0, (
                f"{label}: QR colour must be hidden"
            )

        def stored():
            return page.evaluate(f"() => JSON.parse(localStorage.getItem({SETTINGS_KEY!r}))")

        def set_artwork_only(on: bool):
            if artwork_only.is_checked() != on:
                artwork_only.click()
            if on:
                expect(artwork_only).to_be_checked()
            else:
                expect(artwork_only).not_to_be_checked()
            page.wait_for_timeout(200)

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

        # --- A saved QR: on, placed left, auto length. ---
        qr.click()
        expect(qr).to_be_checked()
        page.get_by_role("radiogroup", name="QR Code Placement").get_by_role("radio", name="Left", exact=True).click()
        page.get_by_role("radio", name="Auto", exact=True).click()
        page.wait_for_timeout(200)
        assert qr_box(), "QR must draw before Artwork Only is on"
        assert stored()["showQr"] is True and stored()["qrPlacement"] == "left", stored()

        # --- On: text and QR disappear, the artwork lands on the label centre. ---
        set_artwork_only(True)
        assert texts() == [], texts()
        assert_centred("no border, no QR")
        assert_text_controls_hidden("enabled")
        assert_qr_controls_suppressed("enabled")
        assert qr_box() is None, ("QR must be suppressed", qr_box())
        # The artwork row itself stays, so it can still be switched off.
        expect(artwork).to_be_visible()
        expect(artwork).to_be_checked()
        expect(border).to_be_visible()
        # The saved choice is kept, not cleared.
        assert stored()["showQr"] is True, stored()
        assert stored()["qrPlacement"] == "left", stored()
        # A disabled switch cannot bring the QR back.
        try:
            qr.click(force=True, timeout=1000)
        except Exception:
            pass  # a truly disabled control refuses the click, which is the point
        page.wait_for_timeout(150)
        expect(qr).not_to_be_checked()
        assert qr_box() is None, ("QR must stay suppressed after a click", qr_box())
        assert stored()["showQr"] is True, stored()

        # --- Border stays active while the QR is suppressed. ---
        border.click()
        expect(border).to_be_checked()
        page.wait_for_timeout(200)
        assert texts() == [], texts()
        assert border_box(), "border must still draw with Artwork Only on"
        assert qr_box() is None, ("QR must stay suppressed with a border", qr_box())
        assert_centred("border on")
        # Baseline for every length comparison below: Artwork Only on, border on.
        centred_len = label_length()

        # --- A saved QR adds no length: same label with the QR switched off. ---
        set_artwork_only(False)
        qr.click()
        expect(qr).not_to_be_checked()
        page.wait_for_timeout(200)
        assert qr_box() is None, "QR must be off"
        set_artwork_only(True)
        assert label_length() == centred_len, ("saved QR must not add auto length", label_length(), centred_len)
        no_qr_signature = signature()

        # --- Geometry is invariant to the saved QR placement. ---
        set_artwork_only(False)
        qr.click()
        expect(qr).to_be_checked()
        page.get_by_role("radiogroup", name="QR Code Placement").get_by_role("radio", name="Right", exact=True).click()
        page.wait_for_timeout(200)
        assert qr_box(), "QR must draw again with Artwork Only off"
        set_artwork_only(True)
        assert label_length() == centred_len, ("saved placement must not change auto length", label_length(), centred_len)
        assert signature() == no_qr_signature, ("saved placement must not change the label", signature(), no_qr_signature)
        assert stored()["qrPlacement"] == "right", stored()

        # --- Persisted, and still suppressing text and QR. ---
        page.reload()
        expect(artwork_only).to_be_checked()
        expect(artwork).to_be_visible()
        expect(artwork).to_be_checked()
        expect(border).to_be_checked()
        preview = page.locator('aside svg[role="img"]').first
        expect(preview).to_be_visible()
        page.wait_for_timeout(400)
        assert texts() == [], texts()
        assert border_box(), "border must survive a reload"
        assert qr_box() is None, ("QR must stay suppressed after a reload", qr_box())
        assert_centred("after reload")
        assert_text_controls_hidden("after reload")
        assert_qr_controls_suppressed("after reload")
        assert label_length() == centred_len, ("auto length must survive a reload", label_length(), centred_len)
        assert stored()["centerArtwork"] is True, stored()
        assert stored()["showQr"] is True, stored()
        assert stored()["qrPlacement"] == "right", stored()

        # --- Off: every control comes back holding the values set before. ---
        artwork_only = page.get_by_role("switch", name="Artwork Only", exact=True)
        set_artwork_only(False)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == configured, texts()
        restored = artwork_box()
        assert restored and (restored["x0"] + restored["x1"]) / 2 < restored["w"] / 2, ("artwork did not move back", restored)
        # The saved QR returns exactly as it was left.
        expect(qr).to_be_checked()
        expect(
            page.get_by_role("radiogroup", name="QR Code Placement").get_by_role("radio", name="Right", exact=True)
        ).to_be_checked()
        box = qr_box()
        assert box, "QR must return when Artwork Only is off"
        assert box["x"] + box["w"] / 2 > label_length() / 2, ("QR must return on the right", box)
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

        # --- QR colour control: hidden while on, back when off (sheet output). ---
        select_profile(page, "a4")
        page.wait_for_timeout(300)
        expect(page.get_by_label("QR Code Color Custom", exact=True)).to_be_visible()
        set_artwork_only(True)
        assert_qr_controls_suppressed("sheet output")
        assert qr_box() is None, ("QR must stay suppressed on a sheet", qr_box())
        set_artwork_only(False)
        expect(page.get_by_label("QR Code Color Custom", exact=True)).to_be_visible()
        assert qr_box(), "QR must return on a sheet"
        select_profile(page, "tape")
        page.wait_for_timeout(300)

        # --- Artwork Only on, Artwork off: nothing is drawn, artwork never comes back. ---
        set_artwork_only(True)
        artwork = page.get_by_role("switch", name="Artwork", exact=True)
        artwork.click()
        expect(artwork).not_to_be_checked()
        page.wait_for_timeout(200)
        preview = page.locator('aside svg[role="img"]').first
        assert texts() == [], texts()
        assert artwork_box() is None, ("artwork must stay hidden when Artwork is off", artwork_box())
        assert qr_box() is None, ("QR must stay suppressed when Artwork is off", qr_box())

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
