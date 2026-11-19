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

  // With a QR the label grows enough for equal space on both sides of the centred artwork.
  for (const qrPlacement of ["left", "right", "center"] as const) {
    const qs = centered({ lengthMode: "auto", tape: 12, showQr: true, qrPlacement });
    const length = labelLength(brick, qs);
    assert.ok(length > auto({}), `${qrPlacement}: QR adds length`);
    const plain = assertCentered(labelPrims(brick, s, labelLength(brick, s)), labelLength(brick, s), 12, "auto plain");
    const art = assertCentered(labelPrims(brick, qs, length), length, 12, `auto qr ${qrPlacement}`);
    // Artwork keeps its chosen size instead of shrinking for the QR.
    assert.ok(near(art.x1 - art.x0, plain.x1 - plain.x0, 1e-6), `${qrPlacement}: artwork keeps size with QR`);
  }

  // The auto-sized label really holds the centred artwork.
  const length = labelLength(brick, s);
  assertCentered(labelPrims(brick, s, length), length, 12, "auto length");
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

test("left/right QR keeps its side and the artwork stays exactly centred", () => {
  for (const qrPlacement of ["left", "right"] as const) {
    for (const length of [50, 70]) {
      const s = centered({ tape: 18, lengthMode: "fixed", length, showQr: true, qrPlacement });
      const prims = labelPrims(brick, s, length);
      assert.equal(texts(prims).length, 0);
      const art = assertCentered(prims, length, 18, `qr ${qrPlacement}/${length}`);
      const qr = bboxOf(qrOf(prims));
      if (qrPlacement === "left") {
        assert.ok(qr.x1 <= art.x0 + 1e-6, `left QR overlaps artwork (${qr.x1} > ${art.x0})`);
        assert.ok(qr.cx < length / 2, "left QR must stay on the left half");
      } else {
        assert.ok(qr.x0 >= art.x1 - 1e-6, `right QR overlaps artwork (${qr.x0} < ${art.x1})`);
        assert.ok(qr.cx > length / 2, "right QR must stay on the right half");
      }
      assert.equal(s.qrPlacement, qrPlacement);
    }
  }
});

test("centre QR renders on the right without overwriting the saved placement", () => {
  const length = 70;
  const s = centered({ tape: 18, lengthMode: "fixed", length, showQr: true, qrPlacement: "center" });
  const prims = labelPrims(brick, s, length);
  const art = assertCentered(prims, length, 18, "centre QR");
  const qr = bboxOf(qrOf(prims));
  assert.ok(qr.cx > length / 2, "middle QR is temporarily drawn on the right");
  assert.ok(qr.x0 >= art.x1 - 1e-6, "right-hand QR must clear the centred artwork");
  assert.equal(s.qrPlacement, "center", "the saved placement must be preserved");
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
