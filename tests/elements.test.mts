import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  STOCKS,
  TAPES,
  effectiveLabelSize,
  labelLength,
  labelPrims,
  settingsForOutput,
  splitPartName,
  textWidth,
  type ElementSize,
  type Prim,
  type Resolved,
  type Settings,
} from "../src/lib/label.ts";

type Text = Extract<Prim, { t: "text" }>;
const texts = (prims: Prim[]) => prims.filter((p): p is Text => p.t === "text");
const brick: Resolved = { partId: "3001", name: "Brick 2 x 4", number: "3001" };
const long: Resolved = { partId: "3001", name: "Technic Beam Liftarm Thick with Axle Holes and Pins 1 x 2 x 1 2/3", number: "32523pr0001" };
const noDrawing = (extra: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, showDrawing: false, ...extra });
const sized = (v: ElementSize): Settings["elementSizes"] => ({ name: v, size: v, number: v, drawing: v });

test("splitPartName separates element name and stud dimensions", () => {
  assert.deepEqual(splitPartName("Brick 2 x 4"), { name: "Brick", size: "2 x 4" });
  assert.deepEqual(splitPartName("Plate 1 x 2 with Clip"), { name: "Plate with Clip", size: "1 x 2" });
  assert.deepEqual(splitPartName("Slope 45 2 x 1 Double"), { name: "Slope 45 Double", size: "2 x 1" });
  assert.deepEqual(splitPartName("Brick 1 x 2 x 1 2/3"), { name: "Brick", size: "1 x 2 x 1 2/3" });
  assert.deepEqual(splitPartName("Plate Round 2x2x2/3"), { name: "Plate Round", size: "2 x 2 x 2/3" });
  assert.deepEqual(splitPartName("Brick 2×4"), { name: "Brick", size: "2 x 4" });
  assert.deepEqual(splitPartName("Plate 1.5 x 2"), { name: "Plate", size: "1.5 x 2" });
  assert.deepEqual(splitPartName("Panel 1 x 2.5 x 3"), { name: "Panel", size: "1 x 2.5 x 3" });
  assert.deepEqual(splitPartName("Minifig Head"), { name: "Minifig Head", size: "" });
  assert.deepEqual(splitPartName("Tile 1 x 1, Round"), { name: "Tile, Round", size: "1 x 1" });
});

test("Part Name can be hidden while Part Size stays", () => {
  const out = texts(labelPrims(brick, noDrawing({ showName: false }), 42)).map((t) => t.text);
  assert.deepEqual(out, ["3001", "2 x 4"]);
  const noSize = texts(labelPrims(brick, noDrawing({ showSize: false }), 42)).map((t) => t.text);
  assert.deepEqual(noSize, ["Brick", "3001"]);
  const all = texts(labelPrims(brick, noDrawing(), 42)).map((t) => t.text);
  assert.deepEqual(all, ["Brick", "2 x 4", "3001"]);
  assert.equal(texts(labelPrims(brick, noDrawing({ showName: false, showSize: false, showNumber: false }), 42)).length, 0);
});

test("Small / Medium / Large change element sizes in order", () => {
  const sizeOf = (key: "name" | "size" | "number", v: ElementSize, text: string) => {
    const s = noDrawing({ tape: 24, elementSizes: { ...DEFAULT_SETTINGS.elementSizes, [key]: v } });
    return texts(labelPrims(brick, s, 120)).find((t) => t.text === text)!.size;
  };
  for (const [key, text] of [["name", "Brick"], ["size", "2 x 4"], ["number", "3001"]] as const) {
    const sm = sizeOf(key, "small", text);
    const md = sizeOf(key, "medium", text);
    const lg = sizeOf(key, "large", text);
    assert.ok(sm < md && md < lg, `${key}: ${sm} < ${md} < ${lg}`);
  }
});

test("drawing size changes drawing footprint and pushes text", () => {
  const firstTextX = (v: ElementSize) =>
    texts(labelPrims(brick, { ...DEFAULT_SETTINGS, elementSizes: { ...DEFAULT_SETTINGS.elementSizes, drawing: v } }, 80))[0].x;
  assert.ok(firstTextX("small") < firstTextX("medium") && firstTextX("medium") < firstTextX("large"));
});

/** Every text run must sit inside the label's printable band and length. */
function assertFits(prims: Prim[], s: Settings, w: number) {
  const local = settingsForOutput(s);
  const tape = TAPES.find((t) => t.w === local.tape);
  const band = tape ? tape.printable : local.tape - 2;
  const y0 = tape ? (local.tape - band) / 2 : 1;
  for (const t of texts(prims)) {
    const top = t.y - t.size * 0.72;
    const bottom = t.y + t.size * 0.22;
    const right = t.x + textWidth(t.text, t.size, t.bold);
    assert.ok(top >= y0 - 1e-6 && bottom <= y0 + band + 1e-6, `"${t.text}" vertical ${top}..${bottom} outside ${y0}..${y0 + band}`);
    assert.ok(t.x >= 0 && right <= w + 1e-6, `"${t.text}" right edge ${right} > ${w}`);
    assert.ok(t.size > 0 && Number.isFinite(t.size));
  }
}

test("all-Large elements still fit every tape width, stock and length", () => {
  for (const big of ["small", "medium", "large"] as ElementSize[]) {
    for (const r of [brick, long]) {
      for (const drawing of [true, false]) {
        for (const tape of TAPES) {
          for (const length of [20, 42, 120]) {
            const s: Settings = { ...DEFAULT_SETTINGS, showDrawing: drawing, tape: tape.w, length, elementSizes: sized(big) };
            assertFits(labelPrims(r, s, length), s, length);
          }
          const auto: Settings = { ...DEFAULT_SETTINGS, showDrawing: drawing, tape: tape.w, lengthMode: "auto", elementSizes: sized(big) };
          const len = labelLength(r, auto);
          assertFits(labelPrims(r, auto, len), auto, len);
        }
        for (const output of Object.keys(STOCKS) as (keyof typeof STOCKS)[]) {
          const s: Settings = { ...DEFAULT_SETTINGS, showDrawing: drawing, output, elementSizes: sized(big) };
          const size = effectiveLabelSize(s, r);
          assertFits(labelPrims(r, settingsForOutput(s), size.w), s, size.w);
        }
      }
    }
  }
});

test("auto length grows with larger text", () => {
  const len = (v: ElementSize) => labelLength(brick, { ...DEFAULT_SETTINGS, lengthMode: "auto", elementSizes: sized(v) });
  assert.ok(len("small") < len("large"));
});

test("stored settings without elementSizes fall back to Medium", () => {
  const legacy = { ...DEFAULT_SETTINGS } as Partial<Settings>;
  delete legacy.elementSizes;
  const out = texts(labelPrims(brick, legacy as Settings, 42));
  assert.ok(out.length === 3);
});
