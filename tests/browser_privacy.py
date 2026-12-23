"""Privacy Policy page: navigation, content, links, preferences and phone layout."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

URL = f"http://localhost:{os.environ.get('APP_PORT', '3001')}"
SECTIONS = [
    'The Short Version',
    'Label Designs & Uploaded Artwork',
    'Donations & Supporter Wall',
    'Basic Website Analytics & Hosting',
    'Third-Party Data & Links',
    'Contact',
]
LEADS = [
    'Local Processing:', 'Saved Preferences:', 'Payment Processing:',
    'Supporter Wall Recognition:', 'Minimal Metrics:', 'Cookies:',
]


def main():
    out = Path('.cache/privacy-test')
    out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        # BLS_CHROMIUM_PATH optionally points at an installed Chromium when the
        # Playwright-managed browser build is unavailable in the sandbox.
        browser = p.chromium.launch(args=['--no-sandbox'], executable_path=os.environ.get('BLS_CHROMIUM_PATH') or None)
        page = browser.new_page(viewport={'width': 1440, 'height': 1000})
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        # Reach the policy through the About page's new footer link.
        page.goto(URL + '/about')
        expect(page.get_by_role('heading', level=1)).to_have_text('About This Project')
        page.locator('footer').get_by_role('link', name='Privacy Policy', exact=True).click()
        expect(page).to_have_url(URL + '/privacy')
        expect(page).to_have_title('Privacy Policy — Brick Label Studio')
        expect(page.get_by_role('heading', level=1)).to_have_text('Privacy Policy')
        # Title is visually removed (screen-reader only), like About's.
        assert page.get_by_role('heading', level=1).evaluate('e => e.getBoundingClientRect().width <= 1')
        for title in SECTIONS:
            expect(page.get_by_role('heading', name=title, exact=True)).to_have_count(1)
        body = page.locator('main')
        for text in [
            'Brick Label Studio is built to help you organize your bricks, not collect your data.',
            'We don’t sell your information, run invasive ad trackers, or hoard your files.',
            'processed locally in your browser or temporarily on our server to generate your download and are not stored on our servers or shared with third parties',
            'browser’s storage (localStorage) purely so you don’t have to reconfigure them every time you visit',
            'handled securely by Stripe / Buy Me a Coffee. We never see or store your credit card or banking details',
            'we will display only the name or handle you provide',
            'just reach out and we’ll take care of it right away',
            'general region, browser type, and page views',
            'Brick Label Studio does not use third-party advertising cookies.',
            'catalog data from Rebrickable (opens in a new tab) and LDraw (opens in a new tab)',
            'Once you leave Brick Label Studio, those sites’ own privacy policies apply.',
        ]:
            expect(body).to_contain_text(text)
        for lead in LEADS:
            lead_el = page.locator('strong', has_text=lead)
            expect(lead_el).to_have_count(1)
            assert lead_el.evaluate('e => getComputedStyle(e).fontWeight') in ('600', '700')
        # Catalog and donation links open safely in a new tab; email is a mailto.
        for name, href in [('Rebrickable', 'https://rebrickable.com/downloads/'), ('LDraw', 'https://www.ldraw.org/')]:
            link = page.get_by_role('link', name=name).first
            assert link.get_attribute('href') == href
            assert link.get_attribute('target') == '_blank' and 'noopener' in link.get_attribute('rel')
        assert page.get_by_role('link', name='bricklabelstudio@gmail.com').get_attribute('href') == 'mailto:bricklabelstudio@gmail.com'
        # Chrome matches About: logo links home, Back to Label Studio returns to the app.
        assert page.locator('header img[alt="Brick Label Studio"]').count() == 1
        logo_link = page.locator('header a[title="Brick Label Studio Home"]')
        assert logo_link.get_attribute('href') == 'https://bricklabelstudio.com'
        assert page.locator('header a[title="Back to Label Studio"]').get_attribute('href') == '/'
        page.screenshot(path=str(out / 'desktop.png'), full_page=True)

        # Trailing-slash direct route.
        page.goto(URL + '/privacy/')
        expect(page.get_by_role('heading', level=1)).to_have_text('Privacy Policy')

        # Phones: text-first layout, no horizontal overflow at tiny widths.
        page.set_viewport_size({'width': 375, 'height': 812})
        page.goto(URL + '/privacy')
        page.screenshot(path=str(out / 'mobile.png'), full_page=True)
        for width in [320, 375, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), width

        # Persisted accessibility preferences reapply on mount, like About's.
        page.evaluate("localStorage.setItem('brick-label-studio.ui-ink.v1', 'light'); localStorage.setItem('brick-label-studio.access-scale.v1', '3')")
        page.reload()
        assert page.evaluate('document.documentElement.dataset.uiInk || null') is None
        assert page.evaluate('document.documentElement.style.zoom') == '1.4'
        assert not errors, errors
        browser.close()
    print('PASS: Privacy Policy navigation, content, links, preferences, responsive layout')


if __name__ == '__main__':
    main()
