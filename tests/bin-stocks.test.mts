import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  STOCKS,
  buildPages,
  effectiveLabelSize,
  isThermalOutput,
  type QueueItem,
  type Settings,
} from "../src/lib/label.ts";

const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;
const item = (qty: number): QueueItem => ({ uid: "a", partId: "3001", qty });
const withOutput = (o: Settings["output"]): Settings => ({
  ...DEFAULT_SETTINGS,
  brandLabel: false,
  output: o,
});

test("storage bin stocks have the documented sizes and are roll stock", () => {
  // Akro-Mils holder takes up to 4 × 2 in; Sortimo BOXX label is 85 × 38 mm.
  assert.ok(near(STOCKS.akro2x4.w, 101.6) && near(STOCKS.akro2x4.h, 50.8));
  assert.ok(near(STOCKS.sortimo85x38.w, 85) && near(STOCKS.sortimo85x38.h, 38));
  assert.equal(STOCKS.akro2x4.roll, true);
  assert.equal(STOCKS.sortimo85x38.roll, true);
});

test("bin stocks are single-ink thermal outputs like the 4150 roll", () => {
  assert.equal(isThermalOutput("akro2x4"), true);
  assert.equal(isThermalOutput("sortimo85x38"), true);
  assert.equal(isThermalOutput("avery4150"), true);
  assert.equal(isThermalOutput("avery5167"), false);
});

test("bin stocks emit one label-sized page per copy", () => {
  for (const id of ["akro2x4", "sortimo85x38"] as const) {
    const stock = STOCKS[id];
    const pages = buildPages([item(3)], withOutput(id));
    assert.equal(pages.length, 3, `${id}: one page per copy`);
    for (const p of pages) {
      assert.ok(near(p.w, stock.w) && near(p.h, stock.h), `${id}: page is the label size`);
    }
    assert.deepEqual(effectiveLabelSize(withOutput(id)), { w: stock.w, h: stock.h });
  }
});
