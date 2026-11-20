// One artwork selection path for thumbnails, label previews and all exports.
import * as catalog from './parts';
import { ARTWORK_ALIASES, BLOCK_ARTWORK, buildBlockArtwork } from './curated-artwork';
import type { Drawing } from './geometry';
import { getCustomArt, isCustomId } from './custom-artwork';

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

export function hasCuratedArtwork(id: string): boolean {
  return catalog.PART_MAP.has(id) && builders.has(id);
}
export const loadFullCatalog = catalog.loadFullCatalog;
// Uploaded artwork lives on this device only; label.ts renders it as an image prim.
export function drawingAvailable(id: string): boolean {
  if (isCustomId(id)) return !!getCustomArt(id);
  return hasCuratedArtwork(id) || catalog.drawingAvailable(id);
}
export function hasDrawing(id: string): boolean {
  if (isCustomId(id)) return !!getCustomArt(id);
  return hasCuratedArtwork(id) || catalog.hasDrawing(id);
}
export async function ensureDrawing(id: string): Promise<void> {
  if (isCustomId(id)) return;
  if (!hasCuratedArtwork(id)) await catalog.ensureDrawing(id);
}
export function getDrawing(id: string): Drawing {
  if (!hasCuratedArtwork(id)) return catalog.getDrawing(id);
  let drawing = drawings.get(id);
  if (!drawing) {
    drawing = builders.get(id)!();
    drawings.set(id, drawing);
  }
  return drawing;
}
