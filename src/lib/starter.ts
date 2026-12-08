/** Category-dropdown value for the free starter parts (not a real category name). */
export const STARTER_CATEGORY = "__starter__";

/**
 * Catalog ids that make up the starter set, mirroring the server's
 * `Catalog.starter_ids()`: a plain id when the catalog has it, otherwise its
 * first letter variant (Rebrickable ships some classics as e.g. `3068b`).
 */
export function resolveStarterIds(starter: readonly string[], has: (id: string) => boolean): Set<string> {
  const picked = new Set<string>();
  for (const id of starter) {
    if (has(id)) {
      picked.add(id);
      continue;
    }
    const variant = ["b", "a", "c", "d"].map((s) => id + s).find(has);
    if (variant) picked.add(variant);
  }
  return picked;
}
