import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, type QueueItem, type Settings } from '../src/lib/label.ts';
import type { CustomArt } from '../src/lib/custom-artwork.ts';
import { MAX_BACKUP_BYTES, createBackup, parseBackup, serializeBackup } from '../src/lib/backup.ts';

import { restoreCustomArtwork, getCustomArt, listCustomArt, CUSTOM_ART_KEY } from '../src/lib/custom-artwork.ts';
const JPEG = 'data:image/jpeg;base64,/9j/2Q==';
const art: CustomArt = {
  id: 'custom-logo1', name: 'Logo', fileName: 'logo.png', src: JPEG, print: JPEG, w: 320, h: 160,
};
const fullSettings: Settings = {
  ...DEFAULT_SETTINGS,
  output: 'letter', tape: 18, showBarcode: true, barcodeOnly: true,
  barcodeTextScale: 1.4, numberUnderline: true,
  elementSizes: { name: 'large', size: 'small', number: 'medium', drawing: 'large' },
};

test('serializes and restores settings, catalog snapshots, queue, and referenced custom artwork', () => {
  const queue: QueueItem[] = [
    { uid: 'custom-row', partId: art.id, qty: 3, name: 'My Logo', number: '' },
    { uid: 'catalog-row', partId: '3001', qty: 2 },
  ];
  const result = parseBackup(serializeBackup(fullSettings, queue, [art, { ...art, id: 'custom-unused' }]));
  assert.deepEqual(result.settings, fullSettings);
  assert.equal(result.queue.length, 2);
  assert.equal(result.queue[1].name, 'Brick 2×4');
  assert.equal(result.queue[1].number, '3001');
  assert.deepEqual(result.artwork, [art]);
  assert.equal(result.format, 'brick-label-studio');
  assert.equal(result.version, 1);
});

test('uses safe defaults for omitted settings, strips unknown keys, and accepts an empty queue', () => {
  const input = {
    format: 'brick-label-studio', version: 1, createdAt: '2025-01-01T00:00:00.000Z',
    settings: { tape: 24, elementSizes: { name: 'large', ignored: 'bad' }, unknownSetting: true, __proto__: { polluted: true } },
    queue: [], unknownTopLevel: true,
  };
  const result = parseBackup(JSON.stringify(input));
  assert.equal(result.settings.tape, 24);
  assert.equal(result.settings.length, DEFAULT_SETTINGS.length);
  assert.deepEqual(result.settings.elementSizes, { ...DEFAULT_SETTINGS.elementSizes, name: 'large' });
  assert.equal(Object.hasOwn(result.settings, 'unknownSetting'), false);
  assert.equal(Object.hasOwn(result.settings, '__proto__'), false);
  assert.equal(Object.hasOwn(result, 'unknownTopLevel'), false);
  assert.deepEqual(result.queue, []);
});

test('rejects malformed JSON, wrong format/version, missing required data, and oversized files', () => {
  const minimal = { format: 'brick-label-studio', version: 1, createdAt: '2025-01-01T00:00:00.000Z', settings: {}, queue: [] };
  for (const text of ['{', JSON.stringify({ ...minimal, format: 'other' }), JSON.stringify({ ...minimal, version: 2 }),
    JSON.stringify({ ...minimal, queue: undefined }), ' '.repeat(MAX_BACKUP_BYTES + 1)]) {
    assert.throws(() => parseBackup(text));
  }
});

test('rejects invalid provided settings rather than accepting malformed overrides', () => {
  const base = { format: 'brick-label-studio', version: 1, createdAt: '2025-01-01T00:00:00.000Z', settings: {}, queue: [] };
  for (const settings of [
    { tape: 13 }, { output: 'unknown' }, { length: Infinity }, { length: 251 }, { showQr: 'yes' },
    { drawingColor: 'red' }, { borderStyle: 'wavy' }, { elementSizes: { name: 'giant' } },
    { barcodeTextScale: 3 }, { numberPrefix: 'x'.repeat(81) },
  ]) assert.throws(() => parseBackup(JSON.stringify({ ...base, settings })));
});

test('rejects malformed queue entries, quantity, size, or missing custom artwork', () => {
  const base = { format: 'brick-label-studio', version: 1, createdAt: '2025-01-01T00:00:00.000Z', settings: {}, artwork: [art] };
  for (const queue of [
    [{ uid: 'u', partId: '3001', qty: 0 }], [{ uid: 'u', partId: '3001', qty: 1.5 }],
    [{ uid: '', partId: '3001', qty: 1 }], [{ uid: 'u', partId: 'custom-missing', qty: 1 }],
    Array.from({ length: 501 }, (_, i) => ({ uid: `u${i}`, partId: '3001', qty: 1 })),
  ]) assert.throws(() => parseBackup(JSON.stringify({ ...base, queue })));
  const duplicate = parseBackup(JSON.stringify({ ...base, queue: [
    { uid: 'same', partId: '3001', qty: 1 }, { uid: 'same', partId: '3002', qty: 1 },
  ] }));
  assert.deepEqual(duplicate.queue.map((item) => item.uid), ['same', 'same-2']);
});

test('rejects unsafe artwork URLs, duplicate ids, and invalid dimensions', () => {
  const base = { format: 'brick-label-studio', version: 1, createdAt: '2025-01-01T00:00:00.000Z', settings: {}, queue: [] };
  for (const artwork of [
    [{ ...art, src: 'https://example.com/logo.png' }],
    [{ ...art, src: 'data:image/svg+xml,<svg></svg>' }],
    [{ ...art, print: 'data:image/png;base64,AAAA' }],
    [{ ...art, w: 0 }], [{ ...art, h: 10001 }], [{ ...art }, { ...art }],
  ]) assert.throws(() => parseBackup(JSON.stringify({ ...base, artwork })));
});

test('creates backups with only referenced art and protects against malformed direct input', () => {
  assert.throws(() => createBackup(DEFAULT_SETTINGS, [{ uid: 'x', partId: 'custom-nope', qty: 1 }], []));
  assert.throws(() => createBackup(DEFAULT_SETTINGS, [null as unknown as QueueItem], []));
  const backup = createBackup(DEFAULT_SETTINGS, [], [art]);
  assert.deepEqual(backup.artwork, []);
});

test('unknown catalog entries do not bake a placeholder name into backups', () => {
  const backup = createBackup(DEFAULT_SETTINGS, [{ uid: 'u', partId: 'unknown-future-part', qty: 1 }], []);
  assert.equal(backup.queue[0].name, undefined);
});

test('artwork restore remaps conflicts, reuses identical imports and rolls back storage failures', () => {
  const before = listCustomArt().length;
  const writes = new Map<string, string>();
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let full = false;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem(key: string, value: string) { if (full) throw new Error('QuotaExceededError'); writes.set(key, value); },
  } });
  try {
    const first = restoreCustomArtwork([art]);
    const id = first.get(art.id)!;
    assert.notEqual(id, art.id);
    assert.equal(getCustomArt(id)?.print, JPEG);
    assert.equal(listCustomArt().length, before + 1);
    assert.equal(restoreCustomArtwork([art]).get(art.id), id);
    assert.equal(listCustomArt().length, before + 1);
    const stored = writes.get(CUSTOM_ART_KEY);
    full = true;
    assert.throws(() => restoreCustomArtwork([{ ...art, name: 'Different Image' }]), /storage is full/);
    assert.equal(listCustomArt().length, before + 1);
    assert.equal(writes.get(CUSTOM_ART_KEY), stored);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

