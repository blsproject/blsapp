"""Shared helpers for the Playwright browser tests."""

from axe_playwright_python.sync_playwright import Axe
from playwright.sync_api import expect

# WCAG 2.0/2.1 A and AA rules. Critical and serious findings fail a test; lower
# impacts are printed so they stay visible without blocking the run.
A11Y_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]
A11Y_BLOCKING = ("critical", "serious")


def check_a11y(page, label: str, exclude: tuple[str, ...] = ()) -> None:
    """Run axe on the current page state and fail on critical or serious violations.

    ``label`` names the state in the failure message. ``exclude`` lists axe rule ids
    to skip for this check only; each use should be justified at the call site.
    """
    options = {"runOnly": {"type": "tag", "values": A11Y_TAGS}, "resultTypes": ["violations", "incomplete"]}
    if exclude:
        options["rules"] = {rule: {"enabled": False} for rule in exclude}
    results = Axe().run(page, context="body", options=options).response
    violations = results["violations"]
    for v in results.get("incomplete", []):
        if v["id"] == "color-contrast":
            print(f"a11y [{label}] manual contrast review ({len(v['nodes'])} nodes)")
    for v in violations:
        if v["impact"] not in A11Y_BLOCKING:
            print(f"a11y [{label}] {v['impact']}: {v['id']} ({len(v['nodes'])} nodes)")
    blocking = [v for v in violations if v["impact"] in A11Y_BLOCKING]
    if blocking:
        lines = [
            f"  {v['impact']} {v['id']}: {v['help']} ({len(v['nodes'])} nodes)"
            + "".join(f"\n    {n['target']} {n['html'][:200]}" for n in v["nodes"][:3])
            for v in blocking
        ]
        raise AssertionError(f"accessibility [{label}]:\n" + "\n".join(lines))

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
    tiles.get_by_role("button", name="More… Print Profiles", exact=True).click()
    box = page.get_by_role("combobox", name="Select a Print Profile")
    expect(box).to_be_visible()
    box.select_option(value)
    expect(box).to_have_value(value)


def profile_options(page):
    """Option values in the "Other" dropdown, opening it first."""
    tiles = page.get_by_role("group", name="Print Profile Thumbnails")
    tiles.get_by_role("button", name="More… Print Profiles", exact=True).click()
    box = page.get_by_role("combobox", name="Select a Print Profile")
    expect(box).to_be_visible()
    return box.locator("option").evaluate_all("o => o.map(x => x.value)")


def auto_dismiss_thanks(page):
    """Close the post-export donation dialog whenever it blocks an action."""
    dialog = page.get_by_role('dialog', name='Your labels are ready!')
    page.add_locator_handler(dialog, lambda: dialog.get_by_role('button', name='Close').click())


_CREATED_EMAILS: list[str] = []


def _remove_created_members() -> None:
    """Run at process exit: remove only the members this process created. Never raises."""
    if not _CREATED_EMAILS:
        return
    try:
        from member_cleanup import cleanup_members

        removed = cleanup_members(_CREATED_EMAILS)
        print(f"test cleanup: removed {removed} member account(s)")
    except Exception as exc:  # noqa: BLE001 - report, do not hide the test result
        print(f"test cleanup FAILED ({type(exc).__name__}); remove {len(_CREATED_EMAILS)} bls-test accounts manually")


def sign_up(page, password='Brick-test-4521'):
    """Create a fresh member account (page must be on http://localhost) and return to the catalog.

    The account is removed from the live database when the test process exits.
    """
    import atexit
    import time
    email = f"bls-test-{int(time.time() * 1000)}@example.com"
    if not _CREATED_EMAILS:
        atexit.register(_remove_created_members)
    _CREATED_EMAILS.append(email)
    page.locator('header button[aria-label="Sign In"]').click()
    # Sign In opens the in-page account view (a labelled region), not a modal dialog.
    account = page.get_by_role('region', name='Account', exact=True)
    account.get_by_role('tab', name='Create Account', exact=True).click()
    account.get_by_label('Name', exact=True).fill('Test Builder')
    account.get_by_label('Email', exact=True).fill(email)
    # The hint "At least 8 characters." is part of the input's accessible name, so match the prefix.
    account.get_by_label('Password').fill(password)
    account.get_by_role('button', name='Create Account', exact=True).last.click()
    expect(account.get_by_text(email, exact=True)).to_be_visible(timeout=15000)
    account.get_by_role('button', name='Back to Parts Catalog').click()
    expect(page.get_by_role('region', name='Account', exact=True)).to_have_count(0)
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
