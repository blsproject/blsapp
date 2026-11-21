"""Pinned preview, azure controls, thermal color rules, QR exports and border controls."""
import struct
import os
import re
import zipfile
from playwright.sync_api import sync_playwright, expect
from ui_helpers import auto_dismiss_thanks, select_profile


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width':1440,'height':1000}, accept_downloads=True)
        auto_dismiss_thanks(page)
        errors=[]
        page.on('pageerror',lambda e: errors.append(str(e)))
        page.route('**/api/catalog', lambda r:r.fulfill(status=503,body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT','3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        expect(page.get_by_role('img',name='Brick Label Studio')).to_be_visible()
        assert page.get_by_role('button',name='Print',exact=True).count()==0
        expect(page.get_by_role('radio',name='Color',exact=True)).to_be_disabled()
        page.get_by_role('textbox',name='Search Parts').fill('3001')
        page.get_by_role('button',name='Add Brick 2×4 (3001) to labels',exact=True).click()
        aside=page.locator('aside')
        preview=aside.locator('svg[role="img"]').first
        expect(preview).to_be_visible()
        before=preview.bounding_box()['y']
        page.get_by_role('switch',name='BrickLink QR Code',exact=True).click()
        after=preview.bounding_box()['y']
        assert abs(after-before)<2, (before,after)
        page.get_by_role('radiogroup',name='QR Code Placement').get_by_role('radio',name='Left',exact=True).click()
        page.get_by_role('switch',name='Add A Border',exact=True).click()
        group=page.get_by_role('radiogroup',name='Border Style')
        for style in ['Solid','Dotted','Dashed','Double']:
            group.get_by_role('radio',name=style,exact=True).click()
            expect(group.get_by_role('radio',name=style,exact=True)).to_be_checked()
        page.get_by_role('radio',name='36 mm',exact=True).click()
        page.get_by_role('radiogroup',name='QR Code Placement').get_by_role('radio',name='Right',exact=True).click()
        with page.expect_download() as result:
            page.get_by_role('button',name=re.compile(r'^Export LBX')).first.click()
        archive=zipfile.ZipFile(result.value.path())
        images=[name for name in archive.namelist() if name.lower().endswith('.bmp')]
        assert images, archive.namelist()
        bmp=archive.read(images[0])
        w,h=struct.unpack_from('<ii',bmp,18)
        offset=struct.unpack_from('<I',bmp,10)[0]
        stride=((w*3+3)//4)*4
        # Decode the QR region separately from part drawings and decorative borders.
        x0,x1,y0,y1=round(w*.57),round(w*.97),round(h*.22),round(h*.78)
        pixels=[]
        for y in range(y0,y1):
            for x in range(x0,x1):
                i=offset+(h-1-y)*stride+x*3
                b,g,r=bmp[i:i+3]
                pixels.extend((r,g,b,255))
        page.add_script_tag(url='/node_modules/jsqr/dist/jsQR.js')
        decoded=page.evaluate('(im) => jsQR(new Uint8ClampedArray(im.pixels), im.w, im.h)?.data', {'pixels':pixels,'w':x1-x0,'h':y1-y0})
        assert decoded=='https://www.bricklink.com/v2/search.page?q=3001%20Brick#T=P', decoded
        select_profile(page,'avery4150')
        expect(page.get_by_role('radio',name='Color',exact=True)).to_be_disabled()
        select_profile(page,'a4')
        page.get_by_role('radio',name='Color',exact=True).click()
        expect(page.get_by_label('Artwork Color Custom',exact=True)).to_be_visible()
        select_profile(page,'tape')
        expect(page.get_by_role('radio',name='Shaded',exact=True)).to_be_checked()
        expect(page.get_by_label('Artwork Color Custom',exact=True)).not_to_be_visible()
        # The fallback to Shaded sticks when leaving a single-ink profile, and the
        # user can still choose Line Art (or Color) afterwards.
        select_profile(page,'a4')
        expect(page.get_by_role('radio',name='Shaded',exact=True)).to_be_checked()
        page.get_by_role('radio',name='Line Art',exact=True).click()
        expect(page.get_by_role('radio',name='Line Art',exact=True)).to_be_checked()
        page.get_by_role('radio',name='Shaded',exact=True).click()
        expect(page.get_by_role('radio',name='Shaded',exact=True)).to_be_checked()
        page.get_by_role('radio',name='Color',exact=True).click()
        expect(page.get_by_role('radio',name='Color',exact=True)).to_be_checked()
        with page.expect_download() as result:
            page.get_by_role('button',name=re.compile(r'^Export PDF')).first.click()
        with open(result.value.path(),'rb') as f:
            assert f.read(5)==b'%PDF-'
        page.reload()
        expect(page.get_by_role('switch',name='BrickLink QR Code',exact=True)).to_be_checked()
        expect(page.get_by_role('radiogroup',name='Border Style').get_by_role('radio',name='Double',exact=True)).to_be_checked()
        page.set_viewport_size({'width':390,'height':844})
        page.get_by_role('radio',name='Labels to Print').click()
        page.get_by_role('switch',name='BrickLink QR Code',exact=True).scroll_into_view_if_needed()
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        visible_preview=page.locator('.sticky svg[role="img"]:visible').first.bounding_box()
        assert visible_preview['y']>=88 and visible_preview['y']<200, visible_preview
        assert not errors, errors
        print('PASS: pinned preview desktop/mobile, header, no Print buttons, thermal color rules, border styles, QR LBX decoded, PDF export, persistence')
        browser.close()


if __name__=='__main__':
    main()
