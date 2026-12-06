import test from 'node:test';
import assert from 'node:assert/strict';
import { barcodeBits } from '../src/lib/barcode.ts';
import { DEFAULT_SETTINGS, barcodePrims, labelPrims, labelLength, buildPages, BRAND_LABEL, type Prim } from '../src/lib/label.ts';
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
  for (const r of [{ ...part, partId: 'not-starter' }, BRAND_LABEL]) {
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
  const s = { ...DEFAULT_SETTINGS, barcodeOnly: true, showQr: true, showNumber: false, showName: false };
  const ps = labelPrims(part, s, 42);
  const texts = ps.filter(p => p.t === 'text');
  assert.deepEqual(texts.map(p => p.text), ['Brick', '3001']);
  assert.ok(texts.every(p => p.size <= 2.4));
  const ys = black(ps).flatMap(p => p.t === 'path' ? p.pts.map(([, y]) => y) : []);
  assert.ok(texts.every(p => p.y < Math.min(...ys)));
  assert.deepEqual(ps, labelPrims(part, { ...s, showDrawing: false, showQr: false }, 42));
  const other = { ...part, partId: 'nonstarter' };
  assert.deepEqual(labelPrims(other, s, 42), labelPrims(other, { ...s, barcodeOnly: false }, 42));
});
