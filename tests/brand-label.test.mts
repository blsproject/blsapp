import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, STOCK_IDS, TAPES, buildPages, stockOf, type Page, type Prim, type Settings } from '../src/lib/label.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';

const queue = [{ uid: 'a', partId: '3001', qty: 2 }];
const texts = (p: Page) => p.prims.filter((x): x is Extract<Prim, { t: 'text' }> => x.t === 'text').map((t) => t.text);
const images = (p: Page) => p.prims.filter((x): x is Extract<Prim, { t: 'image' }> => x.t === 'image');

test('brand label is on by default and is the last tape label', () => {
  assert.equal(DEFAULT_SETTINGS.brandLabel, true);
  const pages = buildPages(queue, DEFAULT_SETTINGS);
  assert.equal(pages.length, 3);
  const last = pages[2];
  assert.deepEqual(texts(last), ['Printed at', 'BrickLabelStudio.com']);
  assert.equal(images(last).length, 1);
  // Brand keeps a compact natural length even when labels use a fixed length.
  assert.ok(last.w >= 14 && last.w <= 160, String(last.w));
  for (const p of pages.slice(0, 2)) assert.ok(!texts(p).includes('BrickLabelStudio.com'));
});

test('brand label can be turned off and is skipped for an empty queue', () => {
  assert.equal(buildPages(queue, { ...DEFAULT_SETTINGS, brandLabel: false }).length, 2);
  assert.equal(buildPages([], DEFAULT_SETTINGS).length, 0);
  // Legacy saved settings without the field behave as on.
  const legacy = { ...DEFAULT_SETTINGS } as Partial<Settings>;
  delete legacy.brandLabel;
  assert.equal(buildPages(queue, legacy as Settings).length, 3);
});

test('brand content stays inside every tape width and stock label', () => {
  const check = (s: Settings, x0: number, x1: number, y0: number, y1: number, page: Page) => {
    for (const p of page.prims) {
      if (p.t === 'image') {
        assert.ok(p.x >= x0 - 1e-6 && p.x + p.w <= x1 + 1e-6 && p.y >= y0 - 1e-6 && p.y + p.h <= y1 + 1e-6, `${s.output} ${s.tape} image`);
      } else if (p.t === 'text') {
        assert.ok(p.x >= x0 - 1e-6 && p.y - p.size * 0.75 >= y0 - 0.05 && p.y + p.size * 0.25 <= y1 + 0.05, `${s.output} ${s.tape} text`);
      }
    }
  };
  for (const t of TAPES) {
    const s = { ...DEFAULT_SETTINGS, tape: t.w };
    const pages = buildPages(queue, s);
    const last = pages[pages.length - 1];
    check(s, 0, last.w, (t.w - t.printable) / 2, (t.w + t.printable) / 2, last);
  }
  for (const id of STOCK_IDS) {
    const stock = stockOf(id)!;
    const s = { ...DEFAULT_SETTINGS, output: id } as Settings;
    const pages = buildPages(queue, s);
    const last = pages[pages.length - 1];
    assert.ok(texts(last).includes('BrickLabelStudio.com'), id);
    if (stock.roll) check(s, 0, stock.w, 0, stock.h, last);
  }
});

test('brand label fills one extra sheet slot and embeds the logo in the PDF', () => {
  const s = { ...DEFAULT_SETTINGS, output: 'a4' } as Settings;
  const [page] = buildPages(queue, s);
  assert.equal(texts(page).filter((t) => t === 'BrickLabelStudio.com').length, 1);
  const pdf = pagesToPdf([page]);
  return pdf.text().then((txt) => {
    assert.match(txt, /\/DCTDecode/);
    assert.match(txt, /BrickLabelStudio\.com/);
  });
});
