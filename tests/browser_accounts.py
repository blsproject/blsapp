"""Accounts: sign up, auto-save labels + preferences, saved sets, sign out/in, second device.

Neon Auth only trusts localhost (not 127.0.0.1) during development, so this
suite loads the app from http://localhost.
"""
import os
import re
import time

from playwright.sync_api import Page, expect, sync_playwright

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
EMAIL = f"bls-test-{int(time.time())}@example.com"
ACCOUNT_BUTTON = re.compile(rf"^Account \S+: {re.escape(EMAIL)}$")  # initials are visible text, so they are in the name
PASSWORD = "Brick-test-4521"


def fresh(page: Page) -> None:
    page.route("**/api/catalog", lambda r: r.fulfill(status=503, body="offline"))
    page.goto(URL)
    page.evaluate("localStorage.clear()")
    page.reload()


def add_part(page: Page, part: str, name: str) -> None:
    page.get_by_role("textbox", name="Search Parts").fill(part)
    page.get_by_role("button", name=f"Add {name} {part} to labels", exact=True).click()


def remote(page: Page) -> dict:
    res = page.request.get(f"{URL}/api/account/state")
    assert res.ok, res.status
    return res.json()


def wait_saved(page: Page, predicate, timeout: float = 10.0) -> dict:
    deadline = time.time() + timeout
    state: dict = {}
    while time.time() < deadline:
        state = remote(page)
        if predicate(state):
            return state
        page.wait_for_timeout(300)
    raise AssertionError(f"remote state never matched: {state}")


def part_ids(state: dict) -> list[str]:
    return sorted(i["partId"] for i in (state.get("queue") or []))


def sign_in(page: Page, create: bool = False, email: str = EMAIL, password: str = PASSWORD) -> None:
    page.get_by_role("button", name="Sign In", exact=True).click()
    dialog = page.get_by_role("dialog")
    if create:
        expect(dialog).to_have_accessible_name("My Account")
        expect(dialog.get_by_role("heading", name="Account Benefits:", exact=True)).to_be_visible()
        dialog.get_by_role("tab", name="Create Account").click()
        name = dialog.get_by_label("Name", exact=True)
        expect(name).to_have_attribute("required", "")
        assert not name.evaluate("el => el.checkValidity()")
        dialog.get_by_label("Email").fill(email)
        dialog.get_by_label("Password").fill(password)
        dialog.get_by_role("button", name="Create Account", exact=True).click()
        expect(dialog).to_have_accessible_name("My Account")
        name.fill("   ")
        dialog.get_by_role("button", name="Create Account", exact=True).click()
        expect(dialog.get_by_role("alert")).to_have_text("Enter your name to create an account.")
        name.fill("Test Builder")
    dialog.get_by_label("Email").fill(email)
    dialog.get_by_label("Password").fill(password)
    dialog.get_by_role("button", name="Create Account" if create else "Sign In", exact=True).last.click()
    expect(dialog.get_by_text(email, exact=True)).to_be_visible(timeout=15000)


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(args=["--no-sandbox"])
        errors: list[str] = []

        # ---- device A ----------------------------------------------------------------
        ctx = browser.new_context(viewport={"width": 1440, "height": 1100})
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        fresh(page)
        expect(page.get_by_role("button", name="Sign In", exact=True)).to_be_visible()

        # Wrong password shows a readable error; nothing is created.
        page.get_by_role("button", name="Sign In", exact=True).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("Email").fill(EMAIL)
        dialog.get_by_label("Password").fill("not-the-password")
        dialog.get_by_role("button", name="Sign In", exact=True).last.click()
        expect(dialog.get_by_role("alert")).to_contain_text("don’t match")
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)

        add_part(page, "3001", "Brick 2×4")
        sign_in(page, create=True)
        # First sign-in: this device's labels become the account copy.
        state = wait_saved(page, lambda s: part_ids(s) == ["3001"])
        dialog = page.get_by_role("dialog")
        expect(dialog.get_by_role("status")).to_contain_text("saved")
        expect(dialog.get_by_text("No saved sets yet")).to_be_visible()
        page.keyboard.press("Escape")
        expect(page.get_by_role("button", name=ACCOUNT_BUTTON)).to_be_visible()

        # Edits auto-save: a new label and a preference.
        add_part(page, "3003", "Brick 2×2")
        page.get_by_role("switch", name="Artwork Only", exact=True).click()
        state = wait_saved(page, lambda s: part_ids(s) == ["3001", "3003"] and s["settings"].get("centerArtwork") is True)

        # Save the current labels as a named set.
        page.get_by_role("button", name=ACCOUNT_BUTTON).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_label("Set Name").fill("Drawer 1")
        dialog.get_by_role("button", name="Save Current").click()
        row = dialog.get_by_role("listitem", name="Drawer 1")
        expect(row).to_contain_text("2 labels · 2 parts")

        # Rename it.
        row.get_by_role("button", name="Rename Drawer 1").click()
        dialog.get_by_label("New Name").fill("Drawer A")
        dialog.get_by_role("button", name="Save", exact=True).click()
        row = dialog.get_by_role("listitem", name="Drawer A")
        expect(row).to_be_visible()
        page.keyboard.press("Escape")

        # Clear the labels, then reopen the set.
        page.get_by_role("button", name="Clear All").click()
        page.get_by_role("switch", name="Artwork Only", exact=True).click()
        wait_saved(page, lambda s: part_ids(s) == [] and s["settings"].get("centerArtwork") is False)
        page.get_by_role("button", name=ACCOUNT_BUTTON).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_role("listitem", name="Drawer A").get_by_role("button", name="Open").click()
        expect(dialog).to_have_count(0)
        expect(page.get_by_role("switch", name="Artwork Only", exact=True)).to_be_checked()
        wait_saved(page, lambda s: part_ids(s) == ["3001", "3003"] and s["settings"].get("centerArtwork") is True)

        # Opening over existing labels asks first.
        page.get_by_role("button", name=ACCOUNT_BUTTON).click()
        dialog = page.get_by_role("dialog")
        dialog.get_by_role("listitem", name="Drawer A").get_by_role("button", name="Open").click()
        expect(dialog.get_by_text("Replace your current labels and preferences with this set?")).to_be_visible()
        dialog.get_by_role("button", name="Cancel").click()

        # Sign out keeps this device's labels; a cleared device restores them on sign-in.
        # Sign-out reloads the page to drop the member catalog.
        with page.expect_navigation():
            dialog.get_by_role("button", name="Sign Out").click()
        expect(page.get_by_role("button", name="Sign In", exact=True)).to_be_visible()
        assert page.request.get(f"{URL}/api/account/state").status == 401
        page.evaluate("localStorage.clear()")
        page.reload()
        expect(page.get_by_role("switch", name="Artwork Only", exact=True)).not_to_be_checked()
        sign_in(page)
        expect(page.get_by_role("switch", name="Artwork Only", exact=True)).to_be_checked()
        page.keyboard.press("Escape")
        expect(page.get_by_text("Brick 2×2").first).to_be_visible()

        # A reload while signed in keeps the session and the labels.
        page.reload()
        expect(page.get_by_role("button", name=ACCOUNT_BUTTON)).to_be_visible()

        # ---- device B: has its own labels before signing in ----------------------------
        ctx_b = browser.new_context(viewport={"width": 390, "height": 844})
        page_b = ctx_b.new_page()
        page_b.on("pageerror", lambda e: errors.append(str(e)))
        fresh(page_b)
        page_b.get_by_role("textbox", name="Search Parts").fill("3004")
        page_b.get_by_role("button", name="Add Brick 1×2 3004 to labels", exact=True).click()
        assert page_b.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page_b.get_by_role("button", name="Sign In", exact=True).click()
        dialog = page_b.get_by_role("dialog")
        dialog.get_by_label("Email").fill(EMAIL)
        dialog.get_by_label("Password").fill(PASSWORD)
        dialog.get_by_role("button", name="Sign In", exact=True).last.click()
        expect(dialog.get_by_text(EMAIL, exact=True)).to_be_visible(timeout=15000)
        # The account copy loads; this device's labels are kept as a saved set.
        expect(dialog.get_by_role("listitem").filter(has_text="Labels on this device")).to_contain_text(
            "1 label · 1 part", timeout=10000
        )
        assert part_ids(remote(page_b)) == ["3001", "3003"]

        # Delete the device set.
        device_row = dialog.get_by_role("listitem").filter(has_text="Labels on this device")
        device_row.get_by_role("button", name="Delete", exact=False).first.click()
        dialog.get_by_role("button", name="Delete", exact=True).click()
        expect(device_row).to_have_count(0)
        expect(dialog.get_by_role("listitem")).to_have_count(1)
        assert page_b.evaluate("document.documentElement.scrollWidth<=innerWidth")
        page_b.screenshot(path="/tmp/account-mobile.png")

        # A change on device B reaches device A after a reload.
        page_b.keyboard.press("Escape")
        page_b.get_by_role("radio", name="Labels to Print").click()
        center_b = page_b.get_by_role("switch", name="Artwork Only", exact=True)
        expect(center_b).to_be_checked()
        center_b.click()
        wait_saved(page_b, lambda s: s["settings"].get("centerArtwork") is False)
        page.reload()
        expect(page.get_by_role("switch", name="Artwork Only", exact=True)).not_to_be_checked(timeout=10000)

        page.get_by_role("button", name=ACCOUNT_BUTTON).click()
        page.screenshot(path="/tmp/account-desktop.png")

        # Signed-out API access is refused.
        anon = browser.new_context()
        assert anon.request.get(f"{URL}/api/account/sets").status == 401

        assert not errors, errors
        print("PASS: sign up/in errors, auto-save, saved sets (save/rename/open/confirm/delete), sign out/in restore, second device merge, mobile fit")
        browser.close()


if __name__ == "__main__":
    main()
