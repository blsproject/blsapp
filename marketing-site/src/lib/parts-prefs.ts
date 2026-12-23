/** Favorites (members only) and recent parts (guests keep theirs in this browser). Pure helpers. */

export const RECENT_LIMIT = 20;
export const FAVORITE_LIMIT = 200;
export const RECENTS_KEY = "brick-label-studio.recents.v1";

/** Mirrors the server pattern in accounts.py PART_ID_PATTERN. */
const PART_ID = /^[A-Za-z0-9_.-]{1,120}$/;

/** Move (or insert) `id` to the front, once. Oldest entries fall off past `cap`. */
export function addRecent(list: string[], id: string, cap = RECENT_LIMIT): string[] {
  return [id, ...list.filter((x) => x !== id)].slice(0, cap);
}

/** Add or remove `id`. Adding to a full list is a no-op, so the cap is never exceeded. */
export function toggleFavorite(list: string[], id: string, cap = FAVORITE_LIMIT): string[] {
  if (list.includes(id)) return list.filter((x) => x !== id);
  return list.length >= cap ? list : [...list, id];
}

/** Keep only well-formed, unique ids, in order, up to `cap`. Anything else is dropped. */
export function cleanIds(value: unknown, cap: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !PART_ID.test(item) || out.includes(item)) continue;
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

export function readGuestRecents(storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): string[] {
  try {
    const raw = storage?.getItem(RECENTS_KEY);
    return raw ? cleanIds(JSON.parse(raw), RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function writeGuestRecents(list: string[], storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage): void {
  try {
    storage?.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable or full: recents are a convenience */
  }
}
