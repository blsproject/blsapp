import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRebrickableInventoryCsv } from "../src/lib/inventory-csv.ts";

test("sums quantities per part and keeps colors for review", () => {
  const csv = "Part,Color,Quantity\n3005,2,2\n3005,71,3\n4175,15,40\n";
  const result = parseRebrickableInventoryCsv(csv);
  assert.ok(result);
  assert.equal(result.rowCount, 3);
  assert.equal(result.parts.length, 2);
  const brick = result.parts.find((p) => p.partId === "3005");
  assert.equal(brick?.quantity, 5);
  assert.deepEqual(brick?.colors.map((c) => c.colorId), [2, 71]);
});

test("skips spare rows when the Is Spare column is present", () => {
  const csv = "Part,Color,Quantity,Is Spare\n3005,2,2,False\n3005,71,1,True\n";
  const result = parseRebrickableInventoryCsv(csv);
  assert.ok(result);
  assert.equal(result.spareRowsSkipped, 1);
  assert.equal(result.parts[0].quantity, 2);
  assert.equal(result.parts[0].colors.length, 1);
});

test("reports unreadable rows without dropping the rest", () => {
  const csv = "Part,Color,Quantity\n3005,2,2\n,2,1\n4175,x,1\n";
  const result = parseRebrickableInventoryCsv(csv);
  assert.ok(result);
  assert.deepEqual(result.invalidRows, [3, 4]);
  assert.equal(result.parts.length, 1);
});

test("rejects files without Part, Color and Quantity columns", () => {
  assert.equal(parseRebrickableInventoryCsv("Name,Qty\nfoo,1\n"), null);
  assert.equal(parseRebrickableInventoryCsv(""), null);
});

test("accepts a BOM and CRLF line endings", () => {
  const result = parseRebrickableInventoryCsv("\uFEFFPart,Color,Quantity\r\n3005,2,2\r\n");
  assert.ok(result);
  assert.equal(result.parts[0].partId, "3005");
});
