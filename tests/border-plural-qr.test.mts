import test from 'node:test';
import assert from 'node:assert/strict';
import jsQR from 'jsqr';
import { DEFAULT_SETTINGS, bricklinkSearchUrl, labelPrims, qrPrims, type Prim, type Settings } from '../src/lib/label.ts';
import { pluralWord, pluralizeType, typeNoun } from '../src/lib/plural.ts';

const part = { partId: '3001', name: 'Brick 2 x 4', number: '3001' };
const texts = (prims: Prim[]) => prims.filter((p): p is Extract<Prim, { t: 'text' }> => p.t === 'text').map((p) => p.text);
const paths = (prims: Prim[]) => prims.filter((p): p is Extract<Prim, { t: 'path' }> => p.t === 'path');
const base: Settings = { ...DEFAULT_SETTINGS, output: 'avery5163', border: true, showDrawing: false };

test('pluralWord follows English rules and keeps capitalisation', () => {
  const cases: [string, string][] = [
    ['Plate', 'Plates'], ['Brick', 'Bricks'], ['Glass', 'Glasses'], ['Bush', 'Bushes'], ['Box', 'Boxes'],
    ['Leaf', 'Leaves'], ['Torso', 'Torsos'], ['Accessory', 'Accessories'], ['Key', 'Keys'],
    ['Legs', 'Legs'], ['Equipment', 'Equipment'], ['Hips', 'Hips'], ['TILE', 'TILES'],
  ];
  for (const [a, b] of cases) assert.equal(pluralWord(a), b, a);
});

test('pluralizeType changes only the head noun', () => {
  const cases: [string, string][] = [
    ['Plate', 'Plates'],
    ['Plate with Clip', 'Plates with Clip'],
    ['Technic Pin with Friction Ridges', 'Technic Pins with Friction Ridges'],
    ['Minifig Torso with Arms', 'Minifig Torsos with Arms'],
    ['Door Train Left', 'Doors Train Left'],
    ['Slope Inverted 45°', 'Slopes Inverted 45°'],
    ['Wedge Plate Left', 'Wedge Plates Left'],
    ['Equipment Stretcher', 'Equipment Stretchers'],
    ['Hinge Window Frame with Octagonal Panel', 'Hinge Window Frames with Octagonal Panel'],
    ['Tile, Round', 'Tiles, Round'],
    ['', ''],
  ];
  for (const [a, b] of cases) assert.equal(pluralizeType(a), b, a);
});

test('Plural Type pluralizes the label text only when enabled', () => {
  assert.ok(texts(labelPrims(part, base, 101.6)).join(' ').includes('Brick'));
  assert.ok(!texts(labelPrims(part, base, 101.6)).join(' ').includes('Bricks'));
  assert.ok(texts(labelPrims(part, { ...base, pluralType: true }, 101.6)).join(' ').includes('Bricks'));
});

test('BrickLink search adds the singular type noun and a Parts-only filter', () => {
  assert.equal(typeNoun('Plate Special Round with Rotation Stem'), 'Plate');
  assert.equal(bricklinkSearchUrl('3001', 'Brick 2 x 4'), 'https://www.bricklink.com/v2/search.page?q=3001%20Brick#T=P');
  assert.equal(bricklinkSearchUrl('3023', 'Plate 1 x 2'), 'https://www.bricklink.com/v2/search.page?q=3023%20Plate#T=P');
  assert.equal(bricklinkSearchUrl(' 3001 '), 'https://www.bricklink.com/v2/search.page?q=3001#T=P');
});

test('label QR encodes the number + type search and still decodes', () => {
  const s: Settings = { ...base, showQr: true, qrPlacement: 'left', border: false };
  const side = 328;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (const p of paths(qrPrims(part.number, 0, 0, side, '#000000', part.name))) {
    const xs = p.pts.map(([x]) => x);
    const ys = p.pts.map(([, y]) => y);
    const c = p.fill === 0 ? 0 : 255;
    for (let y = Math.round(Math.min(...ys)); y < Math.round(Math.max(...ys)); y++)
      for (let x = Math.round(Math.min(...xs)); x < Math.round(Math.max(...xs)); x++) {
        const i = (y * side + x) * 4;
        pixels[i] = pixels[i + 1] = pixels[i + 2] = c;
      }
  }
  assert.equal(jsQR(pixels, side, side)?.data, 'https://www.bricklink.com/v2/search.page?q=3001%20Brick#T=P');
  // The label itself uses the same name-aware QR as the standalone helper.
  const crisp = paths(labelPrims(part, s, 101.6)).filter((p) => p.crisp).length;
  assert.equal(crisp, paths(qrPrims(part.number, 0, 0, 10, '#000000', part.name)).length);
});

test('border thickness scales the stroke; default matches Regular', () => {
  const sw = (w?: Settings['borderWidth']) => paths(labelPrims(part, { ...base, ...(w ? { borderWidth: w } : {}) }, 101.6))[0].sw;
  assert.equal(sw(), sw('regular'));
  assert.ok(sw('thin') < sw('regular') && sw('regular') < sw('thick'));
});

/** Smallest distance from the border to any text, horizontally or vertically. */
function textClearance(s: Settings) {
  const prims = labelPrims(part, s, 101.6);
  const border = paths(prims)[0];
  const bx = Math.min(...border.pts.map(([x]) => x));
  const by = Math.min(...border.pts.map(([, y]) => y));
  const t = prims.filter((p): p is Extract<Prim, { t: 'text' }> => p.t === 'text');
  const left = Math.min(...t.map((p) => p.x)) - bx;
  const top = Math.min(...t.map((p) => p.y - p.size * 0.72)) - by;
  return { left, top, size: Math.max(...t.map((p) => p.size)) };
}

test('border padding moves content away from the border', () => {
  const tight = textClearance({ ...base, borderPadding: 'tight' });
  const normal = textClearance({ ...base, borderPadding: 'normal' });
  const roomy = textClearance({ ...base, borderPadding: 'roomy' });
  assert.ok(tight.left < normal.left && normal.left < roomy.left, JSON.stringify({ tight, normal, roomy }));
  assert.ok(roomy.size <= normal.size + 1e-9, 'roomy text never grows');
  // Legacy settings without the field behave like Normal.
  const legacy = { ...base } as Partial<Settings>;
  delete legacy.borderPadding;
  assert.deepEqual(textClearance(legacy as Settings), normal);
});

test('thick double border keeps text inside the inner line on tape', () => {
  const s: Settings = { ...DEFAULT_SETTINGS, border: true, borderStyle: 'double', borderWidth: 'thick', showDrawing: false, tape: 12 };
  const prims = labelPrims(part, s, 60);
  const inner = paths(prims)[1];
  const innerX = Math.min(...inner.pts.map(([x]) => x)) + inner.sw / 2;
  for (const p of prims) if (p.t === 'text') assert.ok(p.x >= innerX, `${p.text} at ${p.x} inside ${innerX}`);
});
