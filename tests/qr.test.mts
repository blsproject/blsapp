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
  for (const source of outputs) for (const qrPlacement of ['left','center','right'] as const) for (const borderStyle of ['solid','double'] as const) {
    const s = settingsForOutput({...source, border:true, borderStyle, showQr:true, qrPlacement, elementSizes:{name:'large',size:'large',number:'large',drawing:'large'}});
    const prims = labelPrims(part,s,s.length);
    const borders = paths(prims).filter(p => p.stroke !== null && p.fill === null);
    const inner = borders[borderStyle === 'double' ? 1 : 0];
    const minX=Math.min(...inner.pts.map(p=>p[0]))+inner.sw/2;
    const maxX=Math.max(...inner.pts.map(p=>p[0]))-inner.sw/2;
    const minY=Math.min(...inner.pts.map(p=>p[1]))+inner.sw/2;
    const maxY=Math.max(...inner.pts.map(p=>p[1]))-inner.sw/2;
    for (const qr of paths(prims).filter(p=>p.crisp)) for (const [x,y] of qr.pts)
      assert.ok(x>=minX-1e-6 && x<=maxX+1e-6 && y>=minY-1e-6 && y<=maxY+1e-6, `QR outside ${source.output}/${s.tape}/${borderStyle}: ${x},${y}`);
    for (const p of prims) {
      if (p.t === 'path') for (const [x,y] of p.pts) {
        assert.ok(x >= -1e-6 && x <= s.length + 1e-6 && y >= 0 && y <= s.tape, `${s.tape}/${s.length}: ${x},${y}`);
      } else assert.ok(p.x + textWidth(p.text,p.size,p.bold) <= s.length + 1e-6);
    }
  }
});


test('center QR sits between artwork and text', () => {
  const prims=labelPrims(part,{...DEFAULT_SETTINGS, showQr:true, qrPlacement:'center'},42);
  const qr=paths(prims).filter(p=>p.crisp);
  const artwork=paths(prims).filter(p=>!p.crisp);
  const qrStart=Math.min(...qr.flatMap(p=>p.pts.map(([x])=>x)));
  const qrEnd=Math.max(...qr.flatMap(p=>p.pts.map(([x])=>x)));
  assert.ok(Math.max(...artwork.flatMap(p=>p.pts.map(([x])=>x)))<qrStart);
  assert.ok(prims.filter(p=>p.t==='text').every(p=>p.x>qrEnd));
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
