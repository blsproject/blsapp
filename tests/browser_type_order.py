import os
from playwright.sync_api import sync_playwright,expect


def main():
    with sync_playwright() as p:
        browser=p.chromium.launch(args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1440,'height':1000})
        page.route('**/api/catalog',lambda r:r.fulfill(status=503,body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT','3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        page.get_by_role('textbox',name='Search Parts').fill('3001')
        page.get_by_role('button',name='Add Brick 2×4 (3001) to labels',exact=True).click()
        start=page.get_by_role('radiogroup',name='Start With')
        placement=page.get_by_role('radiogroup',name='Part Type Placement')
        right=placement.get_by_role('radio',name='Part type after size',exact=True)
        left=placement.get_by_role('radio',name='Part type before size',exact=True)
        start.get_by_role('radio',name='Part Size',exact=True).click()
        expect(right).to_be_checked()
        def texts():
            return page.locator('aside svg[role="img"]').first.locator('text').all_text_contents()
        assert texts()==['2 x 4','Brick','3001'],texts()
        left.click()
        expect(start.get_by_role('radio',name='Part Type',exact=True)).to_be_checked()
        assert texts()==['Brick','2 x 4','3001'],texts()
        start.get_by_role('radio',name='Part #',exact=True).click()
        right.click()
        assert texts()==['3001','2 x 4','Brick'],texts()
        page.reload()
        expect(right).to_be_checked()
        assert texts()==['3001','2 x 4','Brick'],texts()
        profile=page.get_by_role('combobox',name='Select a Print Profile')
        profile.select_option('a4')
        page.get_by_role('radio',name='Color',exact=True).click()
        expect(page.get_by_label('Artwork Color Hex',exact=True)).to_have_value('#ffffff')
        profile.select_option('avery4150')
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        page.get_by_role('radio',name='Shaded',exact=True).click()
        expect(page.get_by_role('radio',name='Shaded',exact=True)).to_be_checked()
        profile.select_option('tape')
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        customize=page.get_by_role('heading',name='Customize Your Labels',exact=True)
        heading=page.get_by_role('heading',name='Select a Print Profile',exact=True)
        assert heading.evaluate('(e)=>Boolean(e.compareDocumentPosition(document.querySelector("aside select")) & Node.DOCUMENT_POSITION_FOLLOWING)')
        assert customize.evaluate('(e)=>e.previousElementSibling !== null')
        print('PASS: type/size ordering, number-first preservation, persistence, white defaults, thermal line defaults and settings headings')
        browser.close()


if __name__=='__main__':
    main()
