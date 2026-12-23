// One artwork selection path for thumbnails, label previews and all exports.
import * as catalog from './parts';
import { ARTWORK_ALIASES, BLOCK_ARTWORK, buildBlockArtwork } from './curated-artwork';
import type { Drawing } from './geometry';
import { Drawing as DrawingModel } from './geometry';
import { getCustomArt, getCustomArtForPart, isCustomId } from './custom-artwork';

export { PARTS, PART_MAP, STARTER_SET } from './parts';
export type { Part, Category, CatalogResult } from './parts';

// Capture builders before loadFullCatalog replaces entries with remote metadata.
const builders = new Map(catalog.PARTS.map(part => [part.id, part.build]));
for (const spec of BLOCK_ARTWORK) builders.set(spec.id, () => buildBlockArtwork(spec));
for (const [id, target] of Object.entries(ARTWORK_ALIASES)) {
  const build = builders.get(target);
  if (build) builders.set(id, build);
}
const drawings = new Map<string, Drawing>();
export interface CatalogArtwork { url: string; printUrl: string; width: number; height: number }

// Authoritative state after loadFullCatalog. Legacy PARTS/PART_MAP entries are never consulted once loaded.
interface RemotePart {
  part: catalog.Part;
  drawingId: string | null | undefined;
  artwork?: CatalogArtwork;
  imageHidden: boolean;
  adminOverride: boolean;
}
interface RawCatalogEntry extends Omit<catalog.Part, 'build'> {
  artwork?: CatalogArtwork;
  imageHidden?: boolean;
  adminOverride?: boolean;
  hidden?: boolean;
  deleted?: boolean;
}
// Wire form of /api/catalog?format=rows: one array per part, in the payload's own column order.
type CatalogRow = [string, string, string, string | null | undefined, CatalogArtwork | undefined, boolean, boolean];
interface RawCatalogPayload extends catalog.CatalogResult { columns: string[]; rows: CatalogRow[]; tier?: string; categories?: { name: string; count: number }[] }
type CatalogScope = 'full' | 'starter';

let loaded = false;
let fullLoaded = false;
let epoch = 0;
let loading: Promise<catalog.CatalogResult> | undefined;
let loadingStarter: Promise<catalog.CatalogResult> | undefined;
let lastResult: catalog.CatalogResult = { count: 0, source: '', drawingCount: 0, catalogCount: 0 };
let catalogCategoryList: { name: string; count: number }[] | null = null;
let remote = new Map<string, RemotePart>();
const remoteGeometry = new Map<string, Drawing>();
const imageCache = new Map<string, { src: string; print: string; w: number; h: number }>();
const pending = new Map<string, Promise<void>>();
let activeRequests = 0;
const waiting: (() => void)[] = [];

export function getCatalogArtwork(id: string) { return imageCache.get(id); }
export function catalogLoaded(): boolean { return loaded; }

function unavailable(id: string): Error {
  return new Error(`No vector drawing available for ${id}. Turn off drawings to print text-only labels.`);
}

// Shares one in-flight promise per key so concurrent callers never issue duplicate requests.
function dedupe(key: string, task: () => Promise<void>): Promise<void> {
  const existing = pending.get(key);
  if (existing) return existing;
  const request: Promise<void> = task().finally(() => { if (pending.get(key) === request) pending.delete(key); });
  pending.set(key, request);
  return request;
}

// Caps concurrent network reads at four; a freed slot passes directly to the next waiter.
async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (activeRequests >= 4) await new Promise<void>(resolve => waiting.push(resolve));
  else activeRequests++;
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeRequests--;
  }
}

// Same-origin binary read; inline=true makes the server serve image bytes rather than redirecting.
const withInline = (url: string) => `${url}${url.includes('?') ? '&' : '?'}inline=true`;
async function readImage(url: string): Promise<string> {
  const response = await fetch(withInline(url), { credentials: 'same-origin' });
  if (!response.ok) throw new Error('Could not load catalog artwork');
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) throw new Error('Catalog artwork is not an image');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type};base64,${btoa(binary)}`;
}

function loadArtwork(id: string, art: CatalogArtwork): Promise<void> {
  if (imageCache.has(id)) return Promise.resolve();
  const gen = epoch;
  return dedupe(`art:${id}`, async () => {
    const [src, print] = await Promise.all([
      limited(() => readImage(art.url)),
      limited(() => readImage(art.printUrl)),
    ]);
    if (gen === epoch) imageCache.set(id, { src, print, w: art.width, h: art.height });
  });
}

async function fetchRemoteGeometry(id: string, drawingId: string): Promise<Drawing> {
  const response = await fetch(`/api/drawings/${encodeURIComponent(drawingId)}`);
  if (!response.ok) throw new Error(`Could not load drawing for ${id}`);
  const data = await response.json() as Drawing;
  if (!Array.isArray(data.shapes) || !data.shapes.length) throw new Error(`No geometry for ${id}`);
  const drawing = new DrawingModel();
  drawing.shapes = data.shapes;
  return drawing;
}

function curatedDrawing(id: string): Drawing {
  let drawing = drawings.get(id);
  if (!drawing) {
    drawing = builders.get(id)!();
    drawings.set(id, drawing);
  }
  return drawing;
}

/**
 * Built-in drawing for admin previews, independent of catalog visibility, so
 * hidden or deleted parts still preview as users would see them.
 */
export function curatedPreview(id: string): Drawing | null {
  return builders.has(id) ? curatedDrawing(id) : null;
}

export function hasCuratedArtwork(id: string): boolean {
  if (!loaded) return catalog.PART_MAP.has(id) && builders.has(id);
  const entry = remote.get(id);
  return !!entry && builders.has(id) && !entry.adminOverride && !entry.artwork && !entry.imageHidden;
}

// Rebuilds catalog entries from the row form, mapping by the payload's own column names.
function decodeCatalogRows(data: RawCatalogPayload): RawCatalogEntry[] {
  const index = new Map(data.columns.map((name, i) => [name, i]));
  const entries: RawCatalogEntry[] = [];
  for (const row of data.rows) {
    if (!Array.isArray(row)) continue;
    const values: unknown[] = row;
    const at = (name: string) => values[index.get(name) ?? -1];
    entries.push({
      id: at('id') as string,
      name: at('name') as string,
      cat: at('cat') as string,
      drawingId: at('drawingId') as string | null | undefined,
      artwork: (at('artwork') ?? undefined) as CatalogArtwork | undefined,
      imageHidden: !!at('imageHidden'),
      adminOverride: !!at('adminOverride'),
    } as RawCatalogEntry);
  }
  return entries;
}

async function fetchCatalogPayload(scope: CatalogScope): Promise<RawCatalogPayload> {
  let lastError: unknown;
  const url = scope === 'starter' ? '/api/catalog?format=rows&scope=starter' : '/api/catalog?format=rows';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, { cache: attempt ? 'reload' : 'default' });
      if (response.ok) {
        const data = await response.json() as RawCatalogPayload;
        if (!Array.isArray(data.columns) || !Array.isArray(data.rows)) throw new Error('The catalog response is malformed.');
        return data;
      }
      lastError = new Error(`Catalog request failed (HTTP ${response.status}).`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
  }
  throw lastError instanceof Error ? lastError : new Error('The full catalog is unavailable.');
}

async function applyCatalog(scope: CatalogScope): Promise<catalog.CatalogResult> {
  const data = await fetchCatalogPayload(scope);
  // A starter response never replaces a full catalog that arrived first.
  if (scope === 'starter' && fullLoaded) return lastResult;
  // Empty (or fully hidden) catalogs are valid; the library simply shows nothing.
  const nextRemote = new Map<string, RemotePart>();
  for (const entry of decodeCatalogRows(data)) {
    if (!entry || typeof entry.id !== 'string' || entry.hidden || entry.deleted) continue;
    const part = { ...entry, build: () => new DrawingModel() } as catalog.Part;
    nextRemote.set(entry.id, {
      part,
      drawingId: entry.drawingId,
      artwork: entry.artwork,
      imageHidden: !!entry.imageHidden,
      adminOverride: !!entry.adminOverride,
    });
  }
  const parts = [...nextRemote.values()].map(entry => entry.part);
  // Replace everything at once: no legacy PART_MAP entry or stale cache survives a successful load.
  remote = nextRemote;
  catalog.PARTS.splice(0, catalog.PARTS.length, ...parts);
  catalog.PART_MAP.clear();
  for (const part of parts) catalog.PART_MAP.set(part.id, part);
  epoch++;
  loaded = true;
  // A guest's "full" payload is the starter set (tier 'starter'); only a member's full payload counts as the full catalog.
  if (scope === 'full' && data.tier !== 'starter') fullLoaded = true;
  catalogCategoryList = Array.isArray(data.categories) ? data.categories : null;
  imageCache.clear();
  remoteGeometry.clear();
  pending.clear();
  lastResult = { count: parts.length, source: data.source, drawingCount: data.drawingCount, catalogCount: data.catalogCount };
  return lastResult;
}

/** Free-tier parts for a signed-in member; the full catalog follows on demand. */
export function loadStarterCatalog(): Promise<catalog.CatalogResult> {
  if (fullLoaded) return Promise.resolve(lastResult);
  loadingStarter ??= applyCatalog('starter').finally(() => { loadingStarter = undefined; });
  return loadingStarter;
}

/** The authoritative catalog for this session: the full set for members, the starter set for guests. */
export function loadFullCatalog(): Promise<catalog.CatalogResult> {
  loading ??= applyCatalog('full').finally(() => { loading = undefined; });
  return loading;
}

export function isFullCatalogLoaded(): boolean { return fullLoaded; }

/** Category names with counts for the whole catalog a member can browse; null until the first payload. */
export function catalogCategories(): { name: string; count: number }[] | null { return catalogCategoryList; }

// Uploaded artwork lives on this device only; label.ts renders it as an image prim.
export function drawingAvailable(id: string): boolean {
  if (isCustomId(id)) return !!getCustomArt(id);
  if (getCustomArtForPart(id)) return true;
  if (!loaded) return hasCuratedArtwork(id) || catalog.drawingAvailable(id);
  const entry = remote.get(id);
  if (!entry || entry.imageHidden) return false;
  return !!entry.artwork || hasCuratedArtwork(id) || entry.drawingId !== null;
}

export function hasDrawing(id: string): boolean {
  if (isCustomId(id)) return !!getCustomArt(id);
  if (getCustomArtForPart(id)) return true;
  if (!loaded) return hasCuratedArtwork(id) || catalog.hasDrawing(id);
  const entry = remote.get(id);
  if (!entry) return false;
  if (entry.imageHidden) return true;
  if (entry.artwork) return imageCache.has(id);
  return hasCuratedArtwork(id) || remoteGeometry.has(id);
}

export async function ensureDrawing(id: string): Promise<void> {
  if (isCustomId(id) || getCustomArtForPart(id)) return;
  if (!loaded) {
    if (!hasCuratedArtwork(id)) await catalog.ensureDrawing(id);
    return;
  }
  const entry = remote.get(id);
  if (entry?.imageHidden) return;
  if (entry?.artwork) return loadArtwork(id, entry.artwork);
  if (hasCuratedArtwork(id)) return;
  if (!entry || !drawingAvailable(id)) throw unavailable(id);
  if (remoteGeometry.has(id)) return;
  const gen = epoch;
  // Ask by catalog identity, not the LDraw alias, so per-part takedowns apply.
  const drawingId = id;
  await dedupe(`geo:${id}`, async () => {
    const drawing = await limited(() => fetchRemoteGeometry(id, drawingId));
    if (gen === epoch) remoteGeometry.set(id, drawing);
  });
}

export function getDrawing(id: string): Drawing {
  if (!loaded) return hasCuratedArtwork(id) ? curatedDrawing(id) : catalog.getDrawing(id);
  const entry = remote.get(id);
  if (!entry || entry.imageHidden || entry.artwork) return new DrawingModel();
  if (hasCuratedArtwork(id)) return curatedDrawing(id);
  return remoteGeometry.get(id) ?? new DrawingModel();
}
