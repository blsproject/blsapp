import test from "node:test";
import assert from "node:assert/strict";

import {
  RECENTS_KEY,
  addRecent,
  cleanIds,
  readGuestRecents,
  toggleFavorite,
  writeGuestRecents,
} from "../src/lib/parts-prefs.ts";

test("addRecent puts a part first and keeps one copy", () => {
  assert.deepEqual(addRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.deepEqual(addRecent(["a", "b"], "c"), ["c", "a", "b"]);
  assert.deepEqual(addRecent([], "a"), ["a"]);
});

test("addRecent drops the oldest entries past the cap", () => {
  const full = Array.from({ length: 20 }, (_, i) => `p${i}`);
  const next = addRecent(full, "new");
  assert.equal(next.length, 20);
  assert.equal(next[0], "new");
  assert.ok(!next.includes("p19"));
});

test("addRecent re-queue of the newest part leaves the list unchanged", () => {
  assert.deepEqual(addRecent(["a", "b"], "a"), ["a", "b"]);
});

test("toggleFavorite adds to the end and removes on second toggle", () => {
  assert.deepEqual(toggleFavorite(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleFavorite(["a", "b"], "a"), ["b"]);
});

test("toggleFavorite does not grow past the cap", () => {
  const full = Array.from({ length: 3 }, (_, i) => `f${i}`);
  assert.deepEqual(toggleFavorite(full, "x", 3), full);
  assert.deepEqual(toggleFavorite(full, "f1", 3), ["f0", "f2"]);
});

test("cleanIds keeps valid unique ids in order and drops the rest", () => {
  assert.deepEqual(cleanIds(["3001", "3001", "custom-abc", "a b", "", 7, null, "3024"], 20), [
    "3001",
    "custom-abc",
    "3024",
  ]);
  assert.deepEqual(cleanIds("not-an-array", 20), []);
  assert.deepEqual(cleanIds(["a", "b", "c"], 2), ["a", "b"]);
});

test("cleanIds rejects ids over 120 characters and traversal-like text", () => {
  assert.deepEqual(cleanIds(["x".repeat(121), "../x", "ok"], 20), ["ok"]);
});

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
}

test("guest recents round-trip through storage under the versioned key", () => {
  const storage = new MemoryStorage();
  writeGuestRecents(["3001", "3024"], storage);
  assert.equal(storage.getItem(RECENTS_KEY), '["3001","3024"]');
  assert.deepEqual(readGuestRecents(storage), ["3001", "3024"]);
});

test("corrupt or hostile stored recents read as empty or cleaned", () => {
  const storage = new MemoryStorage();
  storage.setItem(RECENTS_KEY, "{not json");
  assert.deepEqual(readGuestRecents(storage), []);
  storage.setItem(RECENTS_KEY, JSON.stringify({ evil: true }));
  assert.deepEqual(readGuestRecents(storage), []);
  storage.setItem(RECENTS_KEY, JSON.stringify(["3001", "<script>"]));
  assert.deepEqual(readGuestRecents(storage), ["3001"]);
});

test("missing storage is tolerated", () => {
  assert.deepEqual(readGuestRecents(undefined), []);
  assert.doesNotThrow(() => writeGuestRecents(["a"], undefined));
});
