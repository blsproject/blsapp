import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  MAX_TAPE_STRIP,
  STOCKS,
  TAPE_GAP,
  buildPages,
  composeTapePages,
  effectiveLabelSize,
  labelPrims,
  resolve,
  settingsForOutput,
  type Page,
  type Prim,
  type QueueItem,
  type Settings,
} from "../src/lib/label.ts";

const IN = 25.4;
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

const item = (qty: number, partId = "3001", uid = "a"): QueueItem => ({ uid, partId, qty });
const withOutput = (o: Settings["output"], extra: Partial<Settings> = {}): Settings => ({
  ...DEFAULT_SETTINGS,
  brandLabel: false,
  showDrawing: false,
  border: false,
  ...extra,
  output: o,
});

/** Path primitives only (borders / cut guides / drawings). */
const paths = (p: Page) => p.prims.filter((x): x is Extract<Prim, { t: "path" }> => x.t === "path");

/** Every primitive must sit inside its own label box, with >= 1 mm inner margin. */
function assertInsideBox(prims: Prim[], x: number, y: number, w: number, h: number, minInset = 1) {
  const eps = 0.02; // Helvetica ascent/descent slack in the text baseline model
  for (const p of prims) {
    const xs = p.t === "text" ? [p.x, p.x + p.size * 0.9] : p.pts.map(([px]) => px);
    const ys = p.t === "text" ? [p.y - p.size * 0.75, p.y + p.size * 0.25] : p.pts.map(([, py]) => py);
    assert.ok(Math.min(...xs) >= x + minInset - eps, `content left ${Math.min(...xs)} < ${x + minInset}`);
    assert.ok(Math.max(...xs) <= x + w - minInset + eps, `content right ${Math.max(...xs)} > ${x + w - minInset}`);
    assert.ok(Math.min(...ys) >= y + minInset - eps, `content top ${Math.min(...ys)} < ${y + minInset}`);
    assert.ok(Math.max(...ys) <= y + h - minInset + eps, `content bottom ${Math.max(...ys)} > ${y + h - minInset}`);
  }
}

// ------------------------------------------------------------------ stock spec

test("5167 stock matches Avery's own template grid", () => {
  const s = STOCKS.avery5167;
  assert.equal(s.w, 44.45); // 1.75in
  assert.equal(s.h, 12.7); // 0.5in
  assert.equal(s.cols, 4);
  assert.equal(s.rows, 20);
  assert.ok(near(s.x0!, 0.3 * IN));
  assert.ok(near(s.y0!, 0.5 * IN));
  assert.ok(near(s.dx!, 2.05 * IN)); // 2.05in pitch: 1.75in label + 0.3in gap
  assert.ok(near(s.dy!, 0.5 * IN));
  // Symmetric gutter on US Letter (this is what disambiguates 0.3in vs 0.28125in).
  const gutter = 215.9 - (2 * s.x0! + s.cols! * s.w);
  assert.ok(near(gutter, (s.cols! - 1) * (s.dx! - s.w), 1e-9));
  assert.ok(near(gutter, 3 * 7.62, 1e-9));
  assert.ok(near(279.4 - (2 * s.y0! + s.rows! * s.h), 0, 1e-9));
});

test("5260 stock matches Avery's own template grid", () => {
  const s = STOCKS.avery5260;
  assert.equal(s.w, 66.675); // 2.625in
  assert.equal(s.h, 25.4);
  assert.equal(s.cols, 3);
  assert.equal(s.rows, 10);
  assert.ok(near(s.x0!, 0.1875 * IN));
  assert.ok(near(s.y0!, 0.5 * IN));
  assert.ok(near(s.dx!, 2.75 * IN));
  assert.ok(near(s.dy!, 1 * IN));
  assert.ok(near(215.9 - (2 * s.x0! + s.cols! * s.w), 2 * (s.dx! - s.w), 1e-9));
  assert.ok(near(279.4 - (2 * s.y0! + s.rows! * s.h), 0, 1e-9));
});

test("4150 roll dimensions are 88.9 x 28.575 mm and single-label pages", () => {
  const s = STOCKS.avery4150;
  assert.ok(near(s.w, 88.9, 1e-3));
  assert.ok(near(s.h, 28.575, 1e-3));
  assert.equal(s.roll, true);
});

// ------------------------------------------------------------- sheet pagination

test("5167 fills 80 precut positions per US Letter page, in order", () => {
  const s = withOutput("avery5167");
  const queue = [item(81, "3001", "a"), item(3, "3002", "b")];
  const pages = buildPages(queue, s);
  assert.equal(pages.length, 2);
  for (const p of pages) {
    assert.equal(p.w, 215.9);
    assert.equal(p.h, 279.4);
  }
  assert.equal(paths(pages[0]).length, 0, "precut sheets must not draw cut guides");
  assert.equal(paths(pages[1]).length, 0);

  const stock = STOCKS.avery5167;
  const local = labelPrims(resolve(item(1, "3001")), settingsForOutput(s), stock.w);
  const s0 = settingsForOutput(s);
  const expect = local.map((p) =>
    p.t === "text" ? { ...p, x: p.x + stock.x0!, y: p.y + stock.y0! } : p,
  );
  const firstOfPage = local.map((p) => p.t);
  assert.deepEqual(
    pages[0].prims.slice(0, local.length).map((p) => p.t),
    firstOfPage,
    "first label of the sheet starts at the top-left position",
  );
  // label 0 sits at the stock origin
  assert.deepEqual(pages[0].prims.slice(0, local.length), expect);
  // 81st label opens page 2 at the origin again
  assert.deepEqual(pages[1].prims.slice(0, local.length), expect);
  // 84th label (item b, index 3) is row 0 col 3 of page 2
  const idx = 3 + 80;
  const lastLocal = labelPrims(resolve(item(1, "3002")), s0, stock.w);
  const offsetX = stock.x0! + 3 * stock.dx!;
  const expected = lastLocal.map((p) =>
    p.t === "text" ? { ...p, x: p.x + offsetX, y: p.y + stock.y0! } : p,
  );
  const start = idx - 80;
  assert.deepEqual(
    pages[1].prims.slice(start * local.length, (start + 1) * local.length),
    expected,
  );
});

test("5260 paginates 30 per sheet and keeps content inside each label", () => {
  const s = withOutput("avery5260", { showDrawing: true });
  const pages = buildPages([item(31)], s);
  assert.equal(pages.length, 2);
  assert.equal(paths(pages[0]).filter((p) => p.dash).length, 0, "no dashed cut guides");

  const stock = STOCKS.avery5260;
  // 30 label clusters of text on page 1: check row 0 col 2 and row 9 (last row)
  const local = labelPrims(resolve(item(1, "3001")), settingsForOutput(s), stock.w);
  const n = local.length;
  const col2 = pages[0].prims.slice(2 * n, 3 * n);
  assertInsideBox(
    col2.filter((p) => p.t === "text"),
    stock.x0! + 2 * stock.dx!,
    stock.y0!,
    stock.w,
    stock.h,
    0.9,
  );
  const lastRow = pages[0].prims.slice(27 * n, 28 * n);
  assertInsideBox(
    lastRow.filter((p) => p.t === "text"),
    stock.x0!,
    stock.y0! + 9 * stock.dy!,
    stock.w,
    stock.h,
    0.9,
  );
});

test("5167 keeps drawings and text inside the 44.45 x 12.7 mm box", () => {
  const s = withOutput("avery5167", {
    showDrawing: true,
    border: true,
    elementSizes: { name: "large", size: "large", number: "large", drawing: "large" },
  });
  const stock = STOCKS.avery5167;
  const pages = buildPages([item(1)], s);
  assert.equal(pages.length, 1);
  assertInsideBox(pages[0].prims, stock.x0!, stock.y0!, stock.w, stock.h, 0.99);
});

test("choosing a stock never mutates tape or length settings", () => {
  const base = withOutput("avery5167", { tape: 24, lengthMode: "auto", length: 60 });
  const local = settingsForOutput(base);
  assert.equal(local.tape, STOCKS.avery5167.h);
  assert.equal(local.length, STOCKS.avery5167.w);
  assert.equal(local.lengthMode, "fixed");
  // the caller's settings object is untouched, so switching back restores tape
  assert.equal(base.tape, 24);
  assert.equal(base.length, 60);
  assert.equal(settingsForOutput({ ...base, output: "tape" }).tape, 24);
  assert.equal(settingsForOutput({ ...base, output: "letter" }).length, 60);
});

test("effectiveLabelSize reports the stock box for Avery and media for sheets", () => {
  assert.deepEqual(effectiveLabelSize(withOutput("avery5167")), { w: 44.45, h: 12.7 });
  assert.deepEqual(effectiveLabelSize(withOutput("avery4150")), { w: 88.9, h: 28.575 });
  assert.deepEqual(effectiveLabelSize(withOutput("letter")), { w: 215.9, h: 279.4 });
  assert.deepEqual(effectiveLabelSize(withOutput("tape", { tape: 18, length: 55 })), { w: 55, h: 18 });
});

// ------------------------------------------------------------------ 4150 roll

test("4150 emits one 88.9 x 28.575 page per copy and never concatenates", () => {
  const s = withOutput("avery4150", { tapeLayout: "continuous", tape: 24, length: 100 });
  const pages = buildPages([item(4)], s);
  assert.equal(pages.length, 4);
  for (const p of pages) {
    assert.ok(near(p.w, 88.9, 1e-3));
    assert.ok(near(p.h, 28.575, 1e-3));
  }
  assertInsideBox(pages[0].prims, 0, 0, 88.9, 28.575, 0.99);
});

// ------------------------------------------------------------------ tape modes

test("separate tape layout is unchanged: one page per copy at user length", () => {
  const s = withOutput("tape", { tape: 12, lengthMode: "fixed", length: 42 });
  const pages = buildPages([item(3)], s);
  assert.equal(pages.length, 3);
  for (const p of pages) {
    assert.equal(p.w, 42);
    assert.equal(p.h, 12);
  }
});

test("continuous tape concatenates exact lengths with a 3 mm gap", () => {
  const s = withOutput("tape", { tape: 12, lengthMode: "fixed", length: 40, tapeLayout: "continuous" });
  const separate = buildPages([item(2, "3001", "a"), item(1, "3002", "b")], { ...s, tapeLayout: "separate" });
  const strip = buildPages([item(2, "3001", "a"), item(1, "3002", "b")], s);
  assert.equal(strip.length, 1);
  const page = strip[0];
  assert.equal(page.h, 12);
  assert.ok(near(page.w, 40 * 3 + TAPE_GAP * 2));
  assert.equal(page.prims.length, separate.reduce((n, p) => n + p.prims.length, 0), "quantities preserved");

  // every label's primitives are shifted by its cumulative offset
  let cursor = 0;
  let at = 0;
  for (const p of separate) {
    const got = page.prims.slice(at, at + p.prims.length);
    for (let i = 0; i < p.prims.length; i++) {
      const a = p.prims[i];
      const b = got[i];
      assert.equal(a.t, b.t);
      if (a.t === "text" && b.t === "text") {
        assert.ok(near(b.x, a.x + cursor));
        assert.ok(near(b.y, a.y));
      } else if (a.t === "path" && b.t === "path") {
        a.pts.forEach(([x, y], k) => {
          assert.ok(near(b.pts[k][0], x + cursor));
          assert.ok(near(b.pts[k][1], y));
        });
      }
    }
    at += p.prims.length;
    cursor += p.w + TAPE_GAP;
  }
});

test("continuous tape with mixed auto lengths sums real label widths", () => {
  const s = withOutput("tape", { tape: 18, lengthMode: "auto", tapeLayout: "continuous" });
  const items = [item(1, "3001", "a"), item(1, "3002", "b"), item(1, "3003", "c")];
  const separate = buildPages(items, { ...s, tapeLayout: "separate" });
  const [strip] = buildPages(items, s);
  const expected = separate.reduce((n, p) => n + p.w, 0) + TAPE_GAP * (separate.length - 1);
  assert.ok(near(strip.w, expected));
  assert.ok(near(strip.h, 18));
});

test("composeTapePages rejects an over-long strip instead of truncating", () => {
  const page: Page = { w: 500, h: 12, prims: [] };
  assert.throws(() => composeTapePages([page, page, page]), /over the 1000 mm limit/);

  const s = withOutput("tape", { tape: 12, length: 60, tapeLayout: "continuous" });
  assert.throws(() => buildPages([item(20)], s), /Continuous tape strip would be 1257 mm/);
  assert.ok(MAX_TAPE_STRIP === 1000);
});

test("composeTapePages adds no border or cut guides of its own", () => {
  const prims: Prim[] = [{ t: "text", x: 2, y: 8, size: 4, bold: true, text: "x", gray: 0 }];
  const [out] = composeTapePages([
    { w: 30, h: 12, prims },
    { w: 30, h: 12, prims },
  ]);
  assert.equal(out.prims.length, 2);
  assert.equal(out.prims.filter((p) => p.t === "path").length, 0);
});
