import assert from "node:assert/strict";
import { test } from "node:test";

import { expandSearchToken } from "../src/lib/search-synonyms.ts";

test("tire and tyre are interchangeable", () => {
  assert.deepEqual(expandSearchToken("tire"), ["tire", "tyre"]);
  assert.deepEqual(expandSearchToken("tyre"), ["tyre", "tire"]);
});

test("windshield and windscreen are interchangeable", () => {
  assert.deepEqual(expandSearchToken("windshield"), ["windshield", "windscreen"]);
  assert.deepEqual(expandSearchToken("windscreen"), ["windscreen", "windshield"]);
});

test("unmapped tokens pass through unchanged", () => {
  assert.deepEqual(expandSearchToken("brick"), ["brick"]);
});

test("added batch maps both ways where symmetric", () => {
  assert.deepEqual(expandSearchToken("cog"), ["cog", "gear"]);
  assert.deepEqual(expandSearchToken("gear"), ["gear", "cog"]);
  assert.deepEqual(expandSearchToken("mudguard"), ["mudguard", "fender"]);
  assert.deepEqual(expandSearchToken("fender"), ["fender", "mudguard"]);
  assert.deepEqual(expandSearchToken("colour"), ["colour", "color"]);
  assert.deepEqual(expandSearchToken("color"), ["color", "colour"]);
  assert.deepEqual(expandSearchToken("grey"), ["grey", "gray"]);
  assert.deepEqual(expandSearchToken("gray"), ["gray", "grey"]);
  assert.deepEqual(expandSearchToken("flashlight"), ["flashlight", "torch"]);
  assert.deepEqual(expandSearchToken("torch"), ["torch", "flashlight"]);
});

test("lamp maps to light one way only", () => {
  assert.deepEqual(expandSearchToken("lamp"), ["lamp", "light"]);
  assert.deepEqual(expandSearchToken("light"), ["light"]);
});
