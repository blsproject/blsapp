import test from "node:test";
import assert from "node:assert/strict";
import { resolveStarterIds, STARTER_CATEGORY, BUILT_IN_PART_IDS } from "../src/lib/starter.ts";

test("free-tier candidates cover the built-in local library exactly", () => {
  assert.deepEqual(BUILT_IN_PART_IDS, PARTS.map((part) => part.id));
  assert.equal(new Set(BUILT_IN_PART_IDS).size, 178);
});

import { PARTS } from "../src/lib/parts.ts";

test("plain ids win; missing ids fall back to the first b/a/c/d variant", () => {
  const catalog = new Set(["3001", "3068a", "3068b", "4073c", "9999"]);
  const ids = resolveStarterIds(["3001", "3068", "4073", "1234"], (id) => catalog.has(id));
  assert.deepEqual([...ids].sort(), ["3001", "3068b", "4073c"]);
});

test("an LDraw-moved id resolves to its move target", () => {
  const catalog = new Set(["6141", "4073c"]);
  assert.deepEqual([...resolveStarterIds(["4073"], (id) => catalog.has(id))], ["6141"]);
});

test("a plain id present keeps its variants out", () => {
  const catalog = new Set(["3068", "3068b"]);
  assert.deepEqual([...resolveStarterIds(["3068"], (id) => catalog.has(id))], ["3068"]);
});

test("sentinel cannot collide with a readable category name", () => {
  assert.notEqual(STARTER_CATEGORY, "All");
  assert.match(STARTER_CATEGORY, /^__/);
});
