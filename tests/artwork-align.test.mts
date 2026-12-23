import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SETTINGS,
  labelLength,
  labelPrims,
  resolve,
  type Prim,
  type Settings,
} from "../src/lib/label.ts";
import { parseBackup } from "../src/lib/backup.ts";

const brick = resolve({ uid: "a", partId: "3001", qty: 1 });

const base = (extra: Partial<Settings> = {}): Settings =>
  ({
    ...DEFAULT_SETTINGS,
    output: "a4",
    showDrawing: true,
    showName: true,
    showNumber: true,
    showSize: false,
    showQr: false,
    border: false,
    centerArtwork: false,
    style: "line",
    ...extra,
  }) as Settings;

type PathPrim = Extract<Prim, { t: "path" }>;
type TextPrim = Extract<Prim, { t: "text" }>;

/** Horizontal extent of the artwork linework (paths that are not crisp QR modules). */
function artworkX(prims: Prim[]): { min: number; max: number } {
  const xs = prims
    .filter((p): p is PathPrim => p.t === "path" && !p.crisp)
    .flatMap((p) => p.pts.map((pt) => pt[0]));
  return { min: Math.min(...xs), max: Math.max(...xs) };
}

/** Horizontal extent of every text primitive, measured from its start x. */
function textStarts(prims: Prim[]): number[] {
  return prims.filter((p): p is TextPrim => p.t === "text").map((p) => p.x);
}

test("artworkAlign defaults to left", () => {
  assert.equal(DEFAULT_SETTINGS.artworkAlign, "left");
});

test("left alignment keeps artwork at the left content edge with text to its right", () => {
  const s = base({ artworkAlign: "left" });
  const length = labelLength(brick, s);
  const prims = labelPrims(brick, s, length);
  const art = artworkX(prims);
  assert.ok(art.min < length / 2, "artwork starts on the left half");
  assert.ok(textStarts(prims).every((x) => x > art.max), "text sits to the right of the artwork");
});

test("right alignment places artwork on the right with text to its left and no overlap", () => {
  const s = base({ artworkAlign: "right" });
  const length = labelLength(brick, s);
  const prims = labelPrims(brick, s, length);
  const art = artworkX(prims);
  assert.ok(art.max > length / 2, "artwork ends on the right half");
  assert.ok(textStarts(prims).every((x) => x < art.min), "text sits to the left of the artwork");
});

test("right alignment with a QR code keeps artwork clear of the QR on the right", () => {
  const s = base({ artworkAlign: "right", showQr: true, qrPlacement: "right" });
  const length = labelLength(brick, s);
  const prims = labelPrims(brick, s, length);
  const qr = prims.filter((p): p is PathPrim => p.t === "path" && !!p.crisp);
  assert.ok(qr.length > 0, "QR modules rendered");
  const qrMin = Math.min(...qr.flatMap((p) => p.pts.map((pt) => pt[0])));
  const art = artworkX(prims);
  assert.ok(art.max <= qrMin, "artwork ends before the QR area");
});

test("centered artwork ignores artworkAlign", () => {
  const length = labelLength(brick, base({ centerArtwork: true }));
  const left = artworkX(labelPrims(brick, base({ centerArtwork: true, artworkAlign: "left" }), length));
  const right = artworkX(labelPrims(brick, base({ centerArtwork: true, artworkAlign: "right" }), length));
  assert.deepEqual(left, right);
});

test("backup validation accepts right and rejects unknown alignment values", () => {
  const backup = (settings: Record<string, unknown>) =>
    parseBackup(JSON.stringify({
      format: "brick-label-studio",
      version: 1,
      createdAt: "2026-01-01T00:00:00Z",
      settings,
      queue: [],
    }));
  assert.equal(backup({ artworkAlign: "right" }).settings.artworkAlign, "right");
  assert.equal(backup({}).settings.artworkAlign, "left");
  assert.throws(() => backup({ artworkAlign: "center" }), /artworkAlign has an unsupported value/);
});
