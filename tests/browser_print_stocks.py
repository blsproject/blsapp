"""Pixel-level raster regression and native tape/Avery export browser checks."""
import io
import os
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from ui_helpers import auto_dismiss_thanks, disable_brand_label, select_profile

NS = {'s': 'http://schemas.brother.info/ptouch/2007/lbx/style', 'pt': 'http://schemas.brother.info/ptouch/2007/lbx/main'}


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        page = browser.new_page(viewport={'width': 1440, 'height': 1200}, accept_downloads=True)
        auto_dismiss_thanks(page)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.route('**/api/catalog', lambda r: r.fulfill(status=503, body='offline'))
        page.goto(f"http://127.0.0.1:{os.environ.get('APP_PORT', '3001')}")
        page.evaluate('localStorage.clear()')
        page.reload()
        disable_brand_label(page)
        pixels = page.evaluate('''async () => {
          const {renderPaths} = await import('/src/lib/lbx.ts');
          const box = (fill, stroke=null) => ({w:10,h:10,prims:[{t:'path',pts:[[1,1],[9,1],[9,9],[1,9]],closed:true,fill,stroke,sw:0.1}]});
          const count = r => { let n=0; for(let y=30;y<110;y++)for(let x=30;x<110;x++)if(r.rgba[(y*r.width+x)*4]===0)n++; return n; };
          return {black:count(renderPaths(box(0))),white:count(renderPaths(box(1))),gray:count(renderPaths(box(0.5))),line:count(renderPaths(box(1,0)))};
        }''')
        assert pixels['black'] == 6400 and pixels['white'] == 0, pixels
        assert 3000 < pixels['gray'] < 3400 and pixels['line'] == 0, pixels
        page.get_by_role('textbox', name='Search parts').fill('3001')
        add = page.get_by_role('button', name=re.compile(r'^Add Brick 2×4 3001(?: \d+ queued)? to labels$'))
        add.click()
        add.click()
        expect(page.get_by_role('switch', name='Artwork', exact=True)).to_be_visible()
        page.get_by_role('radio', name='Single Tape Line', exact=True).click()
        with page.expect_download(timeout=30000) as event:
            page.get_by_role('button', name='Export LBX').filter(visible=True).first.click()
        with zipfile.ZipFile(io.BytesIO(Path(event.value.path()).read_bytes())) as archive:
            root = ET.fromstring(archive.read('label.xml'))
            assert len(root.findall('.//s:sheet', NS)) == 1
            assert len([e for e in root.findall('.//pt:data', NS) if e.text == '3001']) == 2
            paper = root.find('.//s:paper', NS)
            assert abs(float(paper.attrib['height'][:-2]) - 87*72/25.4) < .01
        for stock, expected_size in [('avery5167', (612, 792)), ('avery5260', (612, 792)), ('avery4150', (252, 81))]:
            select_profile(page, stock)
            with page.expect_download(timeout=30000) as event:
                page.get_by_role('button', name='Export PDF').filter(visible=True).first.click()
            data = Path(event.value.path()).read_bytes()
            boxes = re.findall(rb'/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]', data)
            assert boxes and all(abs(float(w)-expected_size[0])<.01 and abs(float(h)-expected_size[1])<.01 for w,h in boxes), (stock, boxes)
            assert len(boxes) == (2 if stock == 'avery4150' else 1)
        page.set_viewport_size({'width':390,'height':844})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Mobile overflow'
        assert not errors, errors
        print('PASS: black/white/gray/line pixel checks; single-line LBX quantities; all Avery PDF sizes; Artwork; mobile; no runtime errors')
        browser.close()


if __name__ == '__main__':
    main()
