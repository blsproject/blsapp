import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { DEFAULT_SETTINGS, TAPES, STOCKS, bricklinkSearchUrl, qrPrims, labelPrims, labelLength, settingsForOutput, textWidth, type Prim, type Settings } from '../src/lib/label.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';
const part = { partId: '3001', name: 'Brick 2 x 4', number: '3001' };
const paths = (p: Prim[]) => p.filter((v) => v.t === 'path');

test('QR primitives decode independently to the encoded BrickLink search URL', () => {
  for (const number of ['3001', 'abc 12&x']) {
    const side = 328;
    const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
    for (const p of paths(qrPrims(number, 0, 0, side))) {
      const xs = p.pts.map(([x]) => x), ys = p.pts.map(([,y]) => y);
      for (let y = Math.round(Math.min(...ys)); y < Math.round(Math.max(...ys)); y++)
        for (let x = Math.round(Math.min(...xs)); x < Math.round(Math.max(...xs)); x++) {
          const i = (y * side + x) * 4;
          pixels[i] = pixels[i+1] = pixels[i+2] = p.fill === 0 ? 0 : 255;
        }
    }
    assert.equal(jsQR(pixels, side, side)?.data, bricklinkSearchUrl(number));
  }
});

test('QR placement reserves space on the requested side and auto length grows', () => {
  const base = { ...DEFAULT_SETTINGS, showDrawing: false, showQr: true };
  const right = labelPrims(part, { ...base, qrPlacement: 'right' }, 42);
  const left = labelPrims(part, { ...base, qrPlacement: 'left' }, 42);
  const background = (p: Prim[]) => paths(p)[0];
  assert.ok(background(right).pts[0][0] > 20);
  assert.ok(background(left).pts[0][0] < 3);
  assert.ok(left.find((p) => p.t === 'text')!.x > right.find((p) => p.t === 'text')!.x);
  assert.ok(labelLength(part, { ...base, lengthMode: 'auto' }) > labelLength(part, { ...base, showQr: false, lengthMode: 'auto' }));
});

test('QR and all-large text fit narrow tapes, fixed stocks and both placements', () => {
  const outputs: Settings[] = [
    ...TAPES.flatMap(({w}) => [20,42,120].map(length => ({...DEFAULT_SETTINGS, tape:w, length}))),
    ...Object.keys(STOCKS).map(output => ({...DEFAULT_SETTINGS, output: output as Settings['output']})),
  ];
  for (const source of outputs) for (const qrPlacement of ['left','right'] as const) {
    const s = settingsForOutput({...source, showQr:true, qrPlacement, elementSizes:{name:'large',size:'large',number:'large',drawing:'large'}});
    const prims = labelPrims(part,s,s.length);
    for (const p of prims) {
      if (p.t === 'path') for (const [x,y] of p.pts) {
        assert.ok(x >= -1e-6 && x <= s.length + 1e-6 && y >= 0 && y <= s.tape, `${s.tape}/${s.length}: ${x},${y}`);
      } else assert.ok(p.x + textWidth(p.text,p.size,p.bold) <= s.length + 1e-6);
    }
  }
});

test('solid, dotted, dashed and double borders produce exportable primitives', async () => {
  for (const borderStyle of ['solid','dotted','dashed','double'] as const) {
    const s = {...DEFAULT_SETTINGS, border:true, borderStyle, showDrawing:false, showName:false, showSize:false, showNumber:false};
    const p = paths(labelPrims(part,s,42));
    assert.equal(p.length, borderStyle === 'double' ? 2 : 1);
    assert.equal(Boolean(p[0].dash), borderStyle === 'dotted' || borderStyle === 'dashed');
    const pdf = await pagesToPdf([{w:42,h:12,prims:p}]).text();
    assert.ok(!/NaN|Infinity/.test(pdf));
  }
});
