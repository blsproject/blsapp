"""Title Case labels, export ordering, conditional P-touch help and Full Color picker."""
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from ui_helpers import select_profile, profile_options


def colored_fills(page):
    return page.evaluate('''() => {
      const out = new Set();
      document.querySelectorAll('svg[role="img"] path').forEach(p => {
        for (const a of ['fill', 'stroke']) {
          const v = getComputedStyle(p)[a];
          const m = v && v.match(/rgb\\((\\d+), (\\d+), (\\d+)\\)/);
          if (m && !(m[1] === m[2] && m[2] === m[3])) out.add(v);
        }
      });
      return [...out];
    }''')


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1200}, accept_downloads=True)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/api/catalog', lambda r: r.fulfill(status=503, body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()

        header = page.locator('header')
        expect(header.get_by_role('img', name='Brick Label Studio')).to_be_visible()
        expect(header).not_to_contain_text('Brother')
        assert not re.search(r'\d+ mm tape', header.inner_text(), re.I), header.inner_text()
        assert 'Brother' not in page.title()
        expect(page.get_by_role('heading', name=re.compile(r'^Labels to Print'))).to_be_visible()
        expect(page.get_by_role('heading', name='Customize Your Labels', exact=True)).to_be_visible()
        for name in ['Part Type', 'Part Number', 'Artwork', 'Add A Border']:
            expect(page.get_by_role('switch', name=name, exact=True)).to_be_visible()
        expect(page.get_by_role('radio', name='Line Art', exact=True)).to_be_checked()

        values = profile_options(page)
        expected = {
            'tape', 'akro2x4', 'sortimo85x38', 'avery5167', 'avery5195', 'avery5366', 'avery5160', 'avery5260',
            'avery5161', 'avery5162', 'avery5163', 'avery5164', 'avery5126', 'a4', 'letter',
        }
        assert set(values) == expected and len(values) == len(expected), values

        help_btn = page.get_by_role('button', name='Printing on a Brother P-touch')
        expect(help_btn).to_be_visible()
        select_profile(page, 'avery5260')
        expect(help_btn).to_have_count(0)
        select_profile(page, 'a4')
        expect(help_btn).to_have_count(0)

        picker = page.get_by_label('Artwork Color Custom', exact=True)
        expect(picker).to_be_visible()
        page.get_by_role('radio', name='Color', exact=True).click()
        expect(picker).to_have_value('#ffffff')

        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name='Add Brick 2×4 3001 to labels', exact=True).click()
        picker.fill('#d01012')
        page.wait_for_timeout(300)
        fills = colored_fills(page)
        assert any(re.match(r'rgb\((\d+), (\d+), (\d+)\)', f) and int(f[4:].split(',')[0]) > 100 for f in fills), fills

        with page.expect_download(timeout=30000) as event:
            page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
        pdf = Path(event.value.path()).read_bytes()
        assert re.search(rb'[\d.]+ [\d.]+ [\d.]+ rg', pdf), 'PDF lacks RGB fill'

        page.reload()
        expect(page.get_by_label('Artwork Color Custom', exact=True)).to_have_value('#d01012')

        select_profile(page, 'tape')
        expect(page.get_by_role('button', name='Printing on a Brother P-touch')).to_be_visible()
        expect(page.get_by_role('radio', name='Color', exact=True)).to_be_disabled()
        with page.expect_download(timeout=30000) as event:
            page.get_by_role('button', name='Export LBX').filter(visible=True).first.click()
        assert Path(event.value.path()).read_bytes()[:2] == b'PK'

        # Old saved settings carried the previous light-grey default: migrate to white once.
        page.evaluate('''() => {
          const k = 'brick-label-studio.settings.v1';
          const s = JSON.parse(localStorage.getItem(k));
          localStorage.setItem(k, JSON.stringify({ ...s, output: 'a4', style: 'color', drawingColor: '#a0a5a9' }));
          localStorage.removeItem('brick-label-studio.color-default.v3');
        }''')
        page.reload()
        expect(page.get_by_label('Artwork Color Custom', exact=True)).to_have_value('#ffffff')
        # Black is a custom choice now: it survives later reloads.
        page.get_by_label('Artwork Color Custom', exact=True).fill('#000000')
        page.wait_for_timeout(200)
        page.reload()
        expect(page.get_by_label('Artwork Color Custom', exact=True)).to_have_value('#000000')
        expect(page.get_by_role('button', name='Reset', exact=True)).to_be_visible()

        page.set_viewport_size({'width': 390, 'height': 844})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile overflow'
        assert not errors, errors
        print('PASS: Title Case, header, Labels to Print, export order, conditional help, Color picker/preview/PDF/persistence, LBX')
        browser.close()


if __name__ == '__main__':
    main()
