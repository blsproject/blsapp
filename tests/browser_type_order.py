import os
from playwright.sync_api import sync_playwright,expect
from ui_helpers import select_profile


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

        def texts():
            return page.locator('aside svg[role="img"]').first.locator('text').all_text_contents()

        # Start With Part Size reverses the type/size line and hides the placement
        # control, which only applies once the part number leads.
        start.get_by_role('radio',name='Part Size',exact=True).click()
        expect(placement).to_have_count(0)
        assert texts()==['2 x 4','Brick','3001'],texts()

        start.get_by_role('radio',name='Part Type',exact=True).click()
        expect(placement).to_have_count(0)
        assert texts()==['Brick','2 x 4','3001'],texts()

        # Part # leads, and only then is the type/size order offered as a control.
        start.get_by_role('radio',name='Part #',exact=True).click()
        expect(placement).to_be_visible()
        right=placement.get_by_role('radio',name='Part type after size',exact=True)
        left=placement.get_by_role('radio',name='Part type before size',exact=True)
        right.click()
        assert texts()==['3001','2 x 4','Brick'],texts()
        page.reload()
        expect(placement).to_be_visible()
        expect(right).to_be_checked()
        assert texts()==['3001','2 x 4','Brick'],texts()
        left.click()
        assert texts()==['3001','Brick','2 x 4'],texts()

        # Hiding the part number drops the leading number and the placement control.
        page.get_by_role('switch',name='Part Number',exact=True).click()
        expect(placement).to_have_count(0)
        assert texts()==['Brick','2 x 4'],texts()
        page.get_by_role('switch',name='Part Number',exact=True).click()

        select_profile(page,'a4')
        page.get_by_role('radio',name='Color',exact=True).click()
        expect(page.get_by_label('Artwork Color Hex',exact=True)).to_have_value('#ffffff')
        select_profile(page,'avery4150')
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        page.get_by_role('radio',name='Shaded',exact=True).click()
        expect(page.get_by_role('radio',name='Shaded',exact=True)).to_be_checked()
        select_profile(page,'tape')
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        customize=page.get_by_role('heading',name='Customize Your Labels',exact=True)
        heading=page.get_by_role('heading',name='Select a Print Profile',exact=True)
        tiles=page.get_by_role('group',name='Print Profile Thumbnails')
        artwork=page.get_by_role('radio',name='Line Art',exact=True)
        start=page.get_by_role('radiogroup',name='Start With')
        y=lambda loc: loc.bounding_box()['y']
        # Heading, then tiles/dropdown, then Customize Your Labels, then Artwork;
        # Start With sits under the element list, after Artwork.
        assert y(heading) < y(tiles) < y(customize) < y(artwork) < y(start), (y(heading),y(tiles),y(customize),y(artwork),y(start))
        print('PASS: type/size ordering, number-first preservation, placement control gated on Part #, persistence, white defaults, thermal line defaults and settings headings')
        browser.close()


if __name__=='__main__':
    main()
