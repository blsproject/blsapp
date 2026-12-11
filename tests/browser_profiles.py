"""Print profiles, true media preview, ink palettes and mobile tab pinning."""
import os
import re
from playwright.sync_api import sync_playwright, expect
from ui_helpers import auto_dismiss_thanks, select_profile, disable_brand_label


def main():
    with sync_playwright() as p:
        browser=p.chromium.launch(args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1440,'height':1000},accept_downloads=True)
        auto_dismiss_thanks(page)

        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.route('**/api/catalog',lambda r:r.fulfill(status=503,body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT','3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        disable_brand_label(page)
        page.get_by_role('textbox',name='Search Parts').fill('3001')
        page.get_by_role('button',name='Add Brick 2×4 3001 to labels',exact=True).click()
        # Repeat the same label 99 times to exercise a full sheet and overflow page.
        page.evaluate('''() => {const k='brick-label-studio.queue.v1';const q=JSON.parse(localStorage.getItem(k));q[0].qty=99;localStorage.setItem(k,JSON.stringify(q));}''')
        page.reload()
        select_profile(page,'avery5167')
        preview=page.get_by_role('button',name='Print Preview',exact=True).first
        preview.click()
        dialog=page.get_by_role('dialog',name='Print Preview')
        expect(dialog.get_by_text('Page 1 of 2',exact=True)).to_be_visible()
        assert dialog.locator('rect[stroke-dasharray]').count()==80
        expect(dialog).to_contain_text('215.9 mm × 279.4 mm')
        expect(dialog).to_contain_text('80')
        dialog.get_by_role('button',name='Next Page',exact=True).click()
        expect(dialog.get_by_text('Page 2 of 2',exact=True)).to_be_visible()
        expect(dialog).to_contain_text('19')
        page.keyboard.press('Escape')
        expect(dialog).not_to_be_visible()
        expect(preview).to_be_focused()
        start=page.get_by_role('radiogroup',name='Start With')
        expect(start.get_by_role('radio')).to_have_count(3)
        expect(start.get_by_role('radio',name='Part Size',exact=True)).to_be_enabled()
        page.get_by_role('switch',name='Part Number',exact=True).click()
        expect(start.get_by_role('radio',name='Part #',exact=True)).to_be_disabled()
        page.get_by_role('switch',name='Part Type',exact=True).click()
        expect(start.get_by_role('radio',name='Part Type',exact=True)).to_be_disabled()
        page.get_by_role('switch',name='Size',exact=True).click()
        expect(start.get_by_role('radio',name='Part Size',exact=True)).to_be_disabled()
        page.get_by_role('switch',name='Part Number',exact=True).click()
        page.get_by_role('switch',name='Part Type',exact=True).click()
        page.get_by_role('switch',name='Size',exact=True).click()
        page.get_by_role('switch',name='BrickLink QR Code',exact=True).click()
        page.get_by_role('radiogroup',name='QR Code Placement').get_by_role('radio',name='Center',exact=True).click()
        page.get_by_role('switch',name='Add A Border',exact=True).click()
        page.get_by_role('radiogroup',name='Border Style').get_by_role('radio',name='Double',exact=True).click()
        page.get_by_role('button',name='Border Color Colour Menu').first.click()
        page.get_by_role('group',name='Border Color Presets').get_by_role('button',name=re.compile(r'#c91a09$')).first.click()
        page.get_by_role('radio',name='Line Art',exact=True).click()
        page.get_by_role('button',name='Artwork Color Colour Menu').first.click()
        page.get_by_role('group',name='Artwork Color Presets').get_by_role('button',name=re.compile(r'#0055bf$')).first.click()
        expect(page.get_by_label('Artwork Color Hex',exact=True)).to_have_value('#0055bf')
        page.get_by_role('radio',name='Shaded',exact=True).click()
        page.get_by_role('button',name='Artwork Color Colour Menu').first.click()
        page.get_by_role('group',name='Artwork Color Presets').get_by_role('button',name=re.compile(r'#184632$')).first.click()
        page.get_by_role('radio',name='Line Art',exact=True).click()
        expect(page.get_by_label('Artwork Color Hex',exact=True)).to_have_value('#0055bf')
        with page.expect_download() as result:
            page.get_by_role('button',name=re.compile(r'^Export PDF')).first.click()
        with open(result.value.path(),'rb') as f:
            pdf=f.read()
        assert b' RG' in pdf
        select_profile(page,'avery4150')
        expect(page.get_by_label('Border Color Hex',exact=True)).not_to_be_visible()
        expect(page.get_by_label('Artwork Color Hex',exact=True)).not_to_be_visible()
        select_profile(page,'avery5260')
        page.get_by_role('button',name='Print Preview',exact=True).first.click()
        expect(dialog.get_by_text('Page 1 of 4',exact=True)).to_be_visible()
        assert dialog.locator('rect[stroke-dasharray]').count()==30
        dialog.get_by_role('button',name='Done',exact=True).click()
        page.set_viewport_size({'width':390,'height':844})
        page.get_by_role('radio',name='Parts Catalog',exact=True).click()
        assert page.get_by_role('heading',name='Preview',exact=True).filter(visible=True).count()==0
        page.get_by_role('radio',name='Labels to Print').click()
        page.get_by_label('Border Color Hex',exact=True).scroll_into_view_if_needed()
        preview_heading=page.get_by_role('heading',name='Preview',exact=True).filter(visible=True)
        expect(preview_heading).to_be_visible()
        card_top=preview_heading.locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]').bounding_box()['y']
        assert 88 <= card_top < 180, card_top
        assert preview_heading.bounding_box()['y'] < 844*0.4
        page.get_by_role('button',name='Border Color Colour Menu').first.click()
        expect(page.get_by_role('group',name='Border Color Presets').get_by_text('Light Bluish Gray',exact=True)).to_be_visible()
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        assert not errors, errors
        print('PASS: Avery sheet outlines/counts/pages, preview focus/close, Start With disabling, center QR, style colors/PDF, thermal hiding, mobile tab pinning and named colors')
        browser.close()


if __name__=='__main__':
    main()
