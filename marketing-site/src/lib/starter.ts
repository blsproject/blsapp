/**
 * Local built-in part IDs that should be included in the free tier when they
 * exist in the authoritative Rebrickable catalog. Keep mirrored by main.py's
 * STARTER_IDS; Catalog.starter_ids() resolves obsolete IDs to letter variants.
 */
export const BUILT_IN_PART_IDS = [
  "3005", "3004", "3622", "3010", "3009", "3008", "6111", "6112", "2465", "3003", "3002", "3001", "2456", "3007", "3006", "2356", "6212", "4202", "3245", "14716",
  "22886", "2453", "2454", "49311", "3754", "30145", "2357", "87087", "11211", "30414", "3024", "3023", "3623", "3710", "3666", "3460", "4477", "60479", "3022", "3021",
  "3020", "3795", "3034", "3832", "2445", "4282", "11212", "3031", "3032", "3035", "3030", "3029", "3958", "3036", "3033", "3028", "3456", "3027", "3026", "41539",
  "92438", "91405", "2420", "2639", "15573", "87580", "3070", "3069", "63864", "2431", "6636", "4162", "3068", "26603", "87079", "69729", "10202", "14719", "98138", "14769",
  "25269", "27925", "3040", "3039", "3038", "3037", "4286", "3298", "4161", "3297", "54200", "85984", "60477", "60481", "4460", "3044", "3043", "3665", "3660", "4287",
  "3747", "11477", "50950", "61678", "42022", "15068", "24309", "93606", "6091", "3062", "3941", "4073", "4032", "60474", "4589", "4740", "3063", "4490", "3659", "3455",
  "6182", "3307", "3308", "41769", "41770", "43722", "43723", "99781", "44728", "3956", "43857", "32523", "32316", "32524", "40490", "32525", "41239", "32278", "41677", "6632",
  "32063", "32140", "32526", "6541", "3700", "3701", "3894", "3702", "2730", "3895", "32018", "3703", "32064", "3709", "32001", "3738", "32062", "4519", "3705", "32073",
  "3706", "44294", "3707", "60485", "3737", "3708", "2780", "3673", "6558", "43093", "3749", "4274", "3713", "32123", "3647", "94925", "3648", "3649",
] as const;

/** Category-dropdown value for the free starter parts (not a real category name). */
export const STARTER_CATEGORY = "__starter__";

/**
 * Obsolete ids that LDraw marks "~Moved to <id>" and that Rebrickable does not
 * list. Mirrored by main.py's STARTER_ALIASES.
 */
export const STARTER_ALIASES: Readonly<Record<string, string>> = { "4073": "6141" };

/**
 * Catalog ids that make up the starter set, mirroring the server's
 * `Catalog.starter_ids()`: a plain id when the catalog has it, otherwise its
 * LDraw move target, otherwise its first letter variant (Rebrickable ships some
 * classics as e.g. `3068b`).
 */
export function resolveStarterIds(starter: readonly string[], has: (id: string) => boolean): Set<string> {
  const picked = new Set<string>();
  for (const id of starter) {
    if (has(id)) {
      picked.add(id);
      continue;
    }
    const moved = STARTER_ALIASES[id];
    if (moved && has(moved)) {
      picked.add(moved);
      continue;
    }
    const variant = ["b", "a", "c", "d"].map((s) => id + s).find(has);
    if (variant) picked.add(variant);
  }
  return picked;
}
