/**
 * Full LEGO color list for the ink pickers, loaded from `/api/lego/colors`.
 * Pure logic only (no React, no path aliases) so it can be tested directly.
 */

export interface PaletteColor {
  name: string;
  hex: string;
}

export interface PaletteGroup {
  group: string;
  colors: PaletteColor[];
}

export interface LegoApiColor {
  id: number;
  name: string;
  hex: string;
  transparent: boolean;
}

export const LEGO_COLORS_ENDPOINT = "/api/lego/colors";

/** Same threshold the curated QR palette has always used. */
export const QR_MAX_LUMINANCE = 0.6;

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function luminance(hex: string): number {
  const raw = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(raw)) return 0;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export const isQrSafe = (hex: string) => luminance(hex) < QR_MAX_LUMINANCE;

/** Validates the API payload, dropping malformed entries and duplicate ids. Throws if nothing usable remains. */
export function parseLegoColors(payload: unknown): LegoApiColor[] {
  const list = payload && typeof payload === "object" ? (payload as { colors?: unknown }).colors : undefined;
  if (!Array.isArray(list)) throw new Error("Malformed LEGO color list");

  const byId = new Map<number, LegoApiColor>();
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    if (typeof c.id !== "number" || !Number.isFinite(c.id)) continue;
    if (typeof c.name !== "string" || c.name.trim() === "") continue;
    if (typeof c.hex !== "string" || !HEX_RE.test(c.hex)) continue;
    if (byId.has(c.id)) continue;
    byId.set(c.id, {
      id: c.id,
      name: c.name.trim(),
      hex: c.hex.toLowerCase(),
      transparent: c.transparent === true,
    });
  }

  if (byId.size === 0) throw new Error("No usable LEGO colors in response");
  return [...byId.values()];
}

/** Transparent variants keep their API name plus a visible suffix. */
export const paletteDisplayName = (c: Pick<LegoApiColor, "name" | "transparent">): string =>
  c.transparent ? `${c.name} (Transparent)` : c.name;

/** Sorted by display name. */
export function toPaletteGroups(colors: LegoApiColor[]): PaletteGroup[] {
  const items: PaletteColor[] = colors
    .map((c) => ({ name: paletteDisplayName(c), hex: c.hex }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [{ group: "All Colors", colors: items }];
}

/** Applies QR darkness rule and a case-insensitive name/hex query. Drops empty groups. */
export function filterPalette(groups: PaletteGroup[], query: string, qrOnly: boolean): PaletteGroup[] {
  const q = query.trim().toLowerCase();
  return groups
    .map((g) => ({
      group: g.group,
      colors: g.colors.filter(
        (c) =>
          (!qrOnly || isQrSafe(c.hex)) &&
          (q === "" || c.name.toLowerCase().includes(q) || c.hex.toLowerCase().includes(q)),
      ),
    }))
    .filter((g) => g.colors.length > 0);
}

let resolved: LegoApiColor[] | null = null;
let inflight: Promise<LegoApiColor[] | null> | null = null;
/** Grouped view of `resolved`, built once so repeat callers share one object. */
let groupedFrom: LegoApiColor[] | null = null;
let grouped: PaletteGroup[] | null = null;

function groupsFor(colors: LegoApiColor[]): PaletteGroup[] {
  if (colors !== groupedFrom) {
    groupedFrom = colors;
    grouped = toPaletteGroups(colors);
  }
  return grouped as PaletteGroup[];
}

/** Synchronous read of the already-loaded LEGO color list (ids included), if any. */
export function getCachedLegoColors(): LegoApiColor[] | null {
  return resolved;
}

/** Synchronous read of an already-loaded palette, if any. */
export function getCachedLegoPalette(): PaletteGroup[] | null {
  return resolved ? groupsFor(resolved) : null;
}

/**
 * Fetches the LEGO color list once per page load; concurrent callers share one request.
 * Keeps the Rebrickable color ids so imported parts can be matched canonically.
 * Resolves to `null` on failure (and clears the in-flight slot so a later call retries).
 */
export function fetchLegoColors(fetchImpl: typeof fetch = fetch): Promise<LegoApiColor[] | null> {
  if (resolved) return Promise.resolve(resolved);
  if (!inflight) {
    inflight = fetchImpl(LEGO_COLORS_ENDPOINT, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return parseLegoColors(await res.json());
      })
      .then((colors) => {
        resolved = colors;
        return resolved;
      })
      .catch(() => {
        inflight = null;
        return null;
      });
  }
  return inflight;
}

/** Grouped palette for pickers. Shares the same cache as `fetchLegoColors`. */
export function fetchLegoPalette(fetchImpl: typeof fetch = fetch): Promise<PaletteGroup[] | null> {
  return fetchLegoColors(fetchImpl).then((colors) => (colors ? groupsFor(colors) : null));
}

export const RECENT_COLORS_KEY = "brick-label-studio.recent-colors.v1";
export const RECENT_COLORS_MAX = 6;

/** Returns a new list with `hex` first, de-duplicated case-insensitively and capped at `max`. */
export function pushRecent(list: string[], hex: string, max: number = RECENT_COLORS_MAX): string[] {
  const norm = hex.toLowerCase();
  return [norm, ...list.filter((h) => h.toLowerCase() !== norm)].slice(0, max);
}

/** Parses stored JSON into a list of hex strings; anything malformed yields []. */
export function parseRecent(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v))
      .map((v) => v.toLowerCase())
      .slice(0, RECENT_COLORS_MAX);
  } catch {
    return [];
  }
}

export function loadRecent(): string[] {
  try {
    return parseRecent(window.localStorage.getItem(RECENT_COLORS_KEY));
  } catch {
    return [];
  }
}

export function saveRecent(list: string[]): void {
  try {
    window.localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(list.slice(0, RECENT_COLORS_MAX)));
  } catch {
    /* storage unavailable (private mode, quota): recents are best-effort */
  }
}

/** Test hook: clears the module cache. */
export function resetLegoPaletteCache(): void {
  resolved = null;
  inflight = null;
}
