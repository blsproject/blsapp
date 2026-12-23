import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCustomArt, isCustomId, type CustomArt } from '../src/lib/custom-artwork.ts';
import { drawingAvailable, hasDrawing } from '../src/lib/artwork-catalog.ts';
import { DEFAULT_SETTINGS, buildPages, labelLength, labelPrims, resolve, type Settings } from '../src/lib/label.ts';
import { pagesToPdf } from '../src/lib/pdf.ts';

// Smallest valid baseline JPEG (1×1 white), enough to exercise the PDF image path.
const JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP////////////////////////////////////////////////////////////////////////////////////' +
  '//////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////' +
  '////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAA' +
  'AAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKAP/9k=';

const art: CustomArt = { id: 'custom-test1', name: 'My Logo', fileName: 'my-logo.png', src: JPEG, print: JPEG, w: 200, h: 100 };
registerCustomArt(art);

const settings: Settings = { ...DEFAULT_SETTINGS, output: 'a4', showQr: true, brandLabel: false } as Settings;

test('custom artwork resolves, renders as an aspect-fitted image and skips the BrickLink QR', () => {
  assert.ok(isCustomId(art.id));
  assert.ok(drawingAvailable(art.id) && hasDrawing(art.id));
  assert.equal(drawingAvailable('custom-missing'), false);

  const r = resolve({ uid: 'u', partId: art.id, qty: 1 });
  assert.deepEqual(r, { partId: art.id, name: 'My Logo', number: '', partColor: undefined });

  const prims = labelPrims(r, settings, labelLength(r, settings));
  const images = prims.filter((p) => p.t === 'image');
  assert.equal(images.length, 1);
  const img = images[0];
  assert.ok(img.t === 'image');
  assert.ok(Math.abs(img.w / img.h - 2) < 1e-9, 'keeps the 2:1 aspect ratio');
  // A QR would add many crisp module paths; custom labels must have none.
  assert.equal(prims.filter((p) => p.t === 'path' && p.crisp).length, 0);
  assert.ok(prims.some((p) => p.t === 'text' && p.text.includes('Logo')));
});

test('a member override on a catalog part shows the uploaded image on that part and keeps its name', () => {
  const override: CustomArt = { id: 'custom-override1', name: 'My Photo', fileName: 'photo.png', src: JPEG, print: JPEG, w: 300, h: 100, targetPartId: '3001' };
  registerCustomArt(override);
  assert.ok(drawingAvailable('3001') && hasDrawing('3001'));

  const r = resolve({ uid: 'u', partId: '3001', qty: 1 });
  assert.equal(r.partId, '3001');
  const images = labelPrims(r, settings, labelLength(r, settings)).filter((p) => p.t === 'image');
  assert.equal(images.length, 1);
  assert.equal(images[0].t === 'image' && images[0].pw, 300);
});

test('PDF export embeds each uploaded image once as a JPEG XObject', async () => {
  const pages = buildPages([{ uid: 'a', partId: art.id, qty: 3 }], settings);
  const pdf = await pagesToPdf(pages).text();
  assert.equal((pdf.match(/\/Subtype \/Image/g) ?? []).length, 1, 'shared XObject');
  assert.match(pdf, /\/Filter \[\/ASCIIHexDecode \/DCTDecode\]/);
  assert.equal((pdf.match(/\/Im1 Do/g) ?? []).length, 3, 'drawn once per label copy');
  assert.match(pdf, /\/XObject << \/Im1 \d+ 0 R >>/);
  assert.ok(/^[\x00-\x7f]*$/.test(pdf), 'PDF stays ASCII so xref offsets are byte-exact');
  // xref offsets must point at "N 0 obj".
  const xref = Number(pdf.match(/startxref\n(\d+)/)![1]);
  const table = pdf.slice(xref).split('\n').slice(3).filter((l) => / n $/.test(l));
  table.forEach((line, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, Number(line.slice(0, 10)))));
});
