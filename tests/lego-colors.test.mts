import test from "node:test";
import assert from "node:assert/strict";

import {
  LEGO_COLORS_ENDPOINT,
  fetchLegoPalette,
  filterPalette,
  parseLegoColors,
  resetLegoPaletteCache,
  toPaletteGroups,
  type PaletteGroup,
} from "../src/lib/lego-colors.ts";

const payload = {
  colors: [
    { id: 1, name: "White", hex: "#FFFFFF", transparent: false },
    { id: 0, name: "Black", hex: "#05131d", transparent: false },
    { id: 2, name: "Trans-Clear", hex: "#fcfcfc", transparent: true },
    { id: 3, name: "Trans-Red", hex: "#c91a09", transparent: true },
    { id: 4, name: "Dark Blue", hex: "#0a3463", transparent: false },
    { id: 4, name: "Dup", hex: "#000000", transparent: false },
    { id: 5, name: "", hex: "#123456", transparent: false },
    { id: 6, name: "Bad Hex", hex: "red", transparent: false },
    "junk",
  ],
};

function fakeFetch(body: unknown, init: { ok?: boolean; status?: number } = {}) {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(String(url));
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      json: async () => body,
    };
  }) as unknown as typeof fetch;
  return { impl, calls };
}

test("parseLegoColors drops malformed, duplicate and invalid entries", () => {
  const colors = parseLegoColors(payload);
  assert.deepEqual(
    colors.map((c) => c.id),
    [1, 0, 2, 3, 4],
  );
  assert.equal(colors[0].hex, "#ffffff");
});

test("parseLegoColors throws when nothing usable remains", () => {
  assert.throws(() => parseLegoColors({ colors: [] }));
  assert.throws(() => parseLegoColors({}));
  assert.throws(() => parseLegoColors(null));
});

test("toPaletteGroups suffixes transparent display names and sorts them", () => {
  const groups = toPaletteGroups(parseLegoColors(payload));
  assert.equal(groups.length, 1);
  const names = groups[0].colors.map((c) => c.name);
  assert.deepEqual(names, ["Black", "Dark Blue", "Trans-Clear (Transparent)", "Trans-Red (Transparent)", "White"]);
});

test("filterPalette applies QR darkness rule and text query", () => {
  const groups = toPaletteGroups(parseLegoColors(payload));

  const qr = filterPalette(groups, "", true).flatMap((g) => g.colors.map((c) => c.name));
  assert.ok(!qr.includes("White"));
  assert.ok(!qr.includes("Trans-Clear (Transparent)"));
  assert.ok(qr.includes("Black"));
  assert.ok(qr.includes("Dark Blue"));

  const byName = filterPalette(groups, "trans", false).flatMap((g) => g.colors);
  assert.equal(byName.length, 2);

  const byHex = filterPalette(groups, "#0A3463", false).flatMap((g) => g.colors);
  assert.deepEqual(
    byHex.map((c) => c.name),
    ["Dark Blue"],
  );

  assert.deepEqual(filterPalette(groups, "zzz", false), []);
});

test("filterPalette drops groups left empty", () => {
  const groups: PaletteGroup[] = [
    { group: "Light", colors: [{ name: "White", hex: "#ffffff" }] },
    { group: "Dark", colors: [{ name: "Black", hex: "#000000" }] },
  ];
  const out = filterPalette(groups, "", true);
  assert.deepEqual(
    out.map((g) => g.group),
    ["Dark"],
  );
});

test("fetchLegoPalette requests the endpoint once and caches the result", async () => {
  resetLegoPaletteCache();
  const { impl, calls } = fakeFetch(payload);
  const [a, b] = await Promise.all([fetchLegoPalette(impl), fetchLegoPalette(impl)]);
  const c = await fetchLegoPalette(impl);
  assert.deepEqual(calls, [LEGO_COLORS_ENDPOINT]);
  assert.ok(a && b && c);
  assert.equal(a, b);
  assert.equal(a, c);
  resetLegoPaletteCache();
});

test("fetchLegoPalette resolves null on HTTP failure and retries later", async () => {
  resetLegoPaletteCache();
  const bad = fakeFetch({}, { ok: false, status: 500 });
  assert.equal(await fetchLegoPalette(bad.impl), null);

  const good = fakeFetch(payload);
  const retry = await fetchLegoPalette(good.impl);
  assert.equal(good.calls.length, 1);
  assert.ok(retry);
  resetLegoPaletteCache();
});

test("fetchLegoPalette resolves null on network error", async () => {
  resetLegoPaletteCache();
  const impl = (async () => {
    throw new TypeError("network");
  }) as unknown as typeof fetch;
  assert.equal(await fetchLegoPalette(impl), null);
  resetLegoPaletteCache();
});
