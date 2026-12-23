import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, labelPrims, type PartColorSpec, type Prim, type Resolved, type Settings } from "../src/lib/label.ts";
import { parseBackup } from "../src/lib/backup.ts";

const part = { partId: "3001", name: "Brick 2×4", number: "3001" };
/** A label carrying its own Part Color, built from the Part Color fields of a settings object. */
const withLabelColor = (r: Resolved, s: Settings): { r: Resolved; s: Settings } => {
  if (!s.showPartColor) return { r, s };
  const partColor: PartColorSpec = {
    color: s.partColor,
    name: s.partColorName,
    customName: s.partColorCustomName ?? "",
    swatch: s.partColorSwatch ?? false,
    swatchShape: s.partColorSwatchShape ?? "square",
    bold: s.partColorBold ?? false,
    underline: s.partColorUnderline ?? false,
  };
  return { r: { ...r, partColor }, s: { ...s, showPartColor: false } };
};
const labelPartPrims = (r: Resolved, s: Settings, length: number, dx = 0, dy = 0) => {
  const next = withLabelColor(r, s);
  return labelPrims(next.r, next.s, length, dx, dy);
};
const texts = (prims: Prim[]) => prims.filter((p): p is Extract<Prim, { t: "text" }> => p.t === "text");
const paths = (prims: Prim[]) => prims.filter((p): p is Extract<Prim, { t: "path" }> => p.t === "path");
const bareLabel = { ...DEFAULT_SETTINGS, output: "a4" as const, showDrawing: false, showName: false, showSize: false };

test("Part Color is per label: each label prints its own color, and unset labels print none", () => {
  const red: PartColorSpec = { color: "#c91a09", name: "Red", customName: "", swatch: false, swatchShape: "square", bold: false, underline: false };
  const blue: PartColorSpec = { color: "#0055bf", name: "Blue", customName: "", swatch: false, swatchShape: "square", bold: false, underline: false };
  const base = { ...bareLabel, showPartColor: false };
  const redPrims = labelPrims({ ...part, partColor: red }, base, 42);
  const bluePrims = labelPrims({ ...part, partColor: blue }, base, 42);
  const nonePrims = labelPrims({ ...part }, base, 42);
  assert.ok(texts(redPrims).some((p) => p.text === "Red"));
  assert.ok(!texts(redPrims).some((p) => p.text === "Blue"));
  assert.ok(texts(bluePrims).some((p) => p.text === "Blue"));
  assert.ok(!texts(bluePrims).some((p) => p.text === "Red"));
  assert.ok(!texts(nonePrims).some((p) => p.text === "Red" || p.text === "Blue"));
});

test("Part Color is off and unselected by default", () => {
  assert.equal(DEFAULT_SETTINGS.showPartColor, false);
  assert.equal(DEFAULT_SETTINGS.partColor, "");
  assert.equal(DEFAULT_SETTINGS.partColorSwatch, false);
});

test("selected Part Color name follows the number in matching size and selected ink", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel, showPartColor: true, partColor: "#0055bf", partColorName: "Bright Blue",
  }, 42);
  const number = texts(prims).find((p) => p.text === "3001");
  const color = texts(prims).find((p) => p.text === "Bright Blue");
  assert.ok(number && color);
  assert.ok(color.x > number.x);
  assert.equal(color.size, number.size);
  assert.deepEqual(color.rgb, [0, 85 / 255, 191 / 255]);
});

test("custom Part Color text supports an override, bold and underline independently of swatch", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel,
    showPartColor: true,
    partColor: "#c91a09",
    partColorName: "Bright Red",
    partColorCustomName: "Red",
    partColorBold: true,
    partColorUnderline: true,
  }, 42);
  const customText = texts(prims).find((p) => p.text === "Red");
  assert.ok(customText);
  assert.equal(customText.bold, true);
  assert.deepEqual(customText.rgb, [201 / 255, 26 / 255, 9 / 255]);
  const underline = paths(prims).find((p) => p.fillRgb && p.pts.length === 4 && p.pts[0][1] > customText.y);
  assert.ok(underline);
});

test("Part Color swatch follows the number, reserves row width and uses selected color", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel, showPartColor: true, partColor: "#c91a09", partColorName: "Bright Red", partColorSwatch: true,
  }, 42);
  assert.equal(texts(prims).some((p) => p.text === "Bright Red"), false);
  const number = texts(prims).find((p) => p.text === "3001");
  const swatch = paths(prims).find((p) => p.fillRgb);
  assert.ok(number && swatch);
  assert.deepEqual(swatch.fillRgb, [201 / 255, 26 / 255, 9 / 255]);
  assert.ok(Math.min(...swatch.pts.map(([x]) => x)) > number.x);
});

test("Part Color swatch supports square, circle, and wide rectangle shapes", () => {
  const renderSwatch = (partColorSwatchShape: "square" | "circle" | "rectangle") =>
    paths(labelPartPrims(part, {
      ...bareLabel, showPartColor: true, partColor: "#c91a09", partColorSwatch: true, partColorSwatchShape,
    }, 42)).find((p) => p.fillRgb);
  const square = renderSwatch("square");
  const circle = renderSwatch("circle");
  const rectangle = renderSwatch("rectangle");
  assert.ok(square && circle && rectangle);
  const bounds = (p: Extract<Prim, { t: "path" }>) => ({
    width: Math.max(...p.pts.map(([x]) => x)) - Math.min(...p.pts.map(([x]) => x)),
    height: Math.max(...p.pts.map(([, y]) => y)) - Math.min(...p.pts.map(([, y]) => y)),
  });
  assert.equal(square.pts.length, 4);
  assert.equal(circle.pts.length, 32);
  assert.ok(Math.abs(bounds(square).width - bounds(square).height) < 0.001);
  assert.ok(bounds(rectangle).width > bounds(square).width * 2.9);
  assert.ok(bounds(rectangle).width > bounds(rectangle).height * 4);
});

test("Part Color remains hidden until selected and when Part Number is hidden", () => {
  const unset = labelPartPrims(part, { ...bareLabel, showPartColor: true }, 42);
  assert.deepEqual(texts(unset).map((p) => p.text), ["3001"]);
  const noNumber = labelPartPrims(part, {
    ...bareLabel, showNumber: false, showPartColor: true, partColor: "#0055bf", partColorName: "Bright Blue",
  }, 42);
  assert.equal(texts(noNumber).some((p) => p.text === "Bright Blue"), false);
});

test("thermal Part Color uses monochrome luminance for both text and swatch", () => {
  const settings = {
    ...DEFAULT_SETTINGS, output: "tape" as const, showDrawing: false, showName: false, showSize: false,
    showPartColor: true, partColor: "#0055bf", partColorName: "Bright Blue",
  };
  const prims = labelPartPrims(part, settings, 42);
  const color = texts(prims).find((p) => p.text === "Bright Blue");
  assert.ok(color);
  assert.equal(color.rgb, undefined);
  assert.equal(color.gray, 0.299 * 0 + 0.587 * (85 / 255) + 0.114 * (191 / 255));
  const swatchPrims = labelPartPrims(part, { ...settings, partColorSwatch: true }, 42);
  const swatch = paths(swatchPrims).find((p) => p.pts.length === 4);
  assert.ok(swatch);
  assert.equal(swatch.fillRgb, undefined);
  assert.equal(swatch.fill, color.gray);
});

test("Part Color setting independently round-trips through backup validation", () => {
  const result = parseBackup(JSON.stringify({
    format: "brick-label-studio", version: 1, createdAt: "2025-01-01T00:00:00.000Z",
    settings: { showPartColor: true, partColor: "#0055bf", partColorName: "Bright Blue", partColorCustomName: "Ocean", partColorSwatch: true, partColorSwatchShape: "rectangle", partColorBold: true, partColorUnderline: true },
    queue: [],
  }));
  assert.equal(result.settings.showPartColor, true);
  assert.equal(result.settings.partColorName, "Bright Blue");
  assert.equal(result.settings.partColorSwatch, true);
  assert.equal(result.settings.partColorSwatchShape, "rectangle");
  assert.equal(result.settings.partColorCustomName, "Ocean");
  assert.equal(result.settings.partColorBold, true);
  assert.equal(result.settings.partColorUnderline, true);
  assert.throws(() => parseBackup(JSON.stringify({
    format: "brick-label-studio", version: 1, createdAt: "2025-01-01T00:00:00.000Z",
    settings: { partColor: "red" }, queue: [],
  })));
});

test("Label Color defaults to white and does not add a colored background", () => {
  assert.equal(DEFAULT_SETTINGS.labelColor, "white");
  const prims = labelPartPrims(part, { ...bareLabel, partColor: "#0055bf" }, 42);
  assert.equal(paths(prims).some((p) => p.fillRgb), false);
});

test("Part Color label background fills full label and remains behind content", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel, labelColor: "partColor", labelBackgroundColor: "#0055bf", partColor: "#c91a09",
  }, 42, 10, 20);
  const background = paths(prims)[0];
  assert.deepEqual(background.fillRgb, [0, 85 / 255, 191 / 255]);
  assert.deepEqual(background.pts, [[10, 20], [52, 20], [52, 32], [10, 32]]);
  assert.equal(texts(prims).some((p) => p.text === "3001"), true);
  assert.ok(prims.indexOf(background) < prims.findIndex((p) => p.t === "text"));
});

test("Label background color is independent from Part Color label text and swatch", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel,
    labelColor: "partColor",
    labelBackgroundColor: "#0055bf",
    showPartColor: true,
    partColor: "#c91a09",
    partColorName: "Bright Red",
  }, 42);
  const background = paths(prims).find((p) => p.fillRgb);
  assert.ok(background);
  assert.deepEqual(background.fillRgb, [0, 85 / 255, 191 / 255]);
  assert.deepEqual(texts(prims).find((p) => p.text === "Bright Red")?.rgb, [201 / 255, 26 / 255, 9 / 255]);

  const swatchPrims = labelPartPrims(part, {
    ...bareLabel,
    labelColor: "partColor",
    labelBackgroundColor: "#0055bf",
    showPartColor: true,
    partColor: "#c91a09",
    partColorName: "Bright Red",
    partColorSwatch: true,
  }, 42);
  const swatch = paths(swatchPrims).find((p) => p.fillRgb && p !== paths(swatchPrims)[0]);
  assert.deepEqual(swatch?.fillRgb, [201 / 255, 26 / 255, 9 / 255]);
});

test("transparent Label Color leaves the background unprinted", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel, labelColor: "transparent", partColor: "#0055bf",
  }, 42, 10, 20);
  assert.equal(paths(prims).some((p) => p.fillRgb), false);
});

test("thermal output ignores imported Part Color label background mode", () => {
  const prims = labelPartPrims(part, {
    ...bareLabel, output: "tape", labelColor: "partColor", partColor: "#0055bf",
  }, 42);
  assert.equal(paths(prims).some((p) => p.fillRgb), false);
});

test("Label Color mode round-trips through backup validation and rejects unknown modes", () => {
  const result = parseBackup(JSON.stringify({
    format: "brick-label-studio", version: 1, createdAt: "2025-01-01T00:00:00.000Z",
    settings: { labelColor: "transparent", labelBackgroundColor: "#f2cd37", partColor: "#0055bf" }, queue: [],
  }));
  assert.equal(result.settings.labelColor, "transparent");
  assert.equal(result.settings.labelBackgroundColor, "#f2cd37");
  assert.equal(result.settings.partColor, "#0055bf");
  assert.equal(parseBackup(JSON.stringify({
    format: "brick-label-studio", version: 1, createdAt: "2025-01-01T00:00:00.000Z",
    settings: {}, queue: [],
  })).settings.labelColor, "white");
  assert.throws(() => parseBackup(JSON.stringify({
    format: "brick-label-studio", version: 1, createdAt: "2025-01-01T00:00:00.000Z",
    settings: { labelColor: "catalogColor" }, queue: [],
  })));
});
