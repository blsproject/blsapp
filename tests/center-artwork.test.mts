import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  STOCK_IDS,
  STOCKS,
  TAPES,
  labelLength,
  labelPrims,
  resolve,
  settingsForOutput,
  type Prim,
  type Settings,
} from "../src/lib/label.ts";

type BorderStyle = Settings["borderStyle"];

const brick = resolve({ uid: "a", partId: "3001", qty: 1 });
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** Settings with the new flag, tolerant of the field not being typed yet. */
type CenterSettings = Partial<Settings> & { centerArtwork?: boolean };
const centered = (extra: CenterSettings = {}): Settings =>
  ({
    ...DEFAULT_SETTINGS,
    showDrawing: true,
    border: false,
    showQr: false,
    centerArtwork: true,
    ...extra,
  }) as Settings;

type PathPrim = Extract<Prim, { t: "path" }>;
const paths = (prims: Prim[]) => prims.filter((p): p is PathPrim => p.t === "path");
/** The border primitives are always emitted first by `labelPrims`. */
const borderCount = (style: BorderStyle) => (style === "double" ? 2 : 1);
/** Artwork linework: everything that is not a border or a machine-readable QR module. */
const artwork = (prims: Prim[], skip = 0) =>
  paths(prims).slice(skip).filter((p) => !p.crisp);
const qrOf = (prims: Prim[]) => paths(prims).filter((p) => p.crisp);
const texts = (prims: Prim[]) => prims.filter((p): p is Extract<Prim, { t: "text" }> => p.t === "text");

function bboxOf(prims: Prim[]) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of paths(prims)) {
    for (const [x, y] of p.pts) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  assert.ok(Number.isFinite(x0), "expected at least one path primitive");
  return { x0, x1, y0, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

function assertCentered(
  prims: Prim[],
  length: number,
  height: number,
  label: string,
  { eps = 1e-6, borderStyle = null as BorderStyle | null } = {},
) {
  const b = bboxOf(artwork(prims, borderStyle ? borderCount(borderStyle) : 0));
  assert.ok(near(b.cx, length / 2, Math.max(eps, length * 1e-9)), `${label}: artwork x-centre ${b.cx} != ${length / 2}`);
  assert.ok(near(b.cy, height / 2, Math.max(eps, height * 1e-9)), `${label}: artwork y-centre ${b.cy} != ${height / 2}`);
  assert.ok(b.x0 >= -1e-6 && b.x1 <= length + 1e-6, `${label}: artwork x ${b.x0}..${b.x1} outside 0..${length}`);
  assert.ok(b.y0 >= -1e-6 && b.y1 <= height + 1e-6, `${label}: artwork y ${b.y0}..${b.y1} outside 0..${height}`);
  return b;
}

// ------------------------------------------------------------- default / legacy

test("centerArtwork is off by default and legacy undefined matches false", () => {
  assert.equal((DEFAULT_SETTINGS as unknown as { centerArtwork?: boolean }).centerArtwork, false);

  const legacy = labelPrims(
    brick,
    ({ ...DEFAULT_SETTINGS, showDrawing: true, border: false, showQr: false, centerArtwork: undefined } as unknown) as Settings,
    42,
  );
  const off = labelPrims(
    brick,
    ({ ...DEFAULT_SETTINGS, showDrawing: true, border: false, showQr: false, centerArtwork: false } as unknown) as Settings,
    42,
  );
  assert.deepEqual(legacy, off);
  assert.deepEqual(
    texts(legacy).map((t) => t.text),
    ["Brick", "2 x 4", "3001"],
  );
});

test("turning centring off restores the original text layout", () => {
  const off = labelPrims(
    brick,
    ({ ...DEFAULT_SETTINGS, showDrawing: true, border: false, showQr: false } as unknown) as Settings,
    42,
  );
  const restored = labelPrims(
    brick,
    ({
      ...DEFAULT_SETTINGS,
      showDrawing: true,
      border: false,
      showQr: false,
      centerArtwork: false,
      showName: true,
      showSize: true,
      showNumber: true,
    } as unknown) as Settings,
    42,
  );
  assert.deepEqual(restored, off);
});

// -------------------------------------------------------------------- centring

test("artwork hides text and centres on the label for every tape width", () => {
  for (const tape of TAPES) {
    for (const length of [30, 42, 60]) {
      const s = centered({ tape: tape.w, lengthMode: "fixed", length });
      const prims = labelPrims(brick, s, length);
      assert.equal(texts(prims).length, 0, `${tape.w} mm tape: text must be hidden`);
      assert.ok(artwork(prims).length > 0, `${tape.w} mm tape: artwork must stay visible`);
      assertCentered(prims, length, tape.w, `tape ${tape.w}/${length}`);
    }
  }
});

test("artwork centres on every stock label without changing its size", () => {
  for (const id of STOCK_IDS) {
    const stock = STOCKS[id];
    const s = settingsForOutput(centered({ output: id }));
    const prims = labelPrims(brick, s, stock.w);
    assert.equal(texts(prims).length, 0, `${id}: text must be hidden`);
    assertCentered(prims, stock.w, stock.h, id);
  }
});

test("auto length ignores the hidden text", () => {
  const auto = (extra: CenterSettings) => labelLength(brick, centered({ lengthMode: "auto", tape: 12, ...extra }));
  const withText = (extra: Partial<Settings> = {}) =>
    labelLength(brick, ({
      ...DEFAULT_SETTINGS, showDrawing: true, border: false, showQr: false,
      lengthMode: "auto", tape: 12, centerArtwork: false, ...extra,
    } as unknown) as Settings);

  // Hidden text never reserves space, even very long names.
  const longName = { ...brick, name: "Brick 2 x 4 with Extremely Long Descriptive Name for Testing" };
  const s = centered({ lengthMode: "auto", tape: 12 });
  assert.equal(labelLength(longName, s), labelLength(brick, s), "text content must not change centred length");
  assert.ok(auto({}) < withText(), `centred artwork (${auto({})} mm) should be shorter than text label (${withText()} mm)`);

  // A saved QR reserves no space: auto length is identical with and without it.
  const plainLength = auto({});
  for (const qrPlacement of ["left", "center", "right"] as const) {
    for (const showQr of [true, false]) {
      const qs = centered({ lengthMode: "auto", tape: 12, showQr, qrPlacement });
      assert.equal(labelLength(brick, qs), plainLength, `${qrPlacement}/${showQr}: QR must not change auto length`);
      assert.equal(qs.showQr, showQr, "saved showQr must be preserved");
      assert.equal(qs.qrPlacement, qrPlacement, "saved placement must be preserved");
      const prims = labelPrims(brick, qs, plainLength);
      assert.equal(qrOf(prims).length, 0, `${qrPlacement}/${showQr}: no QR modules at auto length`);
      assertCentered(prims, plainLength, 12, `auto qr ${qrPlacement}/${showQr}`);
    }
  }

  // The auto-sized label really holds the centred artwork.
  const length = labelLength(brick, s);
  assertCentered(labelPrims(brick, s, length), length, 12, "auto length");
});

test("border stays active while a saved QR is suppressed", () => {
  for (const borderStyle of ["solid", "double"] as BorderStyle[]) {
    const length = 60;
    const plain = labelPrims(brick, centered({ tape: 18, lengthMode: "fixed", length, border: true, borderStyle }), length);
    const s = centered({
      tape: 18, lengthMode: "fixed", length, border: true, borderStyle, showQr: true, qrPlacement: "left",
    });
    const prims = labelPrims(brick, s, length);
    assert.deepEqual(prims, plain, `${borderStyle}: saved QR must not change the bordered label`);
    assert.equal(paths(prims).slice(0, borderCount(borderStyle)).length, borderCount(borderStyle), `${borderStyle}: border`);
    assert.equal(qrOf(prims).length, 0, `${borderStyle}: no QR modules`);
    assertCentered(prims, length, 18, `${borderStyle} + saved QR`, { borderStyle });
  }
});

test("showDrawing off suppresses artwork even with centring on", () => {
  for (const tape of TAPES) {
    const prims = labelPrims(brick, centered({ showDrawing: false, tape: tape.w, lengthMode: "fixed", length: 42 }), 42);
    assert.deepEqual(prims, [], `${tape.w} mm: nothing to draw when artwork is off`);
  }
});

test("border stays drawn and the artwork still hits the label centre", () => {
  for (const borderStyle of ["solid", "dotted", "dashed", "double"] as BorderStyle[]) {
    for (const borderPadding of ["tight", "normal", "roomy"] as const) {
      const s = centered({ tape: 18, lengthMode: "fixed", length: 60, border: true, borderStyle, borderPadding });
      const prims = labelPrims(brick, s, 60);
      const line = paths(prims).slice(0, borderCount(borderStyle));
      assert.equal(line.length, borderCount(borderStyle), `${borderStyle}: border primitives`);
      assert.equal(texts(prims).length, 0);
      const art = assertCentered(prims, 60, 18, `${borderStyle}/${borderPadding}`, { borderStyle });
      const inner = line[borderStyle === "double" ? 1 : 0];
      assert.ok(inner.stroke !== null && inner.fill === null, `${borderStyle}: first paths are the border`);
      const xs = inner.pts.map(([x]) => x);
      const ys = inner.pts.map(([, y]) => y);
      assert.ok(art.x0 >= Math.min(...xs) - 1e-6, `${borderStyle}: artwork left of inner border`);
      assert.ok(art.x1 <= Math.max(...xs) + 1e-6, `${borderStyle}: artwork right of inner border`);
      assert.ok(art.y0 >= Math.min(...ys) - 1e-6, `${borderStyle}: artwork above inner border`);
      assert.ok(art.y1 <= Math.max(...ys) + 1e-6, `${borderStyle}: artwork below inner border`);
    }
  }
});

// ------------------------------------------------------------------------- QR

test("a saved QR is suppressed and never moves the centred artwork", () => {
  for (const qrPlacement of ["left", "center", "right"] as const) {
    for (const length of [50, 70]) {
      const plain = labelPrims(brick, centered({ tape: 18, lengthMode: "fixed", length }), length);
      const s = centered({ tape: 18, lengthMode: "fixed", length, showQr: true, qrPlacement });
      const prims = labelPrims(brick, s, length);
      assert.equal(texts(prims).length, 0, `${qrPlacement}/${length}: text must stay hidden`);
      assert.equal(qrOf(prims).length, 0, `${qrPlacement}/${length}: no QR modules while Artwork Only is on`);
      // Identical geometry to the same label with the QR switched off.
      assert.deepEqual(prims, plain, `${qrPlacement}/${length}: saved QR must not change the label`);
      assertCentered(prims, length, 18, `qr ${qrPlacement}/${length}`);
      // The saved choice survives so it can come back when Artwork Only is off.
      assert.equal(s.showQr, true, "saved showQr must be preserved");
      assert.equal(s.qrPlacement, qrPlacement, "saved placement must be preserved");
    }
  }
});

test("a saved QR colour does not leak into the centred label", () => {
  const length = 70;
  const plain = labelPrims(brick, centered({ tape: 18, lengthMode: "fixed", length }), length);
  const s = centered({ tape: 18, lengthMode: "fixed", length, showQr: true, qrPlacement: "left", qrColor: "#c91a09" });
  assert.deepEqual(labelPrims(brick, s, length), plain, "QR ink must not reach the label");
  assert.equal(s.qrColor, "#c91a09", "the saved QR colour must be preserved");
});

test("turning Artwork Only off restores the saved QR exactly", () => {
  for (const qrPlacement of ["left", "center", "right"] as const) {
    const length = 70;
    const saved = { showQr: true, qrPlacement };
    const on = centered({ tape: 18, lengthMode: "fixed", length, ...saved });
    assert.equal(qrOf(labelPrims(brick, on, length)).length, 0, `${qrPlacement}: suppressed while on`);

    const off = { ...on, centerArtwork: false };
    const prims = labelPrims(brick, off, length);
    const qr = bboxOf(qrOf(prims));
    assert.ok(qrOf(prims).length > 0, `${qrPlacement}: QR returns when Artwork Only is off`);
    // Left and right keep their side; a middle QR is drawn at the content start.
    if (qrPlacement === "left" || qrPlacement === "center") {
      assert.ok(qr.cx < length / 2, `${qrPlacement} QR returns on the left half`);
    } else {
      assert.ok(qr.cx > length / 2, "right QR returns on the right half");
    }
    assert.equal(off.showQr, true);
    assert.equal(off.qrPlacement, qrPlacement);
  }
});

// ------------------------------------------------------------------- dx / dy

test("dx/dy translates the centred artwork without changing its box", () => {
  for (const tape of TAPES) {
    const s = centered({ tape: tape.w, lengthMode: "fixed", length: 50 });
    const base = labelPrims(brick, s, 50);
    for (const [dx, dy] of [
      [0, 0],
      [3, 0],
      [0, 2.5],
      [7, 4],
    ]) {
      const moved = labelPrims(brick, s, 50, dx, dy);
      assert.equal(moved.length, base.length);
      moved.forEach((p, i) => {
        const q = base[i];
        if (p.t === "text" || q.t === "text") assert.fail("no text primitives when centring");
        assert.deepEqual(p, {
          ...q,
          pts: q.pts.map(([x, y]) => [x + dx, y + dy]),
        });
      });
      const b = bboxOf(artwork(moved));
      assert.ok(near(b.cx, 50 / 2 + dx, 1e-6), `dy test: x-centre with dx=${dx}`);
      assert.ok(near(b.cy, tape.w / 2 + dy, 1e-6), `dy test: y-centre with dy=${dy}`);
    }
  }
});

// ------------------------------------------------------ text settings untouched

test("centring never edits the individual element switches", () => {
  const s = centered({ showName: false, showSize: true, showNumber: false });
  const prims = labelPrims(brick, s, 42);
  assert.equal(texts(prims).length, 0);
  assert.equal(s.showName, false);
  assert.equal(s.showSize, true);
  assert.equal(s.showNumber, false);
  assert.equal(s.showDrawing, true);
});
