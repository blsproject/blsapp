"""Label element toggles (Part Name / Size / Number / Drawing) and Small/Medium/Large sizes."""
import os
from playwright.sync_api import sync_playwright, expect


def preview_texts(page):
    return page.evaluate('''() => {
      const svg = document.querySelector('aside svg[role="img"]');
      return [...svg.querySelectorAll('text')].map(t => ({ text: t.textContent, size: parseFloat(t.getAttribute('font-size')) }));
    }''')


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1300})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/api/catalog', lambda r: r.fulfill(status=503, body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        page.get_by_role('textbox', name='Search Parts').fill('3001')
        page.get_by_role('button', name='Add Brick 2×4 (3001) to labels', exact=True).click()
        page.wait_for_timeout(400)

        for name in ['Part Drawing', 'Part Name', 'Part Size', 'Part Number']:
            expect(page.get_by_role('switch', name=name, exact=True)).to_be_checked()
            group = page.get_by_role('radiogroup', name=f'{name} Size', exact=True)
            expect(group.get_by_role('radio', name='Medium', exact=True)).to_be_checked()

        texts = [t['text'] for t in preview_texts(page)]
        assert texts == ['Brick', '2 x 4', '3001'], texts

        page.get_by_role('switch', name='Part Name', exact=True).click()
        page.wait_for_timeout(200)
        texts = [t['text'] for t in preview_texts(page)]
        assert texts == ['2 x 4', '3001'], texts
        expect(page.get_by_role('radiogroup', name='Part Name Size', exact=True).get_by_role('radio', name='Large')).to_be_disabled()

        before = {t['text']: t['size'] for t in preview_texts(page)}
        size_group = page.get_by_role('radiogroup', name='Part Size Size', exact=True)
        size_group.get_by_role('radio', name='Small', exact=True).click()
        page.wait_for_timeout(200)
        after = {t['text']: t['size'] for t in preview_texts(page)}
        assert after['2 x 4'] < before['2 x 4'], (before, after)
        size_group.get_by_role('radio', name='Large', exact=True).click()
        page.wait_for_timeout(200)
        large = {t['text']: t['size'] for t in preview_texts(page)}
        assert large['2 x 4'] >= before['2 x 4'], (before, large)

        page.reload()
        expect(page.get_by_role('switch', name='Part Name', exact=True)).not_to_be_checked()
        expect(page.get_by_role('radiogroup', name='Part Size Size', exact=True).get_by_role('radio', name='Large')).to_be_checked()

        page.set_viewport_size({'width': 390, 'height': 844})
        page.get_by_role('radio', name='Labels to Print').click()
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile overflow'
        assert not errors, errors
        print('PASS: element toggles, Part Name off keeps Part Size, S/M/L sizing, persistence, mobile')
        browser.close()


if __name__ == '__main__':
    main()
