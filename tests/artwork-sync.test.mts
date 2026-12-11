import test from 'node:test';
import assert from 'node:assert/strict';

// Node has no localStorage: install a small one before the modules read it.
const store = new Map<string, string>();
let quotaAfter = Infinity;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (k.includes('custom-artwork') && v.length > quotaAfter) throw new Error('QuotaExceededError');
    store.set(k, v);
  },
  removeItem: (k: string) => store.delete(k),
};

const sync = await import('../src/lib/artwork-sync.ts');
const lib = await import('../src/lib/custom-artwork.ts');
type CustomArt = import('../src/lib/custom-artwork.ts').CustomArt;
type ArtworkApi = import('../src/lib/artwork-sync.ts').ArtworkApi;
type RemoteArt = import('../src/lib/artwork-sync.ts').RemoteArt;
const { planSync, runArtworkSync, queueArtworkSync, uploadBody, svgFor, artworkSyncText, SyncHttpError, ARTWORK_SYNC_KEY } = sync;

const JPEG = 'data:image/jpeg;base64,' + 'A'.repeat(400); // 300 bytes decoded
const SVG_OK = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
const SVG_BAD = 'data:image/svg+xml;base64,' + btoa('<svg onload="x()"></svg>');

const art = (id: string, extra: Partial<CustomArt> = {}): CustomArt =>
  ({ id, name: `Art ${id}`, fileName: `${id}.png`, src: JPEG, print: JPEG, w: 10, h: 5, ...extra });

function reset(local: CustomArt[] = [], marker: Record<string, string[]> = {}) {
  quotaAfter = Infinity;
  for (const a of lib.listCustomArt()) lib.removeCustomArt(a.id);
  for (const a of local) lib.addCustomArt(a);
  // A real device that ever held art keeps the key (`[]` once emptied); only clearing storage removes it.
  store.set(lib.CUSTOM_ART_KEY, JSON.stringify(lib.listCustomArt()));
  store.set(ARTWORK_SYNC_KEY, JSON.stringify(marker));
}

const marker = () => JSON.parse(store.get(ARTWORK_SYNC_KEY) ?? '{}') as Record<string, string[]>;
const ids = () => lib.listCustomArt().map((a) => a.id).sort();

class FakeApi implements ArtworkApi {
  items: RemoteArt[] = [];
  files = new Map<string, string>();
  enabled = true;
  maxPieces = 30;
  maxBytes = 5_000_000;
  calls: string[] = [];
  failUpload: number | null = null;
  failRemove = false;
  onList: (() => void) | null = null;
  onFile: (() => void) | null = null;
  seed(id: string, svg = false) {
    this.items.push({ id, name: `Remote ${id}`, fileName: `${id}.svg`, w: 4, h: 3, svg, bytes: 300 });
    this.files.set(`${id}/print`, JPEG);
    if (svg) this.files.set(`${id}/svg`, SVG_OK);
  }
  used() { return this.items.reduce((n, i) => n + i.bytes, 0); }
  async list() {
    this.calls.push('list');
    this.onList?.();
    return { enabled: this.enabled, maxPieces: this.maxPieces, maxBytes: this.maxBytes, usedBytes: this.used(), items: [...this.items] };
  }
  async upload(body: import('../src/lib/artwork-sync.ts').UploadBody) {
    this.calls.push(`upload ${body.id}`);
    if (this.failUpload) throw new SyncHttpError('nope', this.failUpload);
    this.items.push({ id: body.id, name: body.name, fileName: body.fileName, w: 1, h: 1, svg: !!body.svgData, bytes: 300 });
    return { created: true, pieces: this.items.length, usedBytes: this.used() };
  }
  async remove(id: string) {
    this.calls.push(`remove ${id}`);
    if (this.failRemove) throw new SyncHttpError('down', 502);
    this.items = this.items.filter((i) => i.id !== id);
  }
  async file(id: string, kind: 'print' | 'svg') {
    this.calls.push(`file ${id} ${kind}`);
    this.onFile?.();
    const f = this.files.get(`${id}/${kind}`);
    if (!f) throw new SyncHttpError('missing', 404);
    return f;
  }
}

test('planSync: three-way merge covers every case', () => {
  const plan = planSync(
    ['custom-keep1', 'custom-new01', 'custom-gone1', 'custom-other', 'legacy_id'],
    ['custom-keep1', 'custom-down1', 'custom-dele1'],
    ['custom-keep1', 'custom-gone1', 'custom-dele1'],
    ['custom-other'],
  );
  assert.deepEqual(plan, {
    keep: ['custom-keep1'],
    upload: ['custom-new01'],
    removeLocal: ['custom-gone1'],
    skip: ['custom-other', 'legacy_id'],
    download: ['custom-down1'],
    deleteRemote: ['custom-dele1'],
  });
});

test('first sync uploads device art, downloads account art and records the base', async () => {
  reset([art('custom-aaaa1')]);
  const api = new FakeApi();
  api.seed('custom-bbbb1', true);
  const result = await runArtworkSync('u1', api);
  assert.deepEqual(ids(), ['custom-aaaa1', 'custom-bbbb1']);
  assert.equal(lib.getCustomArt('custom-bbbb1')?.src, SVG_OK, 'vector artwork comes back as SVG');
  assert.equal(lib.getCustomArt('custom-bbbb1')?.print, JPEG);
  assert.deepEqual(api.items.map((i) => i.id).sort(), ['custom-aaaa1', 'custom-bbbb1']);
  assert.deepEqual(marker().u1.sort(), ['custom-aaaa1', 'custom-bbbb1']);
  assert.equal(result.pieces, 2);
  assert.equal(result.notSynced, 0);
  assert.equal(result.changed, true);
});

test('removal on this device removes it from the account; removal elsewhere removes it here', async () => {
  reset([art('custom-here1')], { u1: ['custom-here1', 'custom-away1'] });
  const api = new FakeApi();
  api.seed('custom-away1'); // removed here since the last sync
  const first = await runArtworkSync('u1', api);
  assert.deepEqual(api.items, []);
  // custom-here1 was in the base but not in the account: another device removed it.
  assert.deepEqual(first.removed, ['custom-here1']);
  assert.deepEqual(ids(), []);
  assert.deepEqual(marker().u1, []);
});

test('cleared storage with a leftover marker downloads instead of deleting the account art', async () => {
  reset([], { u1: ['custom-cl001', 'custom-cl002'] });
  store.delete(lib.CUSTOM_ART_KEY); // Reset to Default / "clear site data" removes the key entirely
  const api = new FakeApi();
  api.seed('custom-cl001');
  api.seed('custom-cl002', true);
  const result = await runArtworkSync('u1', api);
  assert.equal(api.calls.filter((c) => c.startsWith('remove')).length, 0, 'nothing deleted from the account');
  assert.deepEqual(api.items.map((i) => i.id).sort(), ['custom-cl001', 'custom-cl002']);
  assert.deepEqual(ids(), ['custom-cl001', 'custom-cl002'], 'account art comes back to the device');
  assert.deepEqual(marker().u1.sort(), ['custom-cl001', 'custom-cl002']);
  assert.equal(result.reason, undefined);
});

test('deleting every piece on purpose still removes them from the account', async () => {
  reset([art('custom-dl001'), art('custom-dl002')], { u1: ['custom-dl001', 'custom-dl002'] });
  const api = new FakeApi();
  api.seed('custom-dl001');
  api.seed('custom-dl002');
  lib.removeCustomArt('custom-dl001');
  lib.removeCustomArt('custom-dl002');
  assert.equal(store.get(lib.CUSTOM_ART_KEY), '[]', 'an emptied library keeps its key');
  await runArtworkSync('u1', api);
  assert.deepEqual(api.calls.filter((c) => c.startsWith('remove')).sort(), ['remove custom-dl001', 'remove custom-dl002']);
  assert.deepEqual(api.items, []);
  assert.deepEqual(marker().u1, []);
});

test('a halt during the account list stops the sync before it touches anything', async () => {
  reset([art('custom-ht001')], { u1: ['custom-ht002'] });
  const before = store.get(ARTWORK_SYNC_KEY);
  const api = new FakeApi();
  api.seed('custom-ht003');
  api.onList = () => sync.haltArtworkSync();
  try {
    await assert.rejects(runArtworkSync('u1', api), sync.SyncHalted);
    assert.deepEqual(api.calls, ['list'], 'no uploads, removals or file fetches');
    assert.equal(store.get(ARTWORK_SYNC_KEY), before, 'marker untouched');
    assert.deepEqual(ids(), ['custom-ht001'], 'library untouched');
    api.onList = null;
    await assert.rejects(queueArtworkSync('u1', api), sync.SyncHalted, 'no new runs after a halt');
    assert.deepEqual(api.calls, ['list']);
  } finally {
    sync.resumeArtworkSync();
  }
});

test('a halt while downloading saves no artwork and keeps the marker', async () => {
  reset([], { u1: [] });
  const before = store.get(ARTWORK_SYNC_KEY);
  const api = new FakeApi();
  api.seed('custom-hd001');
  api.seed('custom-hd002');
  api.onFile = () => sync.haltArtworkSync();
  try {
    await assert.rejects(runArtworkSync('u1', api), sync.SyncHalted);
    assert.deepEqual(ids(), []);
    assert.equal(store.get(ARTWORK_SYNC_KEY), before);
    assert.equal(api.calls.filter((c) => c.startsWith('file')).length, 1, 'stops at the first fetch');
  } finally {
    sync.resumeArtworkSync();
  }
});

test('a failed account removal stays in the base and is retried', async () => {
  reset([], { u1: ['custom-away1'] });
  const api = new FakeApi();
  api.seed('custom-away1');
  api.failRemove = true;
  const result = await runArtworkSync('u1', api);
  assert.equal(result.reason, 'error');
  assert.deepEqual(marker().u1, ['custom-away1']);
  assert.deepEqual(ids(), [], 'not downloaded back');
  api.failRemove = false;
  await runArtworkSync('u1', api);
  assert.deepEqual(api.items, []);
});

test('caps: pieces past the account limit stay on the device and are reported', async () => {
  reset([art('custom-cap01'), art('custom-cap02'), art('custom-cap03')]);
  const api = new FakeApi();
  api.maxPieces = 2;
  const result = await runArtworkSync('u1', api);
  assert.equal(api.items.length, 2);
  assert.equal(result.notSynced, 1);
  assert.equal(result.reason, 'limit');
  assert.equal(ids().length, 3, 'nothing removed from the device');
  assert.equal(api.calls.filter((c) => c.startsWith('upload')).length, 2, 'no request past the cap');
});

test('byte cap and server 413 are both reported as limit', async () => {
  reset([art('custom-big01')]);
  const api = new FakeApi();
  api.maxBytes = 100;
  assert.equal((await runArtworkSync('u1', api)).reason, 'limit');
  reset([art('custom-big02')]);
  const api2 = new FakeApi();
  api2.failUpload = 413;
  const r2 = await runArtworkSync('u1', api2);
  assert.equal(r2.reason, 'limit');
  assert.deepEqual(marker().u1, [], 'not recorded as synced');
});

test('switched off: nothing moves and the marker is untouched', async () => {
  reset([art('custom-off01')], { u1: ['custom-old01'] });
  const api = new FakeApi();
  api.enabled = false;
  const result = await runArtworkSync('u1', api);
  assert.equal(result.enabled, false);
  assert.deepEqual(api.calls, ['list']);
  assert.deepEqual(ids(), ['custom-off01']);
  assert.deepEqual(marker().u1, ['custom-old01']);
});

test('switched off mid-sync stops uploading', async () => {
  reset([art('custom-mid01'), art('custom-mid02')]);
  const api = new FakeApi();
  api.failUpload = 403;
  const result = await runArtworkSync('u1', api);
  assert.equal(result.enabled, false);
  assert.equal(api.calls.filter((c) => c.startsWith('upload')).length, 1);
  assert.equal(result.notSynced, 0);
});

test("another account's synced art on a shared device is not uploaded", async () => {
  reset([art('custom-theirs'), art('custom-mine1')], { other: ['custom-theirs'] });
  const api = new FakeApi();
  await runArtworkSync('u1', api);
  assert.deepEqual(api.items.map((i) => i.id), ['custom-mine1']);
  assert.deepEqual(marker().other, ['custom-theirs'], "other account's marker kept");
});

test('a full device stops downloading and reports space', async () => {
  reset([]);
  const api = new FakeApi();
  api.seed('custom-dl001');
  api.seed('custom-dl002');
  quotaAfter = 10;
  const result = await runArtworkSync('u1', api);
  assert.equal(result.reason, 'space');
  assert.equal(result.notDownloaded, 2);
  assert.deepEqual(ids(), []);
  assert.deepEqual(marker().u1, []);
  assert.equal(api.calls.filter((c) => c.includes('print')).length, 1, 'stops after the first failure');
});

test('uploadBody sends the SVG only when it is safe and keeps ids strict', () => {
  assert.equal(uploadBody(art('custom-svg01', { src: SVG_OK }))?.svgData, SVG_OK);
  assert.equal(uploadBody(art('custom-svg02', { src: SVG_BAD }))?.svgData, undefined);
  assert.equal(svgFor(art('custom-svg03')), undefined, 'raster art has no SVG');
  assert.equal(uploadBody(art('custom-UPPER')), null);
  assert.equal(uploadBody(art('custom-x', {})), null, 'too short');
});

test('uploadBody carries the catalog part an upload replaces, and only when set', () => {
  assert.equal(uploadBody(art('custom-tgt01', { targetPartId: '3001' }))?.targetPartId, '3001');
  assert.equal(uploadBody(art('custom-tgt02'))?.targetPartId, undefined);
});

test('artworkSyncText describes every state', () => {
  const base = { enabled: true, pieces: 3, maxPieces: 30, usedBytes: 1_250_000, maxBytes: 5_000_000, notSynced: 0, notDownloaded: 0, removed: [], changed: false };
  assert.equal(artworkSyncText(null), 'Syncing with your account…');
  assert.match(artworkSyncText('error'), /unavailable/);
  assert.equal(artworkSyncText({ ...base, enabled: false }), 'Saved on this device only.');
  assert.equal(artworkSyncText(base), 'Synced to your account: 3 of 30 pieces, 1.3 of 5 MB.');
  assert.equal(artworkSyncText({ ...base, usedBytes: 2_000 }), 'Synced to your account: 3 of 30 pieces, <0.1 of 5 MB.');
  assert.match(artworkSyncText({ ...base, notSynced: 2, reason: 'limit' }), /2 pieces are only on this device: your account limit is reached\.$/);
  assert.match(artworkSyncText({ ...base, notDownloaded: 1, reason: 'space' }), /1 piece from your account couldn't be saved here: this device's storage is full\.$/);
});

test('queueArtworkSync runs one sync at a time and coalesces repeats', async () => {
  reset([art('custom-q0001')]);
  const api = new FakeApi();
  const a = queueArtworkSync('u1', api);
  const b = queueArtworkSync('u1', api);
  const c = queueArtworkSync('u1', api);
  const [ra, rb, rc] = await Promise.all([a, b, c]);
  assert.equal(api.calls.filter((x) => x === 'list').length, 2, 'first run plus one coalesced rerun');
  assert.equal(ra.pieces, 1);
  assert.equal(rb, ra);
  assert.equal(rc, ra);
});
