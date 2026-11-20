import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import {
  DEFAULT_SETTINGS,
  STOCKS,
  STOCK_IDS,
  buildPages,
  effectiveLabelSize,
} from '../src/lib/label.ts';
import { labelPrims, qrPrims, parseHexColor, type Prim, type Settings } from '../src/lib/label.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';

const part = { partId: '3001', name: 'Brick 2 x 4', number: '3001' };

test('every Avery stock resolves to a physical label and paginates', () => {
  for (const id of STOCK_IDS) {
    const stock = STOCKS[id];
    const s: Settings = { ...DEFAULT_SETTINGS, output: id, brandLabel: false };
    assert.deepEqual(effectiveLabelSize(s), { w: stock.w, h: stock.h }, id);
    const per = stock.roll ? 1 : (stock.cols ?? 1) * (stock.rows ?? 1);
    const pages = buildPages([{ uid: 'a', partId: '3001', qty: per + 1 }], s);
    assert.equal(pages.length, stock.roll ? per + 1 : 2, `${id} pages`);
    const first = pages[0];
    assert.equal(first.w, stock.pageW ?? stock.w, `${id} page width`);
    assert.equal(first.h, stock.pageH ?? stock.h, `${id} page height`);
    // Labels tile inside the sheet and keep their own text.
    const cells = first.prims.filter((p) => p.t === 'path' && p.fill === null).length;
    assert.ok(cells >= per, `${id} placed ${cells} labels`);
  }
});

test('Avery sheets stay inside the page and never overlap', () => {
  for (const id of STOCK_IDS) {
    const stock = STOCKS[id];
    if (stock.roll) continue;
    const pageW = stock.pageW!;
    const pageH = stock.pageH!;
    const cols = stock.cols!;
    const rows = stock.rows!;
    const lastX = (stock.x0 ?? 0) + (cols - 1) * (stock.dx ?? stock.w) + stock.w;
    const lastY = (stock.y0 ?? 0) + (rows - 1) * (stock.dy ?? stock.h) + stock.h;
    assert.ok(lastX <= pageW + 0.05, `${id} overflows horizontally: ${lastX}`);
    assert.ok(lastY <= pageH + 0.05, `${id} overflows vertically: ${lastY}`);
    assert.ok((stock.dx ?? stock.w) >= stock.w - 1e-6, `${id} columns overlap`);
    assert.ok((stock.dy ?? stock.h) >= stock.h - 1e-6, `${id} rows overlap`);
  }
});

test('border corners switch between a rounded and a square outline', () => {
  for (const output of ['a4', 'avery5167', 'tape'] as const) {
    const base = { ...DEFAULT_SETTINGS, output, border: true, borderStyle: 'solid' as const };
    const outline = (s: Settings) => labelPrims(part, s, 42)[0] as Extract<Prim, { t: 'path' }>;
    const round = outline({ ...base, borderCorners: 'rounded' });
    const square = outline({ ...base, borderCorners: 'square' });
    // A square path is exactly four points; the rounded one samples each corner.
    assert.equal(square.pts.length, 4, `${output} square`);
    assert.ok(round.pts.length > 20, `${output} rounded`);
    assert.equal(round.closed, true);
    assert.equal(square.closed, true);
  }
});

test('border is square by default', () => {
  assert.equal(DEFAULT_SETTINGS.borderCorners, 'square');
});

test('custom text color recolors every text element on printable media', () => {
  for (const output of ['a4', 'letter', 'avery5167', 'avery5163'] as const) {
    const shared = { ...DEFAULT_SETTINGS, output, customTextColor: true, textColor: '#0055bf' };
    const texts = labelPrims(part, shared, 42).filter((p) => p.t === 'text');
    assert.ok(texts.length > 0, output);
    assert.ok(texts.every((p) => p.rgb?.join() === '0,0.3333333333333333,0.7490196078431373'), `${output} text ink`);
    const off = labelPrims(part, { ...shared, customTextColor: false }, 42).filter((p) => p.t === 'text');
    assert.ok(off.every((p) => !p.rgb), 'default text stays monochrome');
  }
});

test('thermal output ignores custom text color', () => {
  for (const output of ['tape', 'avery4150'] as const) {
    const texts = labelPrims(
      part,
      { ...DEFAULT_SETTINGS, output, customTextColor: true, textColor: '#c91a09' },
      42,
    ).filter((p) => p.t === 'text');
    assert.ok(texts.every((p) => !p.rgb), output);
  }
});

test('custom text color reaches the PDF as an RGB fill', async () => {
  const pdf = await pagesToPdf(
    buildPages([{ uid: 'a', partId: '3001', qty: 1 }], { ...DEFAULT_SETTINGS, output: 'a4', customTextColor: true, textColor: '#c91a09' }),
  ).text();
  assert.ok(pdf.includes('0.788 0.102 0.035 rg'), 'text uses the chosen ink');
});

test('QR modules take the chosen ink while the field stays white', () => {
  const prims = qrPrims('3001', 0, 0, 40, '#720e0f');
  const ink = parseHexColor('#720e0f');
  const field = prims.filter((p) => p.t === 'path' && p.fill === 1);
  const modules = prims.filter((p) => p.t === 'path' && p.fill === 0);
  assert.ok(modules.length > 10);
  assert.ok(modules.every((p) => p.fillRgb?.join() === ink.join()));
  assert.ok(field.every((p) => !p.fillRgb));
});

test('coloured QR still decodes', () => {
  const side = 328;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const p of qrPrims('3001', 0, 0, side, '#0a3463') as Extract<Prim, { t: 'path' }>[]) {
    const xs = p.pts.map(([x]) => x);
    const ys = p.pts.map(([, y]) => y);
    const c = p.fillRgb ? p.fillRgb.map((v) => Math.round(v * 255)) : [255, 255, 255];
    for (let y = Math.round(Math.min(...ys)); y < Math.round(Math.max(...ys)); y++)
      for (let x = Math.round(Math.min(...xs)); x < Math.round(Math.max(...xs)); x++) {
        const i = (y * side + x) * 4;
        pixels[i] = c[0];
        pixels[i + 1] = c[1];
        pixels[i + 2] = c[2];
      }
  }
  assert.equal(jsQR(pixels, side, side)?.data, 'https://www.bricklink.com/v2/search.page?q=3001#T=P');
});

test('label prims keep working for legacy settings without the new fields', () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<Settings>;
  delete legacy.borderCorners;
  delete legacy.qrColor;
  delete legacy.textColor;
  delete legacy.customTextColor;
  const prims = labelPrims(part, { ...DEFAULT_SETTINGS, ...(legacy as Settings) }, 42);
  assert.ok(prims.length > 0);
});
