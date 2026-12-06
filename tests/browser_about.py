"""About page: navigation, content, artwork, persisted preferences and phone layout."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
LEDE = lambda page: page.get_by_text('Brick Label Studio is a free, independent label generator built for LEGO® builders, collectors, and sorters—making it easy to design, customize, and batch-print clean storage labels for every bin in your collection.')
HEADINGS = [
    'The Basics and How it Works', 'Fine-Tune Your Labels in Real Time', 'Sign Up for a Free Account',
    'Help Support Brick Label Studio', 'Kudos & Acknowledgements',
]


def main():
    out = Path('.cache/about-test')
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        # BLS_CHROMIUM_PATH optionally points at an installed Chromium when the
        # Playwright-managed browser build is unavailable in the sandbox.
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.goto(URL)
        search = page.get_by_placeholder('Search by name or part number', exact=False)
        search.fill('3001')
        page.locator('header').get_by_role('button', name='About', exact=True).click()
        expect(page).to_have_url(URL + '/')
        expect(page.locator('#catalog-area').get_by_role('heading', name='About This Project', exact=True)).to_be_focused()
        expect(LEDE(page)).to_be_visible()
        expect(page.get_by_role('heading', name='Customize Your Labels', exact=True)).to_be_visible()
        expect(page.locator('header')).to_have_count(1)
        expect(search).to_be_hidden()
        page.get_by_role('button', name='Back to Parts Catalog').click()
        expect(search).to_be_visible()
        expect(search).to_have_value('3001')
        expect(page.locator('#catalog-area')).to_be_focused()
        # Direct /about URLs remain supported as standalone information pages.
        page.goto(URL + '/about')
        expect(page).to_have_url(URL + '/about')
        expect(page).to_have_title('About This Project — Brick Label Studio')
        expect(page.get_by_role('heading', level=1)).to_have_text('About This Project')
        # Title is visually removed (screen-reader only); the lede leads the page.
        assert page.get_by_role('heading', level=1).evaluate('e => e.getBoundingClientRect().width <= 1')
        expect(LEDE(page)).to_be_visible()
        for title in HEADINGS:
            expect(page.get_by_role('heading', name=title, exact=True)).to_have_count(1)
        expect(page.locator('article ol > li')).to_have_count(5)
        expect(page.locator('article')).to_contain_text('Hi, I’m Joe — a LEGO® builder and collector (okay, hoarder) based in the beautiful Finger Lakes region of upstate New York.')
        expect(page.locator('article')).to_contain_text('my handy P-touch label maker')
        expect(page.locator('article')).to_contain_text('all the way to a BrickLink store with a warehouse full of parts')
        expect(page.locator('article')).not_to_contain_text('PT-D600')
        expect(page.locator('article')).to_contain_text('Saved Label Lists:')
        expect(page.locator('article')).to_contain_text('Extended LDraw Graphics:')
        expect(page.locator('article')).to_contain_text('Artwork Uploads:')
        art_ = page.locator('article')
        for text in [
            'Choose your parts (or upload your own image).',
            'Select your Print Profile (Brother tape, Avery sheets, or good ol’ plain paper).',
            'Print that file using your printer or compatible P-touch label maker.',
            'print a quick test sheet on plain paper first',
            'Want to dial in the details?',
            'Adjust text size and flip placement',
            '...just to name a few! It’s borderline ridiculous how much you can customize here',
            'If this tool saves you time organizing your collection, please tell a friend, and consider tossing a few bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue improving development!',
        ]:
            expect(art_).to_contain_text(text)
        expect(art_).not_to_contain_text('And much more!')
        expect(art_).to_contain_text('Tom Alphin’s LEGO Parts Guide and the Legacy Edition label project were a huge inspiration!')
        expect(art_).to_contain_text('be sure to check out the legendary LEGO Storage Guide (opens in a new tab) too, a must-read packed with ideas whether you’re starting a sorting project from scratch or leveling up your current setup.')
        expect(art_).not_to_contain_text('the new book is amazing')
        expect(art_).to_contain_text('to see if it improves clarity on your prints. This is a work in progress.')
        expect(art_).not_to_contain_text('actively working')
        assert page.get_by_role('link', name='LEGO Storage Guide').first.get_attribute('href') == 'https://brickarchitect.com/guide/'
        # The 'just to name a few' paragraph is first-line indented to line up with the bullet text.
        name_few = page.locator('em', has_text='...just to name a few!')
        expect(name_few).to_have_count(1)
        assert name_few.evaluate('e => getComputedStyle(e).fontStyle') == 'italic'
        assert page.locator('p', has=name_few).evaluate('e => getComputedStyle(e).fontStyle') == 'normal'  # rest stays upright
        assert page.locator('p', has=name_few).evaluate('e => parseFloat(getComputedStyle(e).textIndent)') == 18
        expect(art_.locator('em', has_text='very quickly')).to_have_count(1)
        expect(page.get_by_text('Support hosting and new features')).to_have_count(0)
        expect(page.get_by_text('Or make a direct donation')).to_have_count(0)
        # Feedback text sits under its heading, before the support section.
        y = lambda loc: loc.bounding_box()['y']
        # Feedback email now lives in Joe's paragraph, above the support section.
        mail = page.get_by_role('link', name='bricklabelstudio@gmail.com')
        ahead = page.get_by_role('heading', name='Help Support Brick Label Studio')
        tip = page.get_by_role('link', name='Studio Tip Jar')
        assert y(mail) < y(ahead) < y(tip)
        assert tip.bounding_box()['height'] >= 48
        expect(tip.locator('svg.lucide-hand-coins')).to_have_count(1)
        expect(tip.locator('svg.lucide-coffee')).to_have_count(0)
        hero = page.get_by_alt_text('Animated Brick Label Studio logo').bounding_box()['width']
        assert abs(hero - 318) < 1, hero  # another 15% smaller than the previous 374px width
        # Only the product name in the opening line is bold; the rest stays normal weight.
        assert int(LEDE(page).evaluate('e => getComputedStyle(e).fontWeight')) < 600
        strong = LEDE(page).locator('strong')
        expect(strong).to_have_text('Brick Label Studio')
        assert int(strong.evaluate('e => getComputedStyle(e).fontWeight')) >= 700
        # Logo sits beside the opening line (same grid), above the Joe paragraph.
        intro = page.locator('main > div').first
        expect(intro).to_contain_text('batch-print clean storage labels for every bin in your collection.')
        expect(intro.get_by_alt_text('Animated Brick Label Studio logo')).to_have_count(1)
        expect(intro).not_to_contain_text('Hi, I’m Joe — a LEGO® builder and collector (okay, hoarder)')
        lede_box = LEDE(page).bounding_box()
        logo_box = page.get_by_alt_text('Animated Brick Label Studio logo').bounding_box()
        assert logo_box['x'] >= lede_box['x'] + lede_box['width'] - 1, (lede_box, logo_box)
        assert y(page.get_by_text('Hi, I’m Joe —')) > logo_box['y'] + logo_box['height'] - 1
        expect(page.locator('article aside')).to_contain_text('not affiliated with, authorized, or endorsed by the LEGO Group')
        # Joe's photo: smaller than the logo, to the left of his paragraph.
        joe = page.locator('img[src="/bls-joe-label-maker.png"]')
        expect(joe).to_be_visible()
        assert joe.evaluate('e => e.complete && e.naturalWidth === 448')
        jb = joe.bounding_box()
        # Paragraph boxes span the full container; actual text lines flow beside and below the float.
        for width in [320, 375, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 1000})
            flow = joe.evaluate('''img => {
                const box = img.getBoundingClientRect();
                const range = document.createRange();
                // Pencil-edit wraps the img in a span; the copy block follows it.
                range.selectNodeContents(img.closest('span').nextElementSibling);
                const lines = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0);
                return {
                    beside: lines.some(r => r.top < box.bottom && r.left >= box.right),
                    below: lines.some(r => r.top > box.bottom + 16 && r.left < box.left + 2),
                    overflow: document.documentElement.scrollWidth > innerWidth,
                };
            }''')
            assert flow['beside'] and flow['below'] and not flow['overflow'], (width, flow)
            drawers = page.get_by_alt_text('Sorting drawers for a LEGO parts collection')
            expect(drawers).to_have_attribute('src', '/bls-joe-sorting-bins.png')
            expect(drawers).to_have_js_property('naturalWidth', 600)
            drawer_flow = drawers.evaluate('''img => {
                const box = img.getBoundingClientRect();
                const joe = document.querySelector('img[src="/bls-joe-label-maker.png"]').getBoundingClientRect();
                const range = document.createRange();
                // Same span wrapper: the text tail lives inside the wrapper's parent <p>.
                range.selectNodeContents(img.closest('span').parentElement.lastChild);
                const lines = [...range.getClientRects()].filter(r => r.width > 0);
                return {
                    largerWidth: Math.abs(box.width - joe.width * 1.71) < 1,
                    rightAligned: Math.abs(box.right - img.closest('span').parentElement.getBoundingClientRect().right) < 1,
                    wraps: lines.some(r => r.top < box.bottom && r.right <= box.left),
                    belowJoe: box.top >= joe.bottom,
                };
            }''')
            assert all(drawer_flow.values()), (width, drawer_flow)
        assert jb['width'] < logo_box['width'], (jb, logo_box)
        # Joe's intro is three paragraphs; the feedback email closes it.
        joe_paras = page.locator('article > div').first.locator('p')
        expect(joe_paras).to_have_count(3)
        expect(joe_paras.nth(2).get_by_role('link', name='bricklabelstudio@gmail.com')).to_have_count(1)
        art = page.get_by_alt_text('Animated Brick Label Studio logo')
        expect(art).to_have_attribute('src', '/bls-animated-logo.gif')
        expect(art).to_be_visible()
        assert art.evaluate('e => e.complete && e.naturalWidth === 422')
        assert tip.get_attribute('href') == 'https://buymeacoffee.com/bricklabelstudio'
        expect(page.get_by_text('Want a little more out of this service?')).to_have_count(1)
        donation_art = page.locator('img[src="/bls-donate-joe-transparent.png"]')
        donation_art.scroll_into_view_if_needed()
        expect(donation_art).to_be_visible()
        page.wait_for_function("document.querySelector('img[src=\"/bls-donate-joe-transparent.png\"]').naturalWidth === 448")
        assert donation_art.bounding_box()['x'] > tip.bounding_box()['x'] + tip.bounding_box()['width']
        assert page.get_by_role('link', name='bricklabelstudio@gmail.com').get_attribute('href') == 'mailto:bricklabelstudio@gmail.com'
        for link in page.locator('a[target="_blank"]').all():
            assert 'noopener' in link.get_attribute('rel')
        footer_app = page.get_by_role('contentinfo').get_by_role('link', name='Brick Label Studio', exact=True)
        assert footer_app.get_attribute('href') == '/'
        expect(page.get_by_role('contentinfo').get_by_role('link', name='Label Studio', exact=True)).to_have_count(0)
        page.screenshot(path=str(out / 'desktop.png'), full_page=True)
        page.get_by_role('link', name='Back to Label Studio', exact=True).click()
        expect(page.get_by_role('heading', name='Customize Your Labels', exact=True)).to_be_visible()

        page.set_viewport_size({'width': 375, 'height': 812})
        page.locator('header').get_by_role('button', name='Menu', exact=True).click()
        page.get_by_role('menuitem', name='About', exact=True).click()
        expect(page).to_have_url(URL + '/')
        expect(page.locator('#catalog-area').get_by_role('heading', name='About This Project', exact=True)).to_be_focused()
        expect(page.get_by_role('menu')).to_have_count(0)
        page.screenshot(path=str(out / 'mobile-inline.png'), full_page=True)
        for width in [320, 375, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), width
        page.set_viewport_size({'width': 375, 'height': 812})
        # Stats lives in the menu right after About and opens the popup.
        page.locator('header').get_by_role('button', name='Menu', exact=True).click()
        page.get_by_role('menuitem', name='Stats', exact=True).click()
        stats_dialog = page.get_by_role('dialog', name='Labels Exported')
        expect(stats_dialog).to_be_visible()
        expect(stats_dialog.get_by_role('region', name='Export statistics')).to_be_visible()
        expect(stats_dialog.get_by_role('radiogroup', name='Stats time range')).to_be_visible()
        stats_dialog.get_by_role('button', name='Close', exact=True).click()
        expect(page.get_by_role('dialog')).to_have_count(0)
        page.get_by_role('button', name='Back to Parts Catalog').click()
        expect(page.get_by_placeholder('Search by name or part number', exact=False)).to_be_visible()
        page.goto(URL + '/about')
        page.screenshot(path=str(out / 'mobile.png'), full_page=True)
        for width in [320, 375, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), width
        # Phones: the Joe photo and donation art are small and the paragraph text wraps beside them.
        page.set_viewport_size({'width': 375, 'height': 812})
        wrap = """(sel) => { const img = document.querySelector(sel); const r = img.getBoundingClientRect();
            // Pencil-edit span wrapper: measure the img; text = first <p> after it in document order.
            const w = img.closest('span');
            const p = [...document.querySelectorAll('p')].find(el => el.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_PRECEDING);
            const range = document.createRange(); range.selectNodeContents(p);
            const first = range.getClientRects()[0];
            return {w: r.width, left: r.left, right: r.right, first: [first.left, first.right]}; }"""
        joe_m = page.evaluate(wrap, 'img[src="/bls-joe-label-maker.png"]')
        assert joe_m['w'] <= 110 and joe_m['first'][0] >= joe_m['right'], joe_m  # text starts right of the photo
        don_m = page.evaluate(wrap, 'img[src="/bls-donate-joe-transparent.png"]')
        assert don_m['w'] <= 110 and don_m['first'][1] <= don_m['left'] + 1, don_m  # text ends left of the art
        page.goto(URL + '/about/')
        expect(page.get_by_role('heading', level=1)).to_have_text('About This Project')
        page.evaluate("localStorage.setItem('brick-label-studio.ui-ink.v1', 'light'); localStorage.setItem('brick-label-studio.access-scale.v1', '3')")
        page.reload()
        assert page.evaluate('document.documentElement.dataset.uiInk') == 'light'
        assert page.evaluate('document.documentElement.style.zoom') == '1.4'
        assert not errors, errors
        browser.close()
    print('PASS: About desktop/mobile navigation, direct routes, content, artwork, links, responsive layout, accessibility preferences')


if __name__ == '__main__':
    main()
