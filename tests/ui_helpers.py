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
    page.add_locator_handler(dialog, lambda: dialog.get_by_role('button', name='Maybe Later').click())


def disable_brand_label(page):
    """Turn off the appended brand label so tests can assert exact label counts."""
    page.evaluate("""() => {
      const key = 'brick-label-studio.settings.v1';
      const cur = JSON.parse(localStorage.getItem(key) || '{}');
      localStorage.setItem(key, JSON.stringify({ ...cur, brandLabel: false }));
    }""")
    page.reload()
