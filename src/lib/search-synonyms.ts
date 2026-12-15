// Alternate spellings for catalog search. Keys are the searched word (lowercase);
// values are the words that should also match. Matching is substring-based, so
// "tyre" also matches "tyres" and "windscreen" matches "windscreens".
export const SEARCH_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  tire: ["tyre"],
  tyre: ["tire"],
  windshield: ["windscreen"],
  windscreen: ["windshield"],
  cog: ["gear"],
  gear: ["cog"],
  mudguard: ["fender"],
  fender: ["mudguard"],
  colour: ["color"],
  color: ["colour"],
  grey: ["gray"],
  gray: ["grey"],
  flashlight: ["torch"],
  torch: ["flashlight"],
  lamp: ["light"],
};

/** The searched token plus any synonyms for it. */
export function expandSearchToken(token: string): string[] {
  return [token, ...(SEARCH_SYNONYMS[token] ?? [])];
}
