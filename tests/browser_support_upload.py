"""Run against the dev server: uv run python tests/browser_support_upload.py.

Covers the settings-panel reorder, donation entry points, post-export thanks
dialog, interface text size, uploaded artwork (PNG + SVG) through preview and
PDF/LBX export, and Reset to Default.
"""
import os
import re
import struct
import zlib
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from ui_helpers import disable_brand_label, select_profile, sign_up

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
THANKS = ('Brick Label Studio is a free, independent tool built for builders, collectors, and sorters. '
          'If it saved you time organizing your collection today, consider buying me a coffee to help '
          'cover hosting costs, fund new features, and continue improving development!')
DONATE_URL = 'https://buymeacoffee.com/bricklabelstudio'


SETTINGS = 'Interface & Accessibility Settings'


def set_text_size(page, name, group='Interface Text Size'):
    page.locator('header').get_by_role('button', name=SETTINGS, exact=True).click()
    dialog = page.get_by_role('dialog', name=SETTINGS)
    dialog.get_by_role('radiogroup', name=group, exact=True).get_by_role('radio', name=name, exact=True).click()
    dialog.get_by_role('button', name='Done').click()
    expect(dialog).to_have_count(0)


def png(w: int, h: int) -> bytes:
    """White canvas with a dark-red rectangle in the middle (forces a crop)."""
    rows = b''
    for y in range(h):
        row = b'\x00'
        for x in range(w):
            inside = w // 4 <= x < 3 * w // 4 and h // 3 <= y < 2 * h // 3
            row += b'\x99\x11\x11' if inside else b'\xff\xff\xff'
        rows += row

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


SVG = b'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><circle cx="30" cy="30" r="28" fill="#1f6feb"/><rect x="62" y="2" width="56" height="56" fill="#111"/></svg>'


def main():
    errors = []
    out = Path('.cache/support-test')
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        # BLS_CHROMIUM_PATH optionally points at an installed Chromium when the
        # Playwright-managed browser build is unavailable in the sandbox.
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        page = browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        page.evaluate('localStorage.clear()')
        page.reload()
        disable_brand_label(page)

        # 1/3: P-touch help sits directly under Tape Width, which has no "(mm)".
        select_profile(page, 'tape')
        expect(page.get_by_text('Tape Width (mm)')).to_have_count(0)
        order = page.evaluate("""() => {
          const labels = [...document.querySelectorAll('aside *')].filter(e => e.children.length === 0 || e.tagName === 'BUTTON');
          const idx = t => labels.findIndex(e => e.textContent.trim() === t);
          return [idx('Tape Width'), idx('Printing on a Brother P-touch'), idx('Tape Print Layout')];
        }""")
        assert order[0] >= 0 and order[0] < order[1] < order[2], order

        # Header: Home (icon only), About, Stats, Settings (icon), Donate, Sign In last.
        header = page.locator('header')
        names = header.locator('a[aria-label], button[aria-label]').evaluate_all(
            "els => els.filter(e => e.offsetParent).map(e => e.getAttribute('aria-label'))")
        assert names == ['Home', 'About', 'Stats', SETTINGS, 'Donate', 'Sign In'], names
        expect(header.get_by_role('button', name='Export', exact=False)).to_have_count(0)
        expect(header.get_by_role('button', name='Print Preview')).to_have_count(0)
        assert header.get_by_role('link', name='Home').inner_text().strip() == ''
        assert header.get_by_role('link', name='Home').get_attribute('href') == 'https://bricklabelstudio.com'
        logo_link = header.locator('a:has(img[alt="Brick Label Studio"])')
        assert logo_link.get_attribute('href') == 'https://bricklabelstudio.com'
        export_bg = page.locator('aside').get_by_role('button', name='Export LBX').evaluate('e => getComputedStyle(e).backgroundColor')
        assert header.get_by_role('button', name='Donate').evaluate('e => getComputedStyle(e).backgroundColor') == export_bg == 'rgb(0, 107, 154)', export_bg
        sizes = header.locator('a:not(:has(img)), button').evaluate_all(
            "els => [...new Set(els.filter(e => e.offsetParent).map(e => getComputedStyle(e).fontSize))]")
        assert sizes == ['16px'], sizes
        expect(header.locator('img[src*="minifig"]')).to_have_count(0)
        # Sidebar no longer hosts the text-size control; brand label toggle is hidden.
        expect(page.locator('aside').get_by_role('radiogroup', name='Interface Text Size')).to_have_count(0)
        expect(page.get_by_role('switch', name='Brick Label Studio Label')).to_have_count(0)
        # Guests: no artwork upload, new sign-in pitch.
        expect(page.get_by_role('heading', name='Your Own Artwork')).to_have_count(0)
        expect(page.locator('[data-testid="artwork-upload-input"]')).to_have_count(0)
        expect(page.get_by_text('Sign in for a larger catalog of over 20,000 parts w/ images, the ability to upload your own artwork, create a list of favorite parts, and more.')).to_be_visible()

        # 2: Donate opens a modal mirroring the About page's "Help Support Brick Label Studio" section.
        header.get_by_role('button', name='Donate').click()
        expect(header.get_by_role('button', name='Donate').locator('svg.lucide-hand-coins')).to_have_count(1)
        dialog = page.get_by_role('dialog', name='Help Support Brick Label Studio')
        expect(dialog).to_contain_text('I’d love to keep Brick Label Studio completely free—and for now, it is.')
        expect(dialog).to_contain_text('consider tossing a few bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue improving development!')
        expect(dialog.locator('em', has_text='very quickly')).to_have_count(1)
        expect(dialog.locator('div.bg-sky-50')).to_have_count(0)  # no header icon badge
        link = dialog.get_by_role('link', name='Studio Tip Jar')
        assert link.get_attribute('href') == DONATE_URL and link.get_attribute('target') == '_blank'
        page.wait_for_timeout(600)  # let the open animation settle before measuring
        assert link.bounding_box()['height'] >= 48
        expect(link.locator('svg.lucide-hand-coins')).to_have_count(1)
        expect(link.locator('svg.lucide-coffee')).to_have_count(0)
        art = dialog.locator('img[src="/bls-donate-joe-transparent.png"]')
        expect(art).to_be_visible()
        assert art.evaluate('i => i.complete && i.naturalWidth') == 448
        assert art.bounding_box()['x'] > link.bounding_box()['x'] + link.bounding_box()['width'] - 1
        page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)

        # About opens inside the catalog area; Back restores the catalog without losing labels.
        header.get_by_role('button', name='About', exact=True).click()
        expect(page).not_to_have_url(re.compile(r'/about$'))
        expect(page.get_by_role('heading', name='The Basics and How it Works', exact=True)).to_be_visible()
        assert page.get_by_role('link', name='bricklabelstudio@gmail.com').get_attribute('href') == 'mailto:bricklabelstudio@gmail.com'
        assert page.get_by_role('link', name='Studio Tip Jar').first.get_attribute('href') == DONATE_URL
        page.screenshot(path=str(out / 'about.png'))
        page.get_by_role('button', name='Back to Label Studio', exact=True).click()
        expect(page.get_by_role('heading', name='The Basics and How it Works', exact=True)).to_have_count(0)
        expect(header.get_by_role('button', name=SETTINGS, exact=True)).to_be_visible()

        # 7: interface text size zooms UI only and persists.
        set_text_size(page, 'Largest')
        assert page.evaluate('document.documentElement.style.zoom') == '1.4'
        assert page.evaluate("localStorage.getItem('brick-label-studio.access-scale.v1')") == '3'
        page.reload()
        assert page.evaluate('document.documentElement.style.zoom') == '1.4'
        set_text_size(page, 'Default')
        assert page.evaluate('document.documentElement.style.zoom') == ''

        # Settings header button is icon-only (lucide sprocket).
        ts_btn = header.get_by_role('button', name=SETTINGS, exact=True)
        assert ts_btn.inner_text().strip() == '', ts_btn.inner_text()
        expect(ts_btn.locator('svg.lucide-settings')).to_have_count(1)

        # Interface Text Color: Light (default, grey hierarchy) or Dark (black text); persists, UI only.
        grey = page.locator('aside .text-zinc-500:visible').first
        assert page.evaluate('document.documentElement.dataset.uiInk') is None
        assert grey.evaluate('e => getComputedStyle(e).color') != 'rgb(0, 0, 0)'
        assert page.evaluate('getComputedStyle(document.body).color') != 'rgb(0, 0, 0)'
        # White text on dark/accent controls is untouched.
        assert header.get_by_role('button', name='Donate').evaluate('e => getComputedStyle(e).color') == 'oklch(0.99 0 0)'
        page.screenshot(path=str(out / 'ink-dark.png'))
        header.get_by_role('button', name=SETTINGS, exact=True).click()
        dialog = page.get_by_role('dialog', name=SETTINGS)
        ink_group = dialog.get_by_role('radiogroup', name='Interface Text Color')
        expect(ink_group.get_by_role('radio')).to_have_count(2)
        assert [t.split()[-1] for t in ink_group.get_by_role('radio').all_inner_texts()] == ['Light', 'Dark']
        expect(ink_group.get_by_role('radio', name='Default')).to_have_count(0)
        expect(ink_group.get_by_role('radio', name='Black')).to_have_count(0)
        expect(ink_group.get_by_role('radio', name='Light')).to_have_attribute('aria-checked', 'true')
        expect(ink_group.get_by_role('radio', name='Dark')).to_have_attribute('aria-checked', 'false')
        dialog.get_by_role('button', name='Done').click()
        set_text_size(page, 'Light', 'Interface Text Color')
        assert page.evaluate('document.documentElement.dataset.uiInk || null') is None
        assert page.evaluate("localStorage.getItem('brick-label-studio.ui-ink.v1')") is None
        assert grey.evaluate('e => getComputedStyle(e).color') != 'rgb(0, 0, 0)'
        page.screenshot(path=str(out / 'ink-light.png'))
        header.get_by_role('button', name=SETTINGS, exact=True).click()
        dialog = page.get_by_role('dialog', name=SETTINGS)
        ink_group = dialog.get_by_role('radiogroup', name='Interface Text Color')
        ink_group.get_by_role('radio', name='Dark', exact=True).click()
        dialog.get_by_role('button', name='Done').click()
        assert page.evaluate('document.documentElement.dataset.uiInk') == 'dark'
        assert page.evaluate("localStorage.getItem('brick-label-studio.ui-ink.v1')") == 'dark'
        assert grey.evaluate('e => getComputedStyle(e).color') == 'rgb(0, 0, 0)'
        page.reload()
        assert page.evaluate('document.documentElement.dataset.uiInk') == 'dark'
        header.get_by_role('button', name=SETTINGS, exact=True).click()
        dialog = page.get_by_role('dialog', name=SETTINGS)
        ink_group = dialog.get_by_role('radiogroup', name='Interface Text Color')
        expect(ink_group.get_by_role('radio', name='Dark')).to_have_attribute('aria-checked', 'true')
        assert dialog.locator('h3').all_inner_texts() == ['Text Size', 'Text Color'], dialog.locator('h3').all_inner_texts()
        page.wait_for_timeout(600)
        page.screenshot(path=str(out / 'text-dialog.png'))
        ink_group.get_by_role('radio', name='Light', exact=True).click()
        dialog.get_by_role('button', name='Done').click()
        assert page.evaluate('document.documentElement.dataset.uiInk') is None
        assert page.evaluate("localStorage.getItem('brick-label-studio.ui-ink.v1')") is None
        assert grey.evaluate('e => getComputedStyle(e).color') != 'rgb(0, 0, 0)'

        # 8: members can upload PNG and SVG artwork.
        sign_up(page)
        avatar = header.locator('button[aria-label^="Account "] span').first
        assert avatar.evaluate('e => getComputedStyle(e).backgroundColor') == 'rgb(0, 107, 154)'
        expect(page.get_by_role('heading', name='Your Own Artwork')).to_be_visible()
        upload = page.locator('[data-testid="artwork-upload-input"]')
        upload.set_input_files({'name': 'my_bin-logo.png', 'mimeType': 'image/png', 'buffer': png(200, 120)})
        tile = page.get_by_role('button', name='Add my bin logo (uploaded artwork) to labels')
        expect(tile).to_be_visible()
        upload.set_input_files({'name': 'shapes.svg', 'mimeType': 'image/svg+xml', 'buffer': SVG})
        expect(page.get_by_role('button', name='Add shapes (uploaded artwork) to labels')).to_be_visible()
        # Cropped PNG: 100x40 content + 2% pad on each side.
        dims = page.evaluate("JSON.parse(localStorage.getItem('brick-label-studio.custom-artwork.v1')).map(a => [a.w, a.h, a.src.slice(0, 20)])")
        assert dims[0][0] in range(100, 106) and dims[0][1] in range(40, 46), dims
        assert dims[1][2].startswith('data:image/svg+xml'), dims  # uncropped SVG stays vector on screen
        expect(page.locator('aside svg image')).not_to_have_count(0)
        page.get_by_role('button', name='Remove Label').first.wait_for()

        # Invalid upload is rejected with a message, not a crash.
        upload.set_input_files({'name': 'notes.txt', 'mimeType': 'text/plain', 'buffer': b'hello'})
        expect(page.get_by_text('Choose an image')).to_be_visible()

        # 6: export LBX (tape) → thanks dialog.
        with page.expect_download() as dl:
            page.locator('aside').get_by_role('button', name='Export LBX').click()
        dl.value.save_as(out / 'labels.lbx')
        dialog = page.get_by_role('dialog', name='Your labels are ready!')
        expect(dialog).to_be_visible()
        expect(dialog).to_contain_text(THANKS)
        tip = dialog.get_by_role('link', name='Studio Tip Jar')
        expect(tip).to_be_visible()
        assert tip.get_attribute('href') == DONATE_URL
        expect(tip.locator('svg.lucide-hand-coins')).to_have_count(1)
        expect(dialog.locator('svg.lucide-coffee')).to_have_count(0)
        expect(dialog.get_by_role('button', name='Maybe Later')).to_have_count(0)
        logo = dialog.locator('img[src="/bls-animated-logo.gif"]')
        expect(logo).to_be_visible()
        assert logo.evaluate('i => i.complete && i.naturalWidth') == 422
        assert dialog.get_by_role('heading').evaluate('e => parseFloat(getComputedStyle(e).fontSize)') >= 22
        page.keyboard.press('Escape')
        expect(dialog).to_have_count(0)
        assert (out / 'labels.lbx').stat().st_size > 1000

        # PDF export embeds the images.
        select_profile(page, 'letter')
        with page.expect_download() as dl:
            page.locator('aside').get_by_role('button', name='Export PDF').click()
        dl.value.save_as(out / 'labels.pdf')
        pdf = (out / 'labels.pdf').read_bytes()
        assert pdf.count(b'/Subtype /Image') == 2, pdf.count(b'/Subtype /Image')
        page.get_by_role('dialog', name='Your labels are ready!').get_by_role('button', name='Close').click()

        # Dialogs still fit the viewport at the largest interface size.
        set_text_size(page, 'Largest')
        page.locator('aside').get_by_role('button', name='Export PDF').click()
        box = page.get_by_role('dialog', name='Your labels are ready!').bounding_box()
        assert box and box['y'] >= 0 and box['y'] + box['height'] <= 1000 * 1.0 + 1, box
        page.screenshot(path=str(out / 'thanks-largest.png'))
        page.get_by_role('dialog', name='Your labels are ready!').get_by_role('button', name='Close').click()

        # 4: Reset to Default clears everything after confirmation.
        set_text_size(page, 'Light', 'Interface Text Color')
        page.once('dialog', lambda d: d.accept())
        page.get_by_role('button', name='Reset to Default').click()
        page.wait_for_load_state('load')
        expect(page.get_by_text('No Labels Yet')).to_be_visible()
        keys = page.evaluate("Object.keys(localStorage).filter(k => k.startsWith('brick-label-studio.') && k !== 'brick-label-studio.settings.v1' && k !== 'brick-label-studio.queue.v1' && k !== 'brick-label-studio.color-default.v3' && k !== 'brick-label-studio.brand-label-on.v1' && k !== 'brick-label-studio.recents.v1')")
        assert keys == [], keys
        assert page.evaluate('document.documentElement.style.zoom') == ''
        assert page.evaluate('document.documentElement.dataset.uiInk') is None
        expect(page.get_by_role('button', name='Add my bin logo (uploaded artwork) to labels')).to_have_count(0)

        browser.close()
    assert not errors, errors
    print('browser_support_upload: ok')


if __name__ == '__main__':
    main()
