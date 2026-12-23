/**
 * Part-type nouns: find the head noun of a (size-stripped) part name and
 * pluralize it, e.g. "Plate with Clip" -> "Plates with Clip",
 * "Minifig Torso with Arms" -> "Minifig Torsos with Arms".
 *
 * The head is the text before the first qualifier (" with ", " for ", ",", "(" …).
 * Inside it we prefer the LAST recognised LEGO element noun, so modifiers keep
 * their place ("Technic Plate" -> "Technic Plates", "Plate Special Round" ->
 * "Plates Special Round"). Unknown names fall back to the last plain word that
 * is not a trailing descriptor (Left/Round/Inverted …).
 */

/** Common element nouns (singular, lower case). */
const NOUNS = new Set(
  (
    "brick plate tile slope wedge panel beam liftarm axle pin gear bracket hinge wheel tyre tire " +
    "cone cylinder dish arch window door fence bar antenna torso leg head hat helmet flag plant " +
    "leaf rock connector bush baseplate sticker minifig minidoll microfig figure wing tail arm hose " +
    "glass mask sail shield weapon container box roof boat train track rail ladder crane hook chain " +
    "clip lamp flower stem tree plume cap pot cup bottle barrel crate chest bucket bowl frame shutter " +
    "windscreen canopy mudguard rim hub propeller rotor turntable support post column pillar wall " +
    "step stair gate grille girder bracket spring shock absorber motor battery sensor magnet tube " +
    "pipe hose bolt nut washer peg spoiler fairing fin horn tooth claw jaw ear tusk wheelbase base " +
    "brace bow ring disk disc tap faucet sword axe spear gun blaster pistol rifle bow cape hair " +
    "beard visor goggles neckwear headwear armor armour cockpit seat chair table bed shelf sign " +
    "roadsign ball bubble block cube stud jumper element piece card book map key tool wrench hammer " +
    "shovel broom brush comb bag backpack basket bin tray plank log bone skull skeleton body robot " +
    "creature animal horse cow dog cat bird fish shark dragon dinosaur insect bug spider snake frog " +
    "boot shoe glove belt sash hood crown tiara collar hips headdress holder ramp"
  ).split(/\s+/),
);

/** Words that describe rather than name the part; skipped by the fallback. */
const DESCRIPTORS = new Set(
  (
    "left right round rounded curved inverted special modified type large small thick thin double " +
    "single long short wide narrow flat open closed top bottom upper lower inner outer front back " +
    "side center centre corner angled angular straight raised recessed hollow solid plain decorated " +
    "printed pattern transparent trans tall low half full mini micro macro new old"
  ).split(/\s+/),
);

/** Uncountable or already-plural words. */
const INVARIANT = new Set(
  "equipment hair hips pants trousers sheep fish deer series scales goggles glasses shorts armour armor clothing headwear neckwear".split(" "),
);
const IRREGULAR: Record<string, string> = {
  leaf: "leaves", knife: "knives", wolf: "wolves", shelf: "shelves", half: "halves", calf: "calves",
  hoof: "hooves", scarf: "scarves", life: "lives", wife: "wives", tooth: "teeth", foot: "feet",
  mouse: "mice", goose: "geese", man: "men", woman: "women", child: "children", person: "people",
  ox: "oxen", cactus: "cacti", fungus: "fungi", axis: "axes", chassis: "chassis", torso: "torsos",
  disc: "discs", piano: "pianos", photo: "photos", potato: "potatoes", tomato: "tomatoes", hero: "heroes",
};

const QUALIFIER = /\s+(?:with|for|on|in|and|without|from|to|w\/)\s+|\s*[,([:;]|\s+-\s+|\s+\|\s+/i;

/** Pluralize one English word, keeping its capitalisation. */
export function pluralWord(word: string): string {
  const lower = word.toLowerCase();
  if (!/^[a-z][a-z'-]*$/i.test(word) || INVARIANT.has(lower)) return word;
  let out: string;
  if (IRREGULAR[lower]) out = IRREGULAR[lower];
  else if (/(?:ss|us|is|sh|ch|x|z)$/.test(lower)) out = lower.endsWith("is") ? `${lower.slice(0, -2)}es` : `${lower}es`;
  else if (/s$/.test(lower)) return word; // already plural ("Legs", "Ears")
  else if (/[^aeiou]y$/.test(lower)) out = `${lower.slice(0, -1)}ies`;
  else out = `${lower}s`;
  // Re-apply capitalisation: ALLCAPS, Capitalised or lower.
  if (word === word.toUpperCase() && word.length > 1) return out.toUpperCase();
  if (word[0] === word[0].toUpperCase()) return out[0].toUpperCase() + out.slice(1);
  return out;
}

/**
 * Catalog category prefixes ("Minifig Torso", "Door Train Left"). They are only
 * the head when no other element noun is present.
 */
const PREFIXES = new Set("minifig minidoll microfig figure train vehicle animal creature duplo technic".split(" "));

/** Index of the head noun inside `words`, or -1. */
function headIndex(words: string[]): number {
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i].toLowerCase();
    if (NOUNS.has(w) && !PREFIXES.has(w)) return i;
  }
  for (let i = words.length - 1; i >= 0; i--) if (PREFIXES.has(words[i].toLowerCase())) return i;
  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    if (/^[a-z][a-z'-]*$/i.test(w) && !DESCRIPTORS.has(w.toLowerCase())) return i;
  }
  return -1;
}

function splitHead(name: string): { head: string; rest: string } {
  const m = QUALIFIER.exec(name);
  return m ? { head: name.slice(0, m.index), rest: name.slice(m.index) } : { head: name, rest: "" };
}

/** Singular head noun used for searches, e.g. "Plate Special Round" -> "Plate". */
export function typeNoun(name: string): string {
  const words = splitHead(name.trim()).head.split(/\s+/).filter(Boolean);
  const i = headIndex(words);
  return i < 0 ? "" : words[i];
}

/** Part type with its head noun pluralized; unchanged when no noun is found. */
export function pluralizeType(name: string): string {
  const text = name.trim();
  if (!text) return text;
  const { head, rest } = splitHead(text);
  const words = head.split(" ");
  const i = headIndex(words);
  if (i < 0) return text;
  words[i] = pluralWord(words[i]);
  return words.join(" ") + rest;
}
