import test from 'node:test';
import assert from 'node:assert/strict';
import { PART_MAP, loadFullCatalog, ensureDrawing, getDrawing, hasCuratedArtwork, drawingAvailable } from '../src/lib/artwork-catalog.ts';
import { BLOCK_ARTWORK, buildBlockArtwork } from '../src/lib/curated-artwork.ts';
import { bbox } from '../src/lib/geometry.ts';
import { drawingPrims } from '../src/lib/label.ts';

test('hybrid preserves starter artwork, exact mappings and remote fallback', async () => {
  const starter = getDrawing('3001');
  let requests: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    requests.push(String(url));
    if (String(url) === '/api/catalog?format=rows') return Response.json({ count: 7, source: 'test',
      columns: ['id', 'name', 'cat', 'drawingId', 'artwork', 'imageHidden', 'adminOverride'],
      rows: [
      ['3001', 'Brick 2 x 4', 'Bricks', '3001', undefined, false, false],
      ['3069b', 'Tile 1 x 2 with Groove', 'Tiles', '3069b', undefined, false, false],
      ['3811', 'Baseplate 32 x 32', 'Baseplates', '3811', undefined, false, false],
      ['3001pr0001', 'Printed brick', 'Bricks', '3001pr0001', undefined, false, false],
      ['3062b', 'Open stud', 'Round', '3062b', undefined, false, false],
      ['special', 'Specialty', 'Other', 'special-geometry', undefined, false, false],
      ['no-art', 'Text only', 'Other', null, undefined, false, false],
    ] });
    return Response.json({ shapes: [{ pts: [[0, 0], [1, 0], [1, 1]], closed: true, fill: 0.5, stroke: 0, w: 1 }] });
  };
  try {
    await loadFullCatalog();
    assert.equal(getDrawing('3001'), starter);
    assert.equal(PART_MAP.get('3001')?.name, 'Brick 2 x 4');
    requests = [];
    for (const id of ['3001', '3069b', '3811']) {
      assert.ok(hasCuratedArtwork(id));
      await ensureDrawing(id);
      assert.ok(getDrawing(id).shapes.length);
      for (const style of ['line', 'shaded', 'color'] as const) {
        const prims = drawingPrims(id, { x: 0, y: 0, w: 30, h: 20 }, 0.2, style);
        assert.ok(prims.length);
        assert.ok(!JSON.stringify(prims).includes('null,null'));
      }
    }
    assert.deepEqual(requests, [], 'curated artwork must not request LDraw');
    for (const id of ['3001pr0001', '3062b', 'special']) {
      assert.equal(hasCuratedArtwork(id), false);
      await ensureDrawing(id);
    }
    assert.deepEqual(requests, ['/api/drawings/3001pr0001', '/api/drawings/3062b', '/api/drawings/special']);
    assert.equal(drawingAvailable('no-art'), false);
    assert.equal(drawingAvailable('unknown'), false);
  } finally { globalThis.fetch = originalFetch; }
});

test('all expanded parts have finite complete geometry, including all baseplate studs', () => {
  assert.equal(new Set(BLOCK_ARTWORK.map(s => s.id)).size, BLOCK_ARTWORK.length);
  for (const spec of BLOCK_ARTWORK) {
    const d = buildBlockArtwork(spec);
    assert.ok(d.shapes.length);
    assert.ok(d.shapes.every(s => s.pts.every(p => p.every(Number.isFinite))), spec.id);
    const bounds = bbox(d.shapes);
    assert.ok(bounds.w > 0 && bounds.h > 0);
    if (spec.studded && spec.width * spec.length > 64) {
      assert.ok(d.shapes.length >= 3 * spec.width * spec.length, `missing studs: ${spec.id}`);
      assert.ok(d.shapes.length < 3 * spec.width * spec.length + 30, `too much detail: ${spec.id}`);
    }
  }
});
