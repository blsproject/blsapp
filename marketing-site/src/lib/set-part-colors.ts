/*
 * Pure helpers for the set-import review: imported part colors matched to the
 * LEGO palette by canonical id, selection entries, and queue merging.
 * No runtime imports (type-only imports are erased) so it runs under `node --test`.
 */
import type { PartColorSpec, QueueItem } from "./label";
import type { SetPart, SetPartColor } from "./set-inventory";

/** One palette colour, keyed by its Rebrickable id. `name` is the display name. */
export interface PaletteEntry {
  id: number;
  name: string;
  /** Lowercase #rrggbb. */
  hex: string;
}

export type PaletteIndex = ReadonlyMap<number, PaletteEntry>;

/** The palette color a set entry prints as. */
export interface PartColorChoice {
  colorId: number;
  name: string;
  hex: string;
}

/** Selection payload sent from the review dialog to the queue. `partColor` only in color mode. */
export interface SetPartsSelection {
  partId: string;
  quantity: number;
  partColor?: PartColorChoice;
}

export interface SetEntry {
  /** Stable row key: partId for legacy rows, partId + color id + index for color rows. */
  key: string;
  partId: string;
  partColor?: PartColorChoice;
  /** Set when the entry cannot be queued; the reason is shown to the user. */
  unavailable?: string;
  /** Checked on load. Legacy rows and single-colour parts with a palette match. */
  autoSelect: boolean;
  /** Imported color name (or palette name once resolved). Empty for legacy rows. */
  colorLabel: string;
  /** Quantity of this color in the set. */
  setQuantity: number;
}

export const UNRESOLVED_COLOR_REASON = "Not in palette";

export function indexPalette(entries: readonly PaletteEntry[]): Map<number, PaletteEntry> {
  const byId = new Map<number, PaletteEntry>();
  for (const entry of entries) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return byId;
}

/** Deterministic mapping: an imported color resolves only by its palette id. */
export function resolveImportedColor(color: SetPartColor, palette: PaletteIndex): PartColorChoice | null {
  if (color.colorId == null) return null;
  const hit = palette.get(color.colorId);
  return hit ? { colorId: hit.id, name: hit.name, hex: hit.hex } : null;
}

/** Row key for a color variant. Position disambiguates duplicate color ids within one part. */
export function colorRowKey(partId: string, colorId: number | null, index: number): string {
  return `${partId}::${colorId ?? "none"}::${index}`;
}

/** Legacy (color mode off): one entry per matched part, keyed by partId. */
export function legacyEntries(parts: readonly SetPart[], isMatched: (partId: string) => boolean): SetEntry[] {
  return parts
    .filter((part) => isMatched(part.partId))
    .map((part) => ({
      key: part.partId,
      partId: part.partId,
      autoSelect: true,
      colorLabel: "",
      setQuantity: part.quantity,
    }));
}

/** Color mode: one entry per imported color of each matched part. */
export function colorEntries(
  parts: readonly SetPart[],
  palette: PaletteIndex,
  isMatched: (partId: string) => boolean,
): SetEntry[] {
  const entries: SetEntry[] = [];
  for (const part of parts) {
    if (!isMatched(part.partId)) continue;
    if (part.colors.length === 0) {
      entries.push({
        key: colorRowKey(part.partId, null, 0),
        partId: part.partId,
        unavailable: "No color in set data",
        autoSelect: false,
        colorLabel: "",
        setQuantity: part.quantity,
      });
      continue;
    }
    const single = part.colors.length === 1;
    part.colors.forEach((color, index) => {
      const choice = resolveImportedColor(color, palette);
      entries.push({
        key: colorRowKey(part.partId, color.colorId, index),
        partId: part.partId,
        partColor: choice ?? undefined,
        unavailable: choice ? undefined : UNRESOLVED_COLOR_REASON,
        autoSelect: single && choice !== null,
        colorLabel: choice ? choice.name : color.colorName,
        setQuantity: color.quantity,
      });
    });
  }
  return entries;
}

/** Initial checkbox state: every entry flagged `autoSelect` is checked with quantity 1. */
export function initialSelection(entries: readonly SetEntry[]): Record<string, { checked: boolean; qty: string }> {
  const out: Record<string, { checked: boolean; qty: string }> = {};
  for (const entry of entries) {
    if (entry.unavailable) continue;
    if (entry.autoSelect) out[entry.key] = { checked: true, qty: "1" };
  }
  return out;
}

/** Converts a palette choice into the per-label Part Color stored on a queue item. Swatch stays off. */
export function toPartColorSpec(choice: PartColorChoice): PartColorSpec {
  return {
    color: choice.hex,
    name: choice.name,
    customName: "",
    swatch: false,
    swatchShape: "square",
    bold: false,
    underline: false,
  };
}

/** Key used to decide whether two imported labels share a Part Color. Empty when none. */
export function partColorKey(pc: Pick<PartColorSpec, "color" | "name"> | undefined): string {
  return pc ? `${pc.color.toLowerCase()}|${pc.name}` : "";
}

const isBasic = (item: QueueItem) => item.name === undefined && item.number === undefined;

/**
 * Queue item an incoming set item folds into. Legacy items (no partColor) match any basic
 * item with the same part. Imported colour items match only a basic item with the same Part Color.
 */
export function matchSetItem(queue: readonly QueueItem[], incoming: Pick<QueueItem, "partId" | "partColor">): QueueItem | undefined {
  if (!incoming.partColor) {
    return queue.find((q) => q.partId === incoming.partId && isBasic(q));
  }
  const key = partColorKey(incoming.partColor);
  return queue.find((q) => q.partId === incoming.partId && isBasic(q) && partColorKey(q.partColor) === key);
}

/** Adds set quantities to matching basic queue items, or appends new ones. Pure: never mutates `current`. */
export function mergeSetItems(current: QueueItem[], incoming: QueueItem[]): QueueItem[] {
  const next = [...current];
  for (const item of incoming) {
    const target = matchSetItem(next, item);
    const index = target ? next.indexOf(target) : -1;
    if (index >= 0) next[index] = { ...next[index], qty: next[index].qty + item.qty };
    else next.push(item);
  }
  return next;
}
