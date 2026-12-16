import test from 'node:test';
import assert from 'node:assert/strict';
import { PARTS, PART_MAP, catalogCategories, isFullCatalogLoaded, loadFullCatalog, loadStarterCatalog } from '../src/lib/artwork-catalog.ts';

const COLUMNS = ['id', 'name', 'cat', 'drawingId', 'artwork', 'imageHidden', 'adminOverride'];
const CATEGORIES = [{ name: 'Bricks', count: 2 }, { name: 'Tiles', count: 1 }];
const STARTER_ROWS = [
  ['3001', 'Brick 2 x 4', 'Bricks', '3001', undefined, false, false],
  ['3069b', 'Tile 1 x 2', 'Tiles', '3069b', undefined, false, false],
];
const FULL_ROWS = [...STARTER_ROWS, ['3002', 'Brick 2 x 3', 'Bricks', null, undefined, false, false]];

test('members load the starter parts first, then the full catalog on demand', async () => {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url === '/api/catalog?format=rows&scope=starter') {
      return Response.json({ count: 2, source: 'test', columns: COLUMNS, rows: STARTER_ROWS, categories: CATEGORIES });
    }
    if (url === '/api/catalog?format=rows') {
      return Response.json({ count: 3, source: 'test', columns: COLUMNS, rows: FULL_ROWS, categories: CATEGORIES });
    }
    return new Response('missing', { status: 404 });
  }) as typeof fetch;
  try {
    await loadStarterCatalog();
    assert.deepEqual(PARTS.map(p => p.id).sort(), ['3001', '3069b']);
    assert.deepEqual(catalogCategories(), CATEGORIES);
    assert.equal(isFullCatalogLoaded(), false);

    await loadFullCatalog();
    assert.equal(isFullCatalogLoaded(), true);
    assert.ok(PART_MAP.has('3002'));
    assert.equal(PARTS.length, 3);

    // A late starter response must not replace a full catalog that already arrived.
    await loadStarterCatalog();
    assert.equal(PARTS.length, 3);
    assert.ok(PART_MAP.has('3002'));
    assert.deepEqual(urls, ['/api/catalog?format=rows&scope=starter', '/api/catalog?format=rows']);
  } finally {
    globalThis.fetch = original;
  }
});
