"""Shared helpers for the Playwright browser tests."""

from playwright.sync_api import expect

# Profiles that own a one-tap tile in "Select a Print Profile".
TILE_PROFILES = {
    "tape": "Brother P-touch",
    "avery5167": "Avery 5167",
    "avery5195": "Avery 5195",
    "avery5160": "Avery 5160",
    "avery4150": "Avery 4150",
    "avery5163": "Avery 5163",
    "a4": "A4 Sheet",
    "letter": "Letter Sheet",
}


def select_profile(page, value: str):
    """Choose a print profile through its tile, or through "Other" for the rest."""
    tiles = page.get_by_role("group", name="Print Profile Thumbnails")
    if value in TILE_PROFILES:
        tile = tiles.get_by_role("button", name=TILE_PROFILES[value], exact=False)
        tile.click()
        expect(tile).to_have_attribute("aria-pressed", "true")
        return
    tiles.get_by_role("button", name="More Print Profiles", exact=True).click()
    box = page.get_by_role("combobox", name="Select a Print Profile")
    expect(box).to_be_visible()
    box.select_option(value)
    expect(box).to_have_value(value)


def profile_options(page):
    """Option values in the "Other" dropdown, opening it first."""
    tiles = page.get_by_role("group", name="Print Profile Thumbnails")
    tiles.get_by_role("button", name="More Print Profiles", exact=True).click()
    box = page.get_by_role("combobox", name="Select a Print Profile")
    expect(box).to_be_visible()
    return box.locator("option").evaluate_all("o => o.map(x => x.value)")


def auto_dismiss_thanks(page):
    """Close the post-export donation dialog whenever it blocks an action."""
    dialog = page.get_by_role('dialog', name='Your labels are ready!')
    page.add_locator_handler(dialog, lambda: dialog.get_by_role('button', name='Close').click())


def sign_up(page, password='Brick-test-4521'):
    """Create a fresh member account (page must be on http://localhost) and close the dialog."""
    import time
    email = f"bls-test-{int(time.time() * 1000)}@example.com"
    page.locator('header button[aria-label="Sign In"]').click()
    dialog = page.get_by_role('dialog')
    dialog.get_by_role('tab', name='Create Account').click()
    dialog.get_by_label('Name').fill('Test Builder')
    dialog.get_by_label('Email').fill(email)
    dialog.get_by_label('Password').fill(password)
    dialog.get_by_role('button', name='Create Account', exact=True).last.click()
    expect(dialog.get_by_text(email, exact=True)).to_be_visible(timeout=15000)
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    return email


def disable_brand_label(page):
    """Turn off the appended brand label so tests can assert exact label counts.
    Guests can't hide the brand label in the product; the dev-server-only key
    `brick-label-studio.test.no-brand` lets these tests keep brandLabel:false
    (it is compiled out of production builds). The one-time migration key is
    pre-set so the app keeps the test override."""
    page.evaluate("""() => {
      const key = 'brick-label-studio.settings.v1';
      const cur = JSON.parse(localStorage.getItem(key) || '{}');
      localStorage.setItem(key, JSON.stringify({ ...cur, brandLabel: false }));
      localStorage.setItem('brick-label-studio.brand-label-on.v1', '1');
      localStorage.setItem('brick-label-studio.test.no-brand', '1');
    }""")
    page.reload()
