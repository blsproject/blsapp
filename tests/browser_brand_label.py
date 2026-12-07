"""Brand label: appended to LBX/PDF exports, visible in Print Preview, can be turned off.

Run against the dev server: uv run python tests/browser_brand_label.py
"""
import io
import os
import re
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks, select_profile, sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
BRAND = 'BrickLabelStudio.com'
ADD_3001 = re.compile(r'^Add Brick 2 ?[×x] ?4 \(3001\) to labels$')


def export(page, name):
    with page.expect_download() as result:
        page.get_by_role('button', name=re.compile('^' + re.escape(name))).first.click()
    return Path(result.value.path()).read_bytes()


def lbx_text(content: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        return ''.join(archive.read(n).decode('utf-8', 'ignore') for n in archive.namelist() if n.endswith('.xml'))


def main():
    errors = []
    out = Path('.cache/brand-test')
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        auto_dismiss_thanks(page)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        page.evaluate('localStorage.clear()')
        page.reload()

        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name=ADD_3001).click()
        # Always on for guests: no toggle in the settings panel.
        expect(page.get_by_role('switch', name='Brick Label Studio Label')).to_have_count(0)

        # Tape (LBX): brand text is in the label XML, and Print Preview's last page shows it.
        lbx = export(page, 'Export LBX')
        (out / 'tape.lbx').write_bytes(lbx)
        xml = lbx_text(lbx)
        assert BRAND in xml and 'Printed at' in xml, 'brand text missing from LBX'
        page.get_by_role('button', name='Print Preview', exact=True).first.click()
        dialog = page.get_by_role('dialog')
        expect(dialog.get_by_text('Page 1 of 2')).to_be_visible()
        dialog.get_by_role('button', name='Next Page').click()
        expect(dialog.get_by_text('Page 2 of 2')).to_be_visible()
        expect(dialog.locator('svg image')).to_have_count(1)
        dialog.screenshot(path=str(out / 'tape-preview.png'))
        page.keyboard.press('Escape')

        # Avery 5167: brand takes the next slot on the sheet; PDF embeds the logo JPEG.
        select_profile(page, 'avery5167')
        pdf = export(page, 'Export PDF')
        assert b'/DCTDecode' in pdf and BRAND.encode() in pdf, 'brand missing from Avery PDF'
        page.get_by_role('button', name='Print Preview', exact=True).first.click()
        dialog = page.get_by_role('dialog')
        expect(dialog.get_by_text('Page 1 of 1')).to_be_visible()
        dialog.screenshot(path=str(out / 'avery-preview.png'))
        page.keyboard.press('Escape')

        # A brandLabel:false left over from the old toggle is switched back on once.
        select_profile(page, 'tape')
        page.evaluate("""() => {
          const key = 'brick-label-studio.settings.v1';
          localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), brandLabel: false }));
          localStorage.removeItem('brick-label-studio.brand-label-on.v1');
        }""")
        page.reload()
        assert BRAND in lbx_text(export(page, 'Export LBX'))
        assert page.evaluate("JSON.parse(localStorage.getItem('brick-label-studio.settings.v1')).brandLabel") is True

        # Guests can't opt out: a stored/imported brandLabel:false (migration already done) still prints it.
        page.evaluate("""() => {
          const key = 'brick-label-studio.settings.v1';
          localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), brandLabel: false }));
        }""")
        page.reload()
        expect(page.get_by_role('switch', name='Brick Label Studio Label')).to_have_count(0)
        assert BRAND in lbx_text(export(page, 'Export LBX')), 'guest opt-out must be ignored'

        # Members: the admin switch arrives via /api/account/me. Patch the live response
        # instead of flipping the real (shared) switch.
        gate = {'on': True}

        def patch_me(route):
            res = route.fetch()
            body = res.json()
            body['brandLabelChoice'] = gate['on']
            route.fulfill(response=res, json=body)

        page.route('**/api/account/me', patch_me)
        page.evaluate('localStorage.clear()')
        page.reload()
        sign_up(page)
        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name=ADD_3001).click()
        toggle = page.get_by_role('switch', name='Brick Label Studio Label')
        expect(toggle).to_be_checked()
        expect(page.get_by_text('Thanks for spreading the word!')).to_be_visible()
        toggle.click()
        expect(toggle).not_to_be_checked()
        expect(page.get_by_text('No brand label is added to your prints.')).to_be_visible()
        xml = lbx_text(export(page, 'Export LBX'))
        assert BRAND not in xml, 'member opt-out ignored while the switch is on'
        page.get_by_role('button', name='Print Preview', exact=True).first.click()
        expect(page.get_by_role('dialog').get_by_text('Page 1 of 1')).to_be_visible()
        page.keyboard.press('Escape')

        # Admin turns the switch off: toggle disappears, brand prints again, choice is kept.
        gate['on'] = False
        page.reload()
        # Wait for the member to load, otherwise "no toggle" would pass trivially.
        expect(page.locator('header button[aria-label^="Account:"]')).to_be_visible(timeout=15000)
        expect(toggle).to_have_count(0)
        assert BRAND in lbx_text(export(page, 'Export LBX')), 'paused opt-out must print the brand'
        assert page.evaluate("JSON.parse(localStorage.getItem('brick-label-studio.settings.v1')).brandLabel") is False

        # Switch back on: the saved choice resumes.
        gate['on'] = True
        page.reload()
        expect(toggle).not_to_be_checked(timeout=15000)
        assert BRAND not in lbx_text(export(page, 'Export LBX'))

        assert not errors, errors
        print('PASS: brand label in LBX + preview, Avery PDF logo, old opt-out migrated, guests always branded, '
              'member toggle gated by admin switch (hide / pause / resume), no JS errors')
        browser.close()


if __name__ == '__main__':
    main()
