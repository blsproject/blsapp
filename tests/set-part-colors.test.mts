import test from 'node:test';
import assert from 'node:assert/strict';
import type { QueueItem } from '../src/lib/label.ts';
import type { SetPart } from '../src/lib/set-inventory.ts';
import {
  colorEntries,
  indexPalette,
  initialSelection,
  legacyEntries,
  matchSetItem,
  mergeSetItems,
  partColorKey,
  resolveImportedColor,
  toPartColorSpec,
  UNRESOLVED_COLOR_REASON,
  type PaletteEntry,
} from '../src/lib/set-part-colors.ts';

const palette = indexPalette([
  { id: 4, name: 'Red', hex: '#c91a09' },
  { id: 15, name: 'White', hex: '#f4f4f4' },
  { id: 86, name: 'Light Bluish Gray', hex: '#a0a5a9' },
] satisfies PaletteEntry[]);

const isAll = () => true;

const part = (partId: string, colors: SetPart['colors']): SetPart => ({
  partId,
  name: `Part ${partId}`,
  quantity: colors.reduce((sum, c) => sum + c.quantity, 0),
  colors,
});

const single = part('3001', [{ colorId: 4, colorName: 'Red', rgb: 'C91A09', quantity: 6 }]);
const multi = part('3020', [
  { colorId: 15, colorName: 'White', rgb: 'F4F4F4', quantity: 4 },
  { colorId: 86, colorName: 'Light Bluish Gray', rgb: 'A0A5A9', quantity: 2 },
  { colorId: 4, colorName: 'Red', rgb: 'C91A09', quantity: 1 },
]);
const unknown = part('3623', [{ colorId: 9999, colorName: 'Imported Only', rgb: '123456', quantity: 3 }]);
const noColorId = part('3024', [{ colorId: null, colorName: 'Unnamed', rgb: null, quantity: 2 }]);

test('imported colors resolve only by canonical palette id', () => {
  assert.deepEqual(resolveImportedColor({ colorId: 4, colorName: 'Whatever', rgb: '000000', quantity: 1 }, palette), {
    colorId: 4,
    name: 'Red',
    hex: '#c91a09',
  });
  assert.equal(resolveImportedColor({ colorId: 9999, colorName: 'Red', rgb: 'C91A09', quantity: 1 }, palette), null);
  assert.equal(resolveImportedColor({ colorId: null, colorName: 'Red', rgb: 'C91A09', quantity: 1 }, palette), null);
});

test('legacy entries keep one row per matched part and are all auto-selected', () => {
  const entries = legacyEntries([single, multi, unknown], (id) => id !== '3623');
  assert.deepEqual(entries.map((e) => e.key), ['3001', '3020']);
  assert.equal(entries.every((e) => e.partColor === undefined && !e.unavailable), true);
  assert.deepEqual(Object.keys(initialSelection(entries)).sort(), ['3001', '3020']);
});

test('color mode auto-selects only single-color parts with a palette match', () => {
  const entries = colorEntries([single, multi, unknown, noColorId], palette, isAll);
  const sel = initialSelection(entries);

  const singleEntry = entries.find((e) => e.partId === '3001');
  assert.ok(singleEntry);
  assert.equal(singleEntry.autoSelect, true);
  assert.deepEqual(singleEntry.partColor, { colorId: 4, name: 'Red', hex: '#c91a09' });
  assert.deepEqual(sel[singleEntry.key], { checked: true, qty: '1' });

  const multiEntries = entries.filter((e) => e.partId === '3020');
  assert.equal(multiEntries.length, 3);
  assert.equal(multiEntries.every((e) => !e.autoSelect), true);
  assert.equal(multiEntries.some((e) => sel[e.key]), false);
  assert.deepEqual(multiEntries[1].partColor, { colorId: 86, name: 'Light Bluish Gray', hex: '#a0a5a9' });
});

test('unresolved imported colours are marked, never selected, and never carry a partColor', () => {
  const entries = colorEntries([unknown, noColorId], palette, isAll);
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal(entry.partColor, undefined);
    assert.equal(entry.autoSelect, false);
    assert.ok(entry.unavailable);
  }
  assert.equal(entries[0].unavailable, UNRESOLVED_COLOR_REASON);
  assert.equal(entries[0].colorLabel, 'Imported Only');
  assert.deepEqual(initialSelection(entries), {});
});

test('color row keys stay distinct when the same color id repeats within one part', () => {
  const dup = part('3010', [
    { colorId: 4, colorName: 'Red', rgb: 'C91A09', quantity: 1 },
    { colorId: 4, colorName: 'Red', rgb: 'C91A09', quantity: 2 },
  ]);
  const keys = colorEntries([dup], palette, isAll).map((e) => e.key);
  assert.equal(new Set(keys).size, 2);
});

test('part color keys merge imported labels only with the same Part Color', () => {
  const red = toPartColorSpec({ colorId: 4, name: 'Red', hex: '#c91a09' });
  const white = toPartColorSpec({ colorId: 15, name: 'White', hex: '#f4f4f4' });
  const queue: QueueItem[] = [
    { uid: 'a', partId: '3001', qty: 2, partColor: red },
    { uid: 'b', partId: '3001', qty: 1 },
  ];
  const merged = mergeSetItems(queue, [
    { uid: 'n1', partId: '3001', qty: 3, partColor: { ...red } },
    { uid: 'n2', partId: '3001', qty: 5, partColor: white },
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].qty, 5);
  assert.equal(merged[1].qty, 1);
  assert.equal(merged[2].partColor?.color, '#f4f4f4');
  assert.equal(queue[0].qty, 2, 'input queue is not mutated');
});

test('legacy incoming items keep the old partId-only merge', () => {
  const red = toPartColorSpec({ colorId: 4, name: 'Red', hex: '#c91a09' });
  const queue: QueueItem[] = [{ uid: 'a', partId: '3001', qty: 2 }];
  const merged = mergeSetItems(queue, [{ uid: 'n', partId: '3001', qty: 4 }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].qty, 6);
  assert.equal(matchSetItem([{ uid: 'c', partId: '3001', qty: 1, partColor: red }], { partId: '3001' })?.uid, 'c');
});

test('labelled queue items never fold into set-imported color items', () => {
  const red = toPartColorSpec({ colorId: 4, name: 'Red', hex: '#c91a09' });
  const named: QueueItem = { uid: 'x', partId: '3001', qty: 1, name: 'Custom', number: '1' };
  assert.equal(matchSetItem([named], { partId: '3001', partColor: red }), undefined);
});

test('toPartColorSpec yields a palette color with swatch and styling off', () => {
  assert.deepEqual(toPartColorSpec({ colorId: 4, name: 'Red', hex: '#c91a09' }), {
    color: '#c91a09',
    name: 'Red',
    customName: '',
    swatch: false,
    swatchShape: 'square',
    bold: false,
    underline: false,
  });
  assert.equal(partColorKey(undefined), '');
  assert.equal(partColorKey({ color: '#C91A09', name: 'Red' }), '#c91a09|Red');
});
