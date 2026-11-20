"""Browser integration check for tape LBX and sheet PDF downloads."""
import io
import os
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from ui_helpers import auto_dismiss_thanks, select_profile, disable_brand_label


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1100}, accept_downloads=True)
        auto_dismiss_thanks(page)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        # Use the built-in starter catalog to keep this export test independent of data downloads.
        page.route('**/api/catalog', lambda route: route.fulfill(status=503, body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate("localStorage.clear()")
        page.reload()
        disable_brand_label(page)
        search = page.get_by_role('textbox', name='Search parts')
        search.fill('3001')
        page.get_by_role('button', name='Add Brick 2×4 (3001) to labels', exact=True).click()
        with page.expect_download(timeout=30000) as event:
            page.get_by_role('button', name='Export LBX').filter(visible=True).first.click()
        download = event.value
        assert download.suggested_filename.endswith('.lbx')
        content = Path(download.path()).read_bytes()
        with zipfile.ZipFile(io.BytesIO(content)) as archive:
            assert archive.testzip() is None
            root = ET.fromstring(archive.read('label.xml'))
            ns = {'style': 'http://schemas.brother.info/ptouch/2007/lbx/style', 'text': 'http://schemas.brother.info/ptouch/2007/lbx/text', 'pt': 'http://schemas.brother.info/ptouch/2007/lbx/main'}
            assert len(root.findall('.//style:sheet', ns)) == 1
            assert any(node.text == '3001' for node in root.findall('.//pt:data', ns))
            assert root.findall('.//text:text', ns), 'Expected editable text'
            bmp = next(name for name in archive.namelist() if name.endswith('.bmp'))
            image = archive.read(bmp)
            assert image[:2] == b'BM'
            assert b'\x00\x00\x00' in image[54:], 'Expected visible black drawing pixels'
            ET.fromstring(archive.read('prop.xml'))
        select_profile(page, 'a4')
        with page.expect_download(timeout=30000) as event:
            page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
        assert event.value.suggested_filename.endswith('.pdf')
        assert Path(event.value.path()).read_bytes().startswith(b'%PDF')
        assert not errors, errors
        print(f'PASS: actual tape LBX download ({len(content)} bytes), valid ZIP/XML/BMP, editable text, sheet PDF regression, no JS errors')
        browser.close()


if __name__ == '__main__':
    main()
