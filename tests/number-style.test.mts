import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SETTINGS,
  labelLength,
  labelPrims,
  textWidth,
  type Prim,
  type Settings,
} from '../src/lib/label.ts';

const part = { partId: '3001', name: 'Brick 2 x 4', number: '3001' };
type TextPrim = Extract<Prim, { t: 'text' }>;

const texts = (prims: Prim[]) => prims.filter((p): p is TextPrim => p.t === 'text');
const strings = (prims: Prim[]) => texts(prims).map((p) => p.text);
const find = (prims: Prim[], text: string) => texts(prims).find((p) => p.text === text);

/** Precut stock label: fixed geometry, no artwork, so only text matters. */
const base: Settings = { ...DEFAULT_SETTINGS, output: 'avery5163', showDrawing: false };
/** Tape label: known printable band and an explicit, tight length. */
const tape: Settings = {
  ...DEFAULT_SETTINGS,
  output: 'tape',
  tape: 12,
  lengthMode: 'fixed',
  length: 60,
  showDrawing: false,
};

const primsOf = (s: Partial<Settings>, r = part, length = 101.6) =>
  labelPrims(r, { ...base, ...s } as Settings, length);
const tapePrims = (s: Partial<Settings>, length = 60) =>
  labelPrims(part, { ...tape, ...s } as Settings, length);

const numberPrim = (prims: Prim[], number = part.number) => {
  const p = find(prims, number);
  assert.ok(p, `missing number text ${number} in ${JSON.stringify(strings(prims))}`);
  return p!;
};
const namePrim = (prims: Prim[], name = 'Brick') => {
  const p = find(prims, name);
  assert.ok(p, `missing name text ${name} in ${JSON.stringify(strings(prims))}`);
  return p!;
};
const sizePrim = (prims: Prim[], size = '2 x 4') => {
  const p = find(prims, size);
  assert.ok(p, `missing size text ${size} in ${JSON.stringify(strings(prims))}`);
  return p!;
};

/** Right edge of every text primitive, in label millimetres. */
const rightEdges = (prims: Prim[]) =>
  texts(prims).map((p) => ({ text: p.text, x: p.x, right: p.x + textWidth(p.text, p.size, p.bold) }));

test('number style settings default to off with a "Part #" prefix', () => {
  assert.equal(DEFAULT_SETTINGS.numberBold, false);
  assert.equal(DEFAULT_SETTINGS.showNumberPrefix, false);
  assert.equal(DEFAULT_SETTINGS.numberPrefix, 'Part #');
});

test('name and size text stay bold for every emphasis and type order', () => {
  for (const emphasis of ['name', 'size', 'number'] as const) {
    for (const typePlacement of ['left', 'right'] as const) {
      for (const numberBold of [false, true]) {
        const s = { emphasis, typePlacement, numberBold };
        const prims = primsOf(s);
        const label = `${emphasis}/${typePlacement}/numberBold=${numberBold}`;
        assert.equal(namePrim(prims).bold, true, `name ${label}`);
        assert.equal(sizePrim(prims).bold, true, `size ${label}`);
      }
    }
  }
});

test('the number is bold only when Bold Part # is enabled', () => {
  for (const emphasis of ['name', 'size', 'number'] as const) {
    for (const typePlacement of ['left', 'right'] as const) {
      const plain = primsOf({ emphasis, typePlacement, numberBold: false });
      assert.equal(numberPrim(plain).bold, false, `regular number ${emphasis}/${typePlacement}`);
      const bold = primsOf({ emphasis, typePlacement, numberBold: true });
      assert.equal(numberPrim(bold).bold, true, `bold number ${emphasis}/${typePlacement}`);
    }
  }
  // Emphasis no longer decides the number's weight: Start With Part # keeps it regular.
  assert.equal(numberPrim(primsOf({ emphasis: 'number' })).bold, false);
  assert.equal(numberPrim(primsOf({ emphasis: 'name' })).bold, false);
});

test('Bold Part # also applies on tape output and in every element size', () => {
  for (const size of ['small', 'medium', 'large'] as const) {
    const s = { elementSizes: { ...DEFAULT_SETTINGS.elementSizes, number: size } };
    assert.equal(numberPrim(tapePrims({ ...s, numberBold: false })).bold, false);
    assert.equal(numberPrim(tapePrims({ ...s, numberBold: true })).bold, true);
  }
});

test('prefix renders as its own regular segment right before the number', () => {
  const prims = primsOf({ showNumberPrefix: true });
  const all = texts(prims);
  const prefix = find(prims, 'Part #');
  assert.ok(prefix, `missing prefix segment in ${JSON.stringify(strings(prims))}`);
  const number = numberPrim(prims);
  assert.equal(prefix!.bold, false, 'prefix is regular weight');
  // A separate <text> primitive, immediately before the number in draw order.
  assert.equal(all.indexOf(prefix!), all.indexOf(number) - 1, 'prefix precedes the number');
  // Baseline aligned with the number, and sitting to its left in the same row.
  assert.equal(prefix!.y, number.y, 'prefix baseline matches the number');
  assert.ok(prefix!.x < number.x, 'prefix sits left of the number');
  assert.ok(
    prefix!.x + textWidth(prefix!.text, prefix!.size, prefix!.bold) <= number.x + 1e-9,
    'prefix does not overlap the number',
  );
  // Prefix is 0.55 x the number font size.
  assert.ok(
    Math.abs(prefix!.size - number.size * 0.55) < 1e-6,
    `prefix ${prefix!.size} vs number ${number.size}`,
  );
});

test('prefix stays adjacent to the number in every order and emphasis', () => {
  for (const emphasis of ['name', 'size', 'number'] as const) {
    for (const typePlacement of ['left', 'right'] as const) {
      const prims = primsOf({ emphasis, typePlacement, showNumberPrefix: true });
      const all = texts(prims);
      const prefix = find(prims, 'Part #');
      const number = numberPrim(prims);
      assert.ok(prefix, `missing prefix ${emphasis}/${typePlacement}`);
      assert.equal(all.indexOf(prefix!), all.indexOf(number) - 1, `adjacent ${emphasis}/${typePlacement}`);
      assert.equal(prefix!.y, number.y, `aligned ${emphasis}/${typePlacement}`);
      assert.ok(Math.abs(prefix!.size - number.size * 0.55) < 1e-6, `scaled ${emphasis}/${typePlacement}`);
    }
  }
});

test('prefix text is trimmed and its own setting is required', () => {
  const trimmed = primsOf({ showNumberPrefix: true, numberPrefix: '  ID  ' });
  assert.ok(find(trimmed, 'ID'), `trimmed prefix in ${JSON.stringify(strings(trimmed))}`);
  assert.ok(!strings(trimmed).some((t) => t !== t.trim()), 'no padded segments');

  const off = primsOf({ showNumberPrefix: false, numberPrefix: 'ID' });
  assert.ok(!find(off, 'ID'), 'prefix hidden when the toggle is off');

  for (const numberPrefix of ['', '   ']) {
    const blank = primsOf({ showNumberPrefix: true, numberPrefix });
    const plain = primsOf({ showNumberPrefix: false, numberPrefix });
    assert.deepEqual(strings(blank), strings(plain), `blank prefix "${numberPrefix}" adds nothing`);
  }

  // Legacy settings without the field fall back to "Part #".
  const legacy = { ...base, showNumberPrefix: true } as Partial<Settings>;
  delete legacy.numberPrefix;
  assert.ok(find(labelPrims(part, legacy as Settings, 101.6), 'Part #'), 'legacy default prefix');
});

test('no prefix segment when the part number is hidden', () => {
  const prims = primsOf({ showNumber: true, showNumberPrefix: true });
  assert.ok(find(prims, 'Part #'), 'prefix present with the number');
  const hidden = primsOf({ showNumber: false, showNumberPrefix: true });
  assert.ok(!strings(hidden).includes('Part #'), `no prefix: ${JSON.stringify(strings(hidden))}`);
  assert.ok(!strings(hidden).includes(part.number), 'number hidden');
});

test('a long legacy prefix still fits inside the label', () => {
  const long = 'Part number of this piece is printed on the label';
  assert.ok(long.length > 40, 'longer than the UI limit');

  const s: Settings = { ...tape, showNumberPrefix: true, numberPrefix: long };
  const prims = labelPrims(part, s, 60);
  for (const edge of rightEdges(prims)) {
    assert.ok(edge.x >= 0, `${edge.text} starts at ${edge.x}`);
    assert.ok(edge.right <= 60 + 1e-6, `${edge.text} ends at ${edge.right} > 60`);
  }
  const known = new Set([part.number, 'Brick', '2 x 4']);
  const prefix = texts(prims).find((p) => !known.has(p.text) && long.startsWith(p.text.replace(/\.\.\.$/, '')));
  assert.ok(prefix, `prefix rendered in ${JSON.stringify(strings(prims))}`);
  assert.equal(prefix!.bold, false, 'prefix stays regular when shrunk to fit');

  // Auto length grows to hold the text instead of clipping it.
  const auto: Settings = { ...s, lengthMode: 'auto' };
  const len = labelLength(part, auto);
  assert.ok(Number.isFinite(len) && len > 0, `auto length ${len}`);
  for (const edge of rightEdges(labelPrims(part, auto, len))) {
    assert.ok(edge.right <= len + 1e-6, `${edge.text} ends at ${edge.right} > ${len}`);
  }
});

test('prefix keeps the block inside narrow labels and every tape width', () => {
  for (const width of [6, 9, 12, 18, 24, 36] as const) {
    for (const length of [14, 22, 42]) {
      const s: Settings = { ...tape, tape: width, length, showNumberPrefix: true };
      const prims = labelPrims(part, s, length);
      for (const edge of rightEdges(prims)) {
        assert.ok(edge.right <= length + 1e-6, `${width}mm x ${length}mm: ${edge.text} ends ${edge.right}`);
      }
      const prefix = find(prims, 'Part #');
      const number = find(prims, part.number);
      assert.ok(prefix && number, `${width}mm x ${length}mm: prefix and number render`);
      assert.equal(prefix!.y, number!.y, `${width}mm x ${length}mm baseline`);
      assert.ok(Math.abs(prefix!.size - number!.size * 0.55) < 1e-6, `${width}mm x ${length}mm scale`);
    }
  }
});

test('prefix fits custom part names and numbers without touching the border', () => {
  const custom = { partId: 'x', name: 'Technic Pin with Friction Ridges Lengthwise', number: '2780' };
  const s: Settings = { ...base, border: true, showNumberPrefix: true, numberPrefix: 'ID' };
  const prims = labelPrims(custom, s, 101.6);
  const border = prims.find((p): p is Extract<Prim, { t: 'path' }> => p.t === 'path');
  assert.ok(border, 'border drawn');
  const bx = Math.min(...border!.pts.map(([x]) => x));
  const by = Math.min(...border!.pts.map(([, y]) => y));
  const right = Math.max(...border!.pts.map(([x]) => x));
  const bottom = Math.max(...border!.pts.map(([, y]) => y));
  for (const p of texts(prims)) {
    assert.ok(p.x >= bx, `${p.text} left ${p.x} < ${bx}`);
    assert.ok(p.x + textWidth(p.text, p.size, p.bold) <= right, `${p.text} right overflow`);
    assert.ok(p.y - p.size * 0.72 >= by, `${p.text} top overflow`);
    assert.ok(p.y + p.size * 0.22 <= bottom, `${p.text} bottom overflow`);
  }
  assert.ok(find(prims, 'ID'), 'prefix rendered for the custom part');
});
