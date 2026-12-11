import test from "node:test";
import assert from "node:assert/strict";

import {
  RECENT_COLORS_MAX,
  parseRecent,
  pushRecent,
} from "../src/lib/lego-colors.ts";

test("pushRecent puts the newest colour first and de-duplicates case-insensitively", () => {
  assert.deepEqual(pushRecent(["#aaaaaa", "#bbbbbb"], "#BBBBBB"), ["#bbbbbb", "#aaaaaa"]);
});

test("pushRecent caps the list at the maximum", () => {
  const full = Array.from({ length: RECENT_COLORS_MAX }, (_, i) => `#00000${i}`);
  const next = pushRecent(full, "#ffffff");
  assert.equal(next.length, RECENT_COLORS_MAX);
  assert.equal(next[0], "#ffffff");
  assert.ok(!next.includes(full[RECENT_COLORS_MAX - 1]));
});

test("parseRecent tolerates missing, corrupt and non-array storage", () => {
  assert.deepEqual(parseRecent(null), []);
  assert.deepEqual(parseRecent("{not json"), []);
  assert.deepEqual(parseRecent(JSON.stringify({ hex: "#000000" })), []);
});

test("parseRecent keeps only valid six-digit hex strings and normalises them", () => {
  const raw = JSON.stringify(["#ABCDEF", "red", 42, "#12345", "#0055BF"]);
  assert.deepEqual(parseRecent(raw), ["#abcdef", "#0055bf"]);
});

test("parseRecent trims stored lists to the maximum", () => {
  const raw = JSON.stringify(Array.from({ length: 20 }, (_, i) => `#0000${(i % 10).toString(16)}0`));
  assert.equal(parseRecent(raw).length, RECENT_COLORS_MAX);
});
