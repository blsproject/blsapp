import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, labelPrims, textWidth } from '../src/lib/label.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';
const part = { partId: '3001', name: 'Brick', number: '3001' };

test('underline is number-only, width-matched, ink-matched and shared with PDF', async () => {
  for (const numberBold of [false, true]) {
    const s = { ...DEFAULT_SETTINGS, numberUnderline: true, numberBold, showNumberPrefix: true, numberPrefix: 'Part #', output: 'letter' as const, customTextColor: true, textColor: '#006b9a', showDrawing: false };
    const ps = labelPrims(part, s, 42);
    const num = ps.find(p => p.t === 'text' && p.text === '3001')!;
    assert.equal(num.t, 'text');
    if (num.t !== 'text') continue;
    const paths = ps.filter(p => p.t === 'path');
    assert.equal(paths.length, 1);
    const line = paths[0];
    assert.equal(line.pts[0][0], num.x);
    assert.ok(line.pts.every(([,y]) => y > num.y));
    assert.ok(Math.abs(Math.max(...line.pts.map(([x]) => x)) - num.x - textWidth(num.text, num.size, numberBold)) < 1e-9);
    assert.deepEqual(line.fillRgb, num.rgb);
    const off = labelPrims(part, { ...s, numberUnderline: false }, 42);
    assert.deepEqual(ps.filter(p => p.t !== 'path'), off);
    const pdf = await pagesToPdf([{ w: 42, h: 12, prims: ps }]).text();
    assert.ok(pdf.startsWith('%PDF'));
  }
});

test('hidden numbers and Artwork Only suppress underline without clearing setting', () => {
  for (const extra of [{ showNumber: false }, { centerArtwork: true }]) {
    const s = { ...DEFAULT_SETTINGS, ...extra, numberUnderline: true };
    assert.deepEqual(labelPrims(part, s, 42), labelPrims(part, { ...s, numberUnderline: false }, 42));
  }
});
