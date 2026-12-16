import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PARTS, PART_MAP, catalogLoaded, drawingAvailable, ensureDrawing, getCatalogArtwork, getDrawing,
  hasCuratedArtwork, hasDrawing, loadFullCatalog,
} from '../src/lib/artwork-catalog.ts';

const shapes = [{ pts: [[0, 0], [1, 0], [1, 1]], closed: true, fill: 0.5, stroke: 0, w: 1 }];
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

// The rows form the server sends for ?format=rows: hidden and deleted parts are dropped server-side.
const ROW_COLUMNS = ['id', 'name', 'cat', 'drawingId', 'artwork', 'imageHidden', 'adminOverride'];
function rowsPayload(parts: any[]) {
  const visible = parts.filter(p => !p.hidden && !p.deleted);
  return {
    count: visible.length, source: 'test', columns: ROW_COLUMNS,
    rows: visible.map(p => [p.id, p.name, p.cat, p.drawingId, p.artwork, !!p.imageHidden, !!p.adminOverride]),
  };
}

// Routes the catalog endpoints through a mock; every requested URL is recorded.
function mockFetch(parts: unknown[] | (() => Response), calls: string[]) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url === '/api/catalog?format=rows') {
      if (typeof parts === 'function') return parts();
      return Response.json(rowsPayload(parts as any[]));
    }
    if (url.startsWith('/api/drawings/')) return Response.json({ shapes });
    if (url.startsWith('/api/catalog-artwork/')) return new Response(png, { headers: { 'content-type': 'image/png' } });
    return new Response('missing', { status: 404 });
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test('standalone: curated builders serve before any catalog is loaded', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => { throw new Error(`unexpected fetch ${String(input)}`); }) as typeof fetch;
  try {
    assert.equal(catalogLoaded(), false);
    assert.equal(hasCuratedArtwork('3001'), true);
    assert.equal(drawingAvailable('3001'), true);
    assert.ok(getDrawing('3001').shapes.length > 0);
    await ensureDrawing('3001');
  } finally { globalThis.fetch = original; }
});

test('authoritative: legacy ids are excluded once the server catalog loads', async () => {
  const calls: string[] = [];
  const restore = mockFetch([
    { id: '3811', name: 'Baseplate', cat: 'Baseplates', drawingId: '3811' },
    { id: 'remote-x', name: 'Remote', cat: 'Other', drawingId: 'remote-x' },
    { id: 'no-art', name: 'Text only', cat: 'Other', drawingId: null },
  ], calls);
  try {
    const result = await loadFullCatalog();
    assert.equal(catalogLoaded(), true);
    assert.equal(result.count, 3);
    assert.deepEqual(PARTS.map(p => p.id), ['3811', 'remote-x', 'no-art']);
    assert.equal(PART_MAP.size, 3);
    assert.equal(PART_MAP.has('3001'), false);
    assert.equal(hasCuratedArtwork('3001'), false);
    assert.equal(drawingAvailable('3001'), false);
    assert.equal(hasDrawing('3001'), false);
    assert.equal(getDrawing('3001').shapes.length, 0);
    await assert.rejects(ensureDrawing('3001'));
    assert.deepEqual(calls.filter(u => u.includes('3001')), []);
    assert.equal(drawingAvailable('no-art'), false);
    assert.equal(drawingAvailable('unknown'), false);
  } finally { restore(); }
});

test('replacement and hidden artwork bypass curated builders; admin override fetches LDraw geometry', async () => {
  const calls: string[] = [];
  const restore = mockFetch([
    { id: '3001', name: 'Replaced', cat: 'Bricks', drawingId: null,
      artwork: { url: '/api/catalog-artwork/3001', printUrl: '/api/catalog-artwork/3001?print=true', width: 10, height: 20 } },
    { id: '3069b', name: 'Hidden image', cat: 'Tiles', drawingId: null, imageHidden: true },
    { id: '3811', name: 'Overridden', cat: 'Baseplates', drawingId: '3811', adminOverride: true },
  ], calls);
  try {
    await loadFullCatalog();
    assert.equal(hasCuratedArtwork('3001'), false);
    assert.equal(hasCuratedArtwork('3069b'), false);
    assert.equal(hasCuratedArtwork('3811'), false);
    assert.equal(drawingAvailable('3001'), true);
    assert.equal(hasDrawing('3001'), false);
    assert.equal(drawingAvailable('3069b'), false);
    assert.equal(hasDrawing('3069b'), true);
    assert.equal(getDrawing('3069b').shapes.length, 0);

    await ensureDrawing('3001');
    assert.deepEqual(calls.filter(u => u.startsWith('/api/catalog-artwork/')).sort(), [
      '/api/catalog-artwork/3001?inline=true',
      '/api/catalog-artwork/3001?print=true&inline=true',
    ]);
    assert.ok(!calls.some(u => u.startsWith('/api/drawings/')));
    const art = getCatalogArtwork('3001');
    assert.ok(art?.src.startsWith('data:image/png;base64,'));
    assert.ok(art?.print.startsWith('data:image/png;base64,'));
    assert.equal(art?.w, 10);
    assert.equal(art?.h, 20);
    assert.equal(hasDrawing('3001'), true);
    assert.equal(getDrawing('3001').shapes.length, 0);

    calls.length = 0;
    await ensureDrawing('3069b');
    assert.deepEqual(calls, []);

    await ensureDrawing('3811');
    assert.deepEqual(calls, ['/api/drawings/3811']);
    assert.equal(getDrawing('3811').shapes.length, shapes.length);
  } finally { restore(); }
});

test('in-flight requests are deduplicated for geometry and artwork', async () => {
  const calls: string[] = [];
  const restore = mockFetch([
    { id: 'geo-a', name: 'Geometry', cat: 'Other', drawingId: 'geo-src' },
    { id: 'art-b', name: 'Art', cat: 'Other', drawingId: null,
      artwork: { url: '/api/catalog-artwork/art-b', printUrl: '/api/catalog-artwork/art-b?print=true', width: 4, height: 4 } },
  ], calls);
  try {
    await loadFullCatalog();
    await Promise.all([ensureDrawing('geo-a'), ensureDrawing('geo-a'), ensureDrawing('geo-a')]);
    assert.deepEqual(calls.filter(u => u.startsWith('/api/drawings/')), ['/api/drawings/geo-a']);
    assert.equal(getDrawing('geo-a').shapes.length, shapes.length);

    await Promise.all([ensureDrawing('art-b'), ensureDrawing('art-b')]);
    assert.equal(calls.filter(u => u.startsWith('/api/catalog-artwork/')).length, 2);
  } finally { restore(); }
});

test('reload fully replaces state: stale artwork, geometry and legacy entries are dropped', async () => {
  const calls: string[] = [];
  let restore = mockFetch([
    { id: 'remote-a', name: 'A', cat: 'Other', drawingId: null,
      artwork: { url: '/api/catalog-artwork/remote-a', printUrl: '/api/catalog-artwork/remote-a?print=true', width: 2, height: 2 } },
    { id: 'remote-c', name: 'C', cat: 'Other', drawingId: 'geo-old' },
  ], calls);
  try {
    await loadFullCatalog();
    await ensureDrawing('remote-a');
    await ensureDrawing('remote-c');
    assert.ok(getCatalogArtwork('remote-a'));
  } finally { restore(); }

  calls.length = 0;
  restore = mockFetch([
    { id: 'remote-c', name: 'C2', cat: 'Other', drawingId: 'geo-new' },
  ], calls);
  try {
    await loadFullCatalog();
    assert.deepEqual(PARTS.map(p => p.id), ['remote-c']);
    assert.equal(PART_MAP.has('remote-a'), false);
    assert.equal(getCatalogArtwork('remote-a'), undefined);
    assert.equal(drawingAvailable('remote-a'), false);
    assert.equal(hasDrawing('remote-c'), false);
    await ensureDrawing('remote-c');
    assert.deepEqual(calls.filter(u => u.startsWith('/api/drawings/')), ['/api/drawings/remote-c']);
  } finally { restore(); }
});

test('empty and fully hidden catalogs are accepted', async () => {
  const calls: string[] = [];
  let restore = mockFetch([
    { id: '3811', name: 'Hidden', cat: 'Baseplates', drawingId: '3811', hidden: true },
    { id: '3001', name: 'Deleted', cat: 'Bricks', drawingId: '3001', deleted: true },
  ], calls);
  try {
    const result = await loadFullCatalog();
    assert.equal(result.count, 0);
    assert.equal(catalogLoaded(), true);
    assert.equal(PARTS.length, 0);
    assert.equal(PART_MAP.size, 0);
    assert.equal(drawingAvailable('3811'), false);
    assert.equal(hasCuratedArtwork('3001'), false);
  } finally { restore(); }

  restore = mockFetch([], calls);
  try {
    await loadFullCatalog();
    assert.equal(catalogLoaded(), true);
    assert.equal(PARTS.length, 0);
  } finally { restore(); }
});

test('transient catalog failures are retried before succeeding', async () => {
  const calls: string[] = [];
  let attempts = 0;
  const restore = mockFetch(() => {
    attempts++;
    return attempts === 1
      ? new Response('busy', { status: 503 })
      : Response.json(rowsPayload([{ id: 'retry-a', name: 'Retry', cat: 'Other', drawingId: null }]));
  }, calls);
  try {
    await loadFullCatalog();
    assert.equal(attempts, 2);
    assert.deepEqual(PARTS.map(p => p.id), ['retry-a']);
  } finally { restore(); }
});
