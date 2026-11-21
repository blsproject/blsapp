import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  buildPages,
  colorLuma,
  drawingPrims,
  labelPrims,
  parseHexColor,
  resolve,
  shadeColor,
  type Page,
  type Prim,
  type Rgb,
  type Settings,
} from "../src/lib/label.ts";
import { pagesToPdf } from "../src/lib/pdf.ts";

type PathPrim = Extract<Prim, { t: "path" }>;

const paths = (prims: Prim[]) => prims.filter((p): p is PathPrim => p.t === "path");
const withColor = (color: string): Settings => ({ ...DEFAULT_SETTINGS, output: "a4", style: "color", drawingColor: color });

const part = { partId: "3001", name: "Brick 2×4", number: "3001" };

function drawingOf(color: string, partId = "3001"): PathPrim[] {
  return paths(drawingPrims(partId, { x: 0, y: 0, w: 30, h: 20 }, 0.2, "color", color));
}

const inRange = (c: Rgb) => c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1);

// --------------------------------------------------------------- hex handling

test("hex parsing accepts #rrggbb, #rgb and bare hex, and falls back to black", () => {
  assert.deepEqual(parseHexColor("#ff0000"), [1, 0, 0]);
  assert.deepEqual(parseHexColor("#00ff00"), [0, 1, 0]);
  assert.deepEqual(parseHexColor("#0000FF"), [0, 0, 1]);
  assert.deepEqual(parseHexColor("f00"), [1, 0, 0]);
  for (const bad of ["", "#", "not-a-colour", "#12345", null, undefined]) {
    assert.deepEqual(parseHexColor(bad), [0, 0, 0], `${String(bad)} must fall back to black`);
  }
});

test("colour shading keeps channels normalised and lifts dark bases", () => {
  const red: Rgb = [1, 0, 0];
  const shades = [0, 0.25, 0.5, 0.75, 1].map((v) => shadeColor(red, v));
  for (const c of shades) assert.ok(inRange(c), `${c} out of range`);
  // Shading must be monotonic in perceived brightness so faces stay distinct.
  for (let i = 1; i < shades.length; i++) {
    assert.ok(colorLuma(shades[i]) > colorLuma(shades[i - 1]), "surface shading must brighten monotonically");
  }
  // Red keeps its hue: the green/blue channels stay below the red channel.
  for (const c of shades) assert.ok(c[0] > c[1] && c[0] > c[2], "red base must stay reddish");
});

test("black base never collapses to identical pure-black faces", () => {
  const black: Rgb = [0, 0, 0];
  const lumas = [0, 0.3, 0.6, 1].map((v) => colorLuma(shadeColor(black, v)));
  assert.ok(lumas[0] < lumas[1] && lumas[1] < lumas[2] && lumas[2] < lumas[3], "faces must be distinguishable");
  assert.ok(lumas[3] > 0.2, "lit black face needs a visible highlight");
});

// ------------------------------------------------------------- drawing prims

test("color drawing emits RGB fills, leaves hard edges black and hole shadows gray", () => {
  // 3648 (Technic brick with a hole) carries a hole shadow flat plus surfaces.
  const prims = drawingOf("#cc0000", "3648");
  assert.ok(prims.length > 0);
  const filled = prims.filter((p) => p.fill !== null);
  const colored = filled.filter((p) => p.fillRgb);
  assert.ok(colored.length > 0, "surfaces must carry an RGB fill");
  for (const p of colored) {
    assert.ok(inRange(p.fillRgb!), `fillRgb ${p.fillRgb} out of range`);
    assert.ok(p.fillRgb![0] > p.fillRgb![1], "red base must render red");
  }
  // Hole interiors / dark shadows are non-surface flats: never recoloured, so
  // cut-outs keep reading as dark holes rather than part-coloured patches.
  const holes = filled.filter((p) => !p.fillRgb);
  assert.ok(holes.length > 0, "part must expose a hole shadow to verify");
  for (const p of holes) assert.equal(p.fill, 0.12, "hole shadows keep their grayscale tone");
  // Hard edges (stroke 0) stay black, so outlines are never recoloured.
  const edges = prims.filter((p) => p.stroke === 0);
  assert.ok(edges.length > 0);
  for (const p of edges) assert.equal(p.strokeRgb, undefined, "black edges must keep grayscale 0");
  // Soft surface outlines follow their face tone instead of turning gray.
  const outlined = prims.filter((p) => p.fill !== null && p.stroke === p.fill);
  assert.ok(outlined.length > 0);
  for (const p of outlined) assert.ok(p.strokeRgb, "surface outlines follow the face tone");
});

test("different colours produce different RGB fills", () => {
  const red = drawingOf("#e3000b").filter((p) => p.fillRgb);
  const blue = drawingOf("#0055bf").filter((p) => p.fillRgb);
  const black = drawingOf("#000000").filter((p) => p.fillRgb);
  assert.ok(red.length > 0 && blue.length > 0 && black.length > 0);
  // Same surface index must carry a visibly different channel mix.
  const differs = (a: Rgb, b: Rgb) => a.some((v, i) => Math.abs(v - b[i]) > 0.15);
  assert.ok(red.some((p, i) => differs(p.fillRgb!, blue[i].fillRgb!)), "red and blue must not be identical");
  assert.ok(red.some((p, i) => differs(p.fillRgb!, black[i].fillRgb!)), "red and black must not be identical");
  // Black stays neutral and dark while still separating its faces.
  for (const p of black) {
    const [r, g, b] = p.fillRgb!;
    assert.ok(Math.abs(r - g) < 1e-9 && Math.abs(g - b) < 1e-9, "black base must stay neutral gray");
    assert.ok(r < 0.35, `black faces must stay dark, got ${r}`);
  }
  const k = black.map((p) => colorLuma(p.fillRgb!));
  assert.ok(Math.max(...k) - Math.min(...k) > 0.1, "black faces must still be distinguishable");
});

test("invalid colour falls back to black without throwing", () => {
  const bad = drawingOf("nope");
  const good = drawingOf("#000000");
  assert.equal(bad.length, good.length);
  assert.deepEqual(bad.map((p) => p.fillRgb), good.map((p) => p.fillRgb));
});

test("shaded and line styles are unchanged and carry no RGB overrides", () => {
  for (const style of ["shaded", "line"] as const) {
    const prims = paths(drawingPrims("3001", { x: 0, y: 0, w: 30, h: 20 }, 0.2, style, "#ff0000"));
    assert.ok(prims.length > 0);
    for (const p of prims) {
      assert.equal(p.fillRgb, undefined, `${style} must not emit fillRgb`);
      assert.equal(p.strokeRgb, undefined, `${style} must not emit strokeRgb`);
    }
  }
  // The fifth argument is optional: legacy four-argument calls still work.
  const legacy = paths(drawingPrims("3001", { x: 0, y: 0, w: 30, h: 20 }, 0.2, "shaded"));
  const explicit = paths(drawingPrims("3001", { x: 0, y: 0, w: 30, h: 20 }, 0.2, "shaded", "#000000"));
  assert.deepEqual(legacy, explicit);
});

// ---------------------------------------------------------------- label pages

test("labels pick up the selected drawing colour", () => {
  const red = paths(labelPrims(part, withColor("#e3000b"), 42));
  const blue = paths(labelPrims(part, withColor("#0055bf"), 42));
  const redRgb = red.filter((p) => p.fillRgb);
  const blueRgb = blue.filter((p) => p.fillRgb);
  assert.ok(redRgb.length > 0 && blueRgb.length > 0);
  assert.ok(redRgb.every((p) => inRange(p.fillRgb!)), "label fills must be normalised");
  assert.notDeepEqual(redRgb[0].fillRgb, blueRgb[0].fillRgb);
});

test("default colour is white in shaded style and renders distinguishable faces", () => {
  assert.equal(DEFAULT_SETTINGS.drawingColor, "#ffffff");
  assert.equal(DEFAULT_SETTINGS.shadeColor, "#ffffff");
  assert.equal(DEFAULT_SETTINGS.lineColor, "#000000");
  assert.equal(DEFAULT_SETTINGS.style, "shaded");
  const white = paths(labelPrims(part, withColor(DEFAULT_SETTINGS.drawingColor), 42)).filter((p) => p.fillRgb);
  assert.ok(white.length > 0);
  const whiteLumas = white.map((p) => colorLuma(p.fillRgb!));
  assert.ok(Math.min(...whiteLumas) > 0.2, "white must not render as near-black");
  assert.ok(Math.max(...whiteLumas) - Math.min(...whiteLumas) > 0.1, "white faces must be distinguishable");
  assert.ok(white.every((p) => Math.abs(p.fillRgb![0] - p.fillRgb![2]) < 0.1), "white stays neutral");
});

test("black remains readable with shaded faces", () => {
  const black = paths(labelPrims(part, withColor("#000000"), 42)).filter((p) => p.fillRgb);
  assert.ok(black.length > 0);
  const lumas = black.map((p) => colorLuma(p.fillRgb!));
  assert.ok(Math.max(...lumas) > 0.15, "black parts need a highlight so faces stay readable");
  assert.ok(Math.max(...lumas) - Math.min(...lumas) > 0.1, "faces must be distinguishable");
});

test("page building keeps color for sheets and forces monochrome for thermal", () => {
  const items = [{ uid: "a", partId: "3001", qty: 1 }];
  for (const output of ["tape", "avery4150", "a4", "letter", "avery5167", "avery5260"] as const) {
    const all = buildPages(items, { ...withColor("#00852b"), output }).flatMap((p: Page) => paths(p.prims));
    const colored = all.filter((p) => p.fillRgb);
    if (output === "tape" || output === "avery4150") assert.equal(colored.length, 0);
    else assert.ok(colored.length > 0);
    assert.ok(colored.every((p) => inRange(p.fillRgb!)));
  }
});

// ---------------------------------------------------------------------- PDF

async function pdfText(pages: Page[]): Promise<string> {
  return await pagesToPdf(pages).text();
}

test("PDF uses rg/RG operators for colour prims and stays finite", async () => {
  const pages = buildPages([{ uid: "a", partId: "3001", qty: 1 }], withColor("#0055bf"));
  const content = await pdfText(pages);
  assert.match(content, /\brg\b/, "colour fills must use the rgb fill operator");
  assert.match(content, /\bRG\b/, "colour strokes must use the rgb stroke operator");
  assert.ok(!/NaN|Infinity|undefined/.test(content), "PDF must not contain NaN/Infinity/undefined");
  // Colour operands are three numbers, unlike the single-operand gray operator.
  assert.match(content, /-?[\d.]+ -?[\d.]+ -?[\d.]+ rg/);
});

test("PDF keeps grayscale operators for shaded and line styles", async () => {
  for (const style of ["shaded", "line"] as const) {
    const pages = buildPages([{ uid: "a", partId: "3001", qty: 1 }], {
      ...DEFAULT_SETTINGS,
      style,
      drawingColor: "#ff0000",
    });
    const content = await pdfText(pages);
    assert.ok(!/\brg\b/.test(content), `${style} must not emit rgb fills`);
    assert.ok(!/\bRG\b/.test(content), `${style} must not emit rgb strokes`);
    assert.ok(!/NaN|Infinity/.test(content));
  }
});

test("color PDF is deterministic and free of invalid numbers for edge colours", async () => {
  for (const color of ["#000000", "#ffffff", "#7f7f7f", "#e3000b", "invalid"]) {
    const pages = buildPages([{ uid: "a", partId: "3002", qty: 1 }], withColor(color));
    const a = await pdfText(pages);
    const b = await pdfText(pages);
    assert.equal(a, b, `${color} PDF must be deterministic`);
    assert.ok(!/NaN|Infinity|undefined/.test(a), `${color} PDF must be finite`);
  }
});

// ---------------------------------------------------------------- lbx luma

test("rgbLuma matches thermal dithering weights and clamps input", async () => {
  const { rgbLuma } = await import("../src/lib/lbx.ts");
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  assert.ok(near(rgbLuma([0, 0, 0]), 0));
  assert.ok(near(rgbLuma([1, 1, 1]), 255));
  assert.ok(near(rgbLuma([1, 0, 0]), 0.299 * 255));
  assert.ok(near(rgbLuma([0, 0, 1]), 0.114 * 255));
  assert.ok(near(rgbLuma([2, -1, 0]), 0.299 * 255), "channels must clamp to 0..1");
});

test("color faces dither to different ink coverage on thermal tape", async () => {
  const { ditherToInk } = await import("../src/lib/lbx.ts");
  const inkOf = (c: Rgb) => {
    const px = new Uint8Array(16 * 4);
    for (let i = 0; i < px.length; i += 4) px.set([Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255), 255], i);
    ditherToInk(px, 4);
    return Array.from(px).filter((v, i) => i % 4 === 0 && v === 0).length;
  };
  for (const base of [parseHexColor("#000000"), parseHexColor("#e3000b"), parseHexColor("#0055bf")] as Rgb[]) {
    const dark = inkOf(shadeColor(base, 0.2));
    const light = inkOf(shadeColor(base, 1));
    assert.ok(light < dark, `light faces must print fewer dots than dark faces (${light} vs ${dark})`);
    assert.ok(light < 16, "no face may print as a solid black silhouette");
  }
  // Same shade, different hue: monochrome output still separates colours by luma.
  assert.ok(inkOf(shadeColor(parseHexColor("#0055bf"), 0.83)) < inkOf(shadeColor(parseHexColor("#000000"), 0.83)));
});

test("resolve() still returns catalog metadata for color labels", () => {
  const r = resolve({ uid: "a", partId: "3001", qty: 1 });
  assert.equal(r.number, "3001");
  const prims = labelPrims(r, withColor("#f2cd37"), 42);
  assert.ok(prims.length > 0);
});
