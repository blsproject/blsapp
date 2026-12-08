import test from 'node:test';

test('Barcode Only caption size presets scale monotonically and default to medium', () => {
  const medium = captions(labelPrims(part, bo(), 42))[0];
  const implicit = captions(labelPrims(part, { ...bo(), barcodeTextSize: undefined }, 42))[0];
  const small = captions(labelPrims(part, bo({ barcodeTextSize: 'small' }), 42))[0];
  const large = captions(labelPrims(part, bo({ barcodeTextSize: 'large' }), 42))[0];
  assert.equal(implicit.size, medium.size);
  assert.ok(small.size < medium.size);
  assert.ok(large.size > medium.size);
});

test('Barcode Only scale helper interpolates continuously and preserves legacy presets', () => {
  assert.equal(barcodeTextScale(bo()), 1);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: 0.5 })), 0.5);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: 1.5 })), 1.5);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: 2.5 })), 2.5);
  assert.equal(barcodeTextScale(bo({ barcodeTextSize: 'small' })), 0.8);
  assert.equal(barcodeTextScale(bo({ barcodeTextSize: 'large' })), 1.25);
  const legacyLarge = captions(labelPrims(part, bo({ barcodeTextSize: 'large' }), 42))[0];
  const maxScale = captions(labelPrims(part, bo({ barcodeTextScale: 2.5 }), 42))[0];
  assert.ok(maxScale.size > legacyLarge.size);
});

test('Barcode Only scale helper clamps finite values and falls back for invalid values', () => {
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: -5 })), 0.5);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: 9 })), 2.5);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: Number.NaN, barcodeTextSize: 'large' })), 1.25);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: Number.POSITIVE_INFINITY, barcodeTextSize: 'small' })), 0.8);
  assert.equal(barcodeTextScale(bo({ barcodeTextScale: undefined, barcodeTextSize: undefined })), 1);
});


test('Barcode Only size presets stay contained and separated from bars above and below', () => {
  for (const size of ['small', 'medium', 'large'] as const) {
    for (const placement of ['above', 'below'] as const) {
      const ps = labelPrims(part, bo({ barcodeTextSize: size, barcodeTextPlacement: placement }), 42);
      const [caption] = captions(ps);
      const [barTop, barBottom] = barSpan(ps);
      const capTop = caption.y - caption.size * 0.8;
      const capBottom = caption.y + caption.size * 0.2;
      const frames = ps.filter(p => p.t === 'path' && p.fill === null);
      const inner = frames.at(-1);
      const lo = inner ? Math.min(...inner.pts.map(([, y]) => y)) : 0;
      const hi = inner ? Math.max(...inner.pts.map(([, y]) => y)) : 12;
      assert.ok(capTop >= lo && capBottom <= hi, `${size} caption outside frame in ${placement}`);
      assert.ok(capBottom <= barTop || capTop >= barBottom, `${size} caption overlaps bars in ${placement}`);
    }
  }
  for (const placement of ['above', 'below'] as const) {
    const ps = labelPrims(part, bo({ barcodeTextScale: 2.5, barcodeTextPlacement: placement }), 42);
    const [caption] = captions(ps);
    const [barTop, barBottom] = barSpan(ps);
    const capTop = caption.y - caption.size * 0.8;
    const capBottom = caption.y + caption.size * 0.2;
    const frames = ps.filter(p => p.t === 'path' && p.fill === null);
    const inner = frames.at(-1);
    const lo = inner ? Math.min(...inner.pts.map(([, y]) => y)) : 0;
    const hi = inner ? Math.max(...inner.pts.map(([, y]) => y)) : 12;
    assert.ok(capTop >= lo && capBottom <= hi, `maximum-scale caption outside frame in ${placement}`);
    assert.ok(capBottom <= barTop || capTop >= barBottom, `maximum-scale caption overlaps bars in ${placement}`);
  }
});

test('Barcode Only shrinks text to preserve a long number within label width', () => {
  const number = '1234567890123456789012345678901234567890';
  const length = 20;
  const [caption] = captions(labelPrims({ ...part, number }, bo({ barcodeShowTitle: false }), length));
  assert.equal(caption.text, number);
  assert.ok(caption.x >= 0);
  assert.ok(caption.x + textWidth(caption.text, caption.size, false) <= length);
});

import assert from 'node:assert/strict';
import { barcodeBits } from '../src/lib/barcode.ts';
import { DEFAULT_SETTINGS, barcodePrims, labelPrims, labelLength, buildPages, textWidth, BRAND_LABEL, barcodeTextScale, type Prim, type Resolved, type Settings } from '../src/lib/label.ts';
import { STARTER_SET, PART_MAP } from '../src/lib/artwork-catalog.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';

const part = { partId: '3001', name: 'Brick', number: '3001' };
const black = (ps: Prim[]) => ps.filter(p => p.t === 'path' && p.fill === 0);

test('Code 128 numeric data contains start C, exact digit pairs, checksum, stop', () => {
  // 3001: Start C=105, data=30 and 1, checksum=(105+30+2)%103=34.
  const patterns = ['211232', '212123', '222122', '131123', '2331112'];
  const expected = patterns.map(pattern => [...pattern].map((n, i) => (i % 2 ? '0' : '1').repeat(+n)).join('')).join('');
  assert.equal(barcodeBits('3001'), expected);
  assert.equal(barcodeBits(''), '');
  assert.equal(barcodeBits('\n'), '');
});

test('vector bars reproduce encoded modules and ten-module quiet zones exactly', () => {
  for (const id of STARTER_SET) {
    const bits = barcodeBits(id);
    const paths = barcodePrims(bits, 0, 0, bits.length + 20, 5);
    const reconstructed = new Array(bits.length + 20).fill('0');
    for (const p of black(paths)) {
      if (p.t !== 'path') continue;
      const xs = p.pts.map(([x]) => x);
      for (let x = Math.min(...xs); x < Math.max(...xs); x++) reconstructed[x] = '1';
    }
    assert.equal(reconstructed.join(''), '0'.repeat(10) + bits + '0'.repeat(10));
    assert.ok(PART_MAP.has(id));
  }
});

test('barcode reserves bottom band, excludes nonstarter/brand and respects Artwork Only', () => {
  const s = { ...DEFAULT_SETTINGS, showBarcode: true, showDrawing: false };
  const ps = labelPrims(part, s, 42);
  const bars = black(ps);
  assert.ok(bars.length > 10);
  const barTop = Math.min(...bars.flatMap(p => p.t === 'path' ? p.pts.map(([, y]) => y) : []));
  for (const p of ps) if (p.t === 'text') assert.ok(p.y < barTop);
  const nonstarter = { partId: 'not-starter', name: 'Brick', number: '973pb1234' };
  assert.ok(black(labelPrims(nonstarter, s, 42)).length > 10);
  assert.notDeepEqual(labelPrims(nonstarter, s, 42), labelPrims(nonstarter, { ...s, showBarcode: false }, 42));
  for (const r of [BRAND_LABEL, { ...part, partId: 'custom-logo', name: 'Logo' }]) {
    assert.deepEqual(labelPrims(r, s, 42), labelPrims(r, { ...s, showBarcode: false }, 42));
  }
  assert.deepEqual(labelPrims(part, { ...s, centerArtwork: true }, 42), labelPrims(part, { ...s, centerArtwork: true, showBarcode: false }, 42));
  const length = labelLength(part, { ...s, lengthMode: 'auto' });
  assert.ok(length >= (barcodeBits(part.number).length + 20) * 0.25 + 2.4);
  const pdf = pagesToPdf(buildPages([{ partId: '3001', qty: 1 }], { ...s, brandLabel: false }));
  assert.ok(pdf.size > 500);
});


test('restored barcode band uses 34% of printable inner height', () => {
  const ps = labelPrims(part, { ...DEFAULT_SETTINGS, showBarcode: true, showDrawing: false }, 42);
  const ys = black(ps).flatMap(p => p.t === 'path' ? p.pts.map(([, y]) => y) : []);
  // 12 mm tape has 9 mm printable band, less 7% padding on each side.
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 9 * 0.86 * 0.34) < 1e-9);
});

test('Barcode Only centers small text above barcode with no artwork or QR', () => {
  const s = { ...DEFAULT_SETTINGS, showBarcode: true, barcodeOnly: true, showQr: true, showNumber: false, showName: false, barcodeTextPlacement: 'above' as const };
  const ps = labelPrims(part, s, 42);
  const texts = ps.filter(p => p.t === 'text');
  assert.deepEqual(texts.map(p => p.text), ['Brick · 3001']);
  assert.ok(texts.every(p => p.size <= 2.4));
  const ys = black(ps).flatMap(p => p.t === 'path' ? p.pts.map(([, y]) => y) : []);
  assert.ok(texts.every(p => p.y < Math.min(...ys)));
  assert.deepEqual(ps, labelPrims(part, { ...s, showDrawing: false, showQr: false }, 42));
  const other = { ...part, partId: 'custom-logo', name: 'Logo' };
  assert.deepEqual(labelPrims(other, s, 42), labelPrims(other, { ...s, barcodeOnly: false }, 42));
});

const bo = (extra: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, showBarcode: true, barcodeOnly: true, showDrawing: false, showQr: false, ...extra });
const captions = (ps: Prim[]) => ps.filter(p => p.t === 'text');
const barYs = (ps: Prim[]) => black(ps).flatMap(p => p.t === 'path' ? p.pts.map(([, y]) => y) : []);
const barSpan = (ps: Prim[]) => [Math.min(...barYs(ps)), Math.max(...barYs(ps))] as const;

test('Barcode Only caption shows title and/or number as one centred line for every visibility combo', () => {
  for (const placement of ['above', 'below'] as const) {
    const cases = [
      [true, true, 'Brick · 3001'],
      [true, false, 'Brick'],
      [false, true, '3001'],
      [false, false, undefined],
    ] as const;
    for (const [barcodeShowTitle, barcodeShowNumber, text] of cases) {
      const ps = labelPrims(part, bo({ barcodeShowTitle, barcodeShowNumber, barcodeTextPlacement: placement }), 42);
      const cs = captions(ps);
      assert.deepEqual(cs.map(p => p.text), text ? [text] : []);
      assert.ok(cs.every(p => p.size <= 2.4));
      assert.ok(cs.every(p => p.t === 'text' && p.x >= 0 && p.x + textWidth(p.text, p.size, false) <= 42));
    }
  }
});

test('Barcode Only caption keeps the same baseline across combos and placement moves it to the opposite edge', () => {
  const baseline = (placement: 'above' | 'below', title: boolean, number: boolean) =>
    captions(labelPrims(part, bo({ barcodeShowTitle: title, barcodeShowNumber: number, barcodeTextPlacement: placement }), 42))[0].y;
  assert.equal(baseline('above', true, true), baseline('above', false, true));
  assert.equal(baseline('above', true, true), baseline('above', true, false));
  assert.equal(baseline('below', true, true), baseline('below', true, false));
  assert.ok(baseline('below', true, true) > baseline('above', true, true));
  const above = labelPrims(part, bo({ barcodeTextPlacement: 'above' }), 42);
  const below = labelPrims(part, bo({ barcodeTextPlacement: 'below' }), 42);
  assert.ok(captions(above)[0].y < barSpan(above)[0]);
  assert.ok(captions(below)[0].y > barSpan(below)[1]);
});

test('Barcode Only bars keep the same position for any caption and fill the full inner height when hidden', () => {
  const span = (title: boolean, number: boolean) => barSpan(labelPrims(part, bo({ barcodeShowTitle: title, barcodeShowNumber: number }), 42));
  assert.deepEqual(span(true, true), span(true, false));
  assert.deepEqual(span(true, true), span(false, true));
  const [top, bottom] = span(true, true);
  const [fullTop, fullBottom] = span(false, false);
  const barsBoth = bottom - top;
  const barsNone = fullBottom - fullTop;
  assert.ok(Math.abs(barsNone - barsBoth / 0.6) < 1e-9);
  assert.ok(Math.abs(fullBottom - fullTop) > 0);
  const below = barSpan(labelPrims(part, bo({ barcodeTextPlacement: 'below' }), 42));
  assert.equal(below[0], fullTop);
  assert.ok(Math.abs(below[1] - (fullBottom - (fullBottom - fullTop) * 0.4)) < 1e-9);
});

test('Barcode Only above and below placements do not overlap and stay inside the printable padding and border', () => {
  for (const extra of [{}, { border: true, borderStyle: 'double' as const, borderPadding: 'roomy' as const }, { border: true, borderPadding: 'tight' as const }]) {
    for (const placement of ['above', 'below'] as const) {
      const ps = labelPrims(part, bo({ ...extra, barcodeTextPlacement: placement }), 42);
      const [c] = captions(ps);
      const [barTop, barBottom] = barSpan(ps);
      const capTop = c.y - c.size * 0.8;
      const capBottom = c.y + c.size * 0.2;
      assert.ok(capBottom <= barTop || capTop >= barBottom, `overlap in ${placement}`);
      const frames = ps.filter(p => p.t === 'path' && p.fill === null);
      const inner = frames.length ? frames[frames.length - 1] : null;
      const lo = inner ? Math.min(...inner.pts.map(([, y]) => y)) : 0;
      const hi = inner ? Math.max(...inner.pts.map(([, y]) => y)) : 12;
      assert.ok(capTop >= lo && capBottom <= hi, `caption outside frame in ${placement}`);
      assert.ok(barTop >= lo && barBottom <= hi, `bars outside frame in ${placement}`);
    }
  }
});

test('Barcode Only ellipsizes the title first and never shortens the number', () => {
  const long = { ...part, name: 'Extremely long technic brick name that cannot fit' };
  const ps = labelPrims(long, bo({ barcodeShowTitle: true, barcodeShowNumber: true }), 20);
  const [c] = captions(ps);
  assert.ok(c.text.endsWith(' · 3001'));
  assert.ok(c.text.includes('...'));
  assert.ok(c.x >= 0 && c.x + textWidth(c.text, c.size, false) <= 20);
  const numberOnly = captions(labelPrims(long, bo({ barcodeShowTitle: false }), 20));
  assert.deepEqual(numberOnly.map(p => p.text), ['3001']);
});

test('Barcode Only is suppressed when Add Barcode is off, even with barcodeOnly saved true', () => {
  const s = { ...DEFAULT_SETTINGS, barcodeOnly: true, showBarcode: false, showDrawing: false };
  const normal = { ...s, barcodeOnly: false };
  assert.deepEqual(labelPrims(part, s, 42), labelPrims(part, normal, 42));
  assert.equal(black(labelPrims(part, s, 42)).length, 0);
  assert.equal(labelLength(part, { ...s, lengthMode: 'auto' }), labelLength(part, { ...normal, lengthMode: 'auto' }));
});

test('Barcode Only auto length follows the bars when Add Barcode and Barcode Only are both on', () => {
  const length = labelLength(part, bo({ lengthMode: 'auto' }));
  assert.ok(length >= (barcodeBits(part.number).length + 20) * 0.33);
});

const extendedIds = ['973pb1234', '3001a', '123-4'] as const;
const extended = (partId: string, number = partId): Resolved => ({ partId, name: 'Brick', number });
/** Rebuilds the module string from black bar x-positions; index 0 is the left edge of the quiet zone. */
const modulesOf = (ps: Prim[], x0: number, m: number, n: number) => {
  const out = new Array<string>(n).fill('0');
  for (const p of black(ps)) {
    if (p.t !== 'path') continue;
    const xs = p.pts.map(([x]) => x);
    const from = Math.round((Math.min(...xs) - x0) / m);
    const to = Math.round((Math.max(...xs) - x0) / m);
    for (let i = from; i < to; i++) out[i] = '1';
  }
  return out.join('');
};

test('extended catalog IDs get exact Code 128 bars in the regular layout', () => {
  for (const id of extendedIds) {
    const bits = barcodeBits(id);
    const n = bits.length + 20;
    const width = n * 0.33;
    const ps = labelPrims(extended(id), { ...DEFAULT_SETTINGS, showBarcode: true, showDrawing: false }, 80);
    const x0 = (80 - width) / 2;
    assert.equal(modulesOf(ps, x0, 0.33, n), '0'.repeat(10) + bits + '0'.repeat(10), id);
    const [top, bottom] = barSpan(ps);
    assert.deepEqual(black(ps), black(barcodePrims(bits, x0, top, width, bottom - top)), id);
  }
});

test('extended catalog IDs in Barcode Only show exact bars and a caption, with no artwork or QR', () => {
  for (const id of extendedIds) {
    const bits = barcodeBits(id);
    const n = bits.length + 20;
    const width = n * 0.33;
    const s = bo({ showQr: true, showDrawing: true });
    const ps = labelPrims(extended(id), s, 80);
    const x0 = (80 - width) / 2;
    assert.equal(modulesOf(ps, x0, 0.33, n), '0'.repeat(10) + bits + '0'.repeat(10), id);
    const [top, bottom] = barSpan(ps);
    assert.deepEqual(black(ps), black(barcodePrims(bits, x0, top, width, bottom - top)), id);
    assert.deepEqual(captions(ps).map(p => p.text), [`Brick · ${id}`], id);
    assert.ok(ps.every(p => p.t === 'text' || p.fill === 0 || p.fill === 1), id);
    assert.deepEqual(ps, labelPrims(extended(id), bo(), 80), id);
  }
});

test('auto length in Barcode Only reserves the full encoded extended number', () => {
  for (const id of extendedIds) {
    const r = extended(id);
    const s = bo({ lengthMode: 'auto' });
    const len = labelLength(r, s);
    assert.ok(len >= (barcodeBits(id).length + 20) * 0.33, id);
    for (const p of black(labelPrims(r, s, len))) {
      if (p.t === 'path') for (const [x] of p.pts) assert.ok(x >= 0 && x <= len, id);
    }
  }
  assert.ok(labelLength(extended('973pb1234'), bo({ lengthMode: 'auto' })) > labelLength(part, bo({ lengthMode: 'auto' })));
});

test('nonstarter IDs print through buildPages with name and number overrides', () => {
  const s = bo({ brandLabel: false });
  const [page] = buildPages([{ uid: 'x', partId: '973pb1234', qty: 1, name: 'Plate', number: '973pb1234' }], s);
  assert.deepEqual(captions(page.prims).map(p => p.text), ['Plate · 973pb1234']);
  assert.ok(black(page.prims).length > 10);
  assert.ok(pagesToPdf([page]).size > 500);
});
