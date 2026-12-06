import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { forgetPreview, loadPreview, previewState, resetPreviews, subscribePreviews } from "../src/lib/adminPreview.ts";
import { shapesPrims } from "../src/lib/label.ts";

const SHAPES = [{ pts: [[0, 0], [2, 0], [2, 1]], closed: true, fill: 0.8, stroke: 0, w: 1, face: true }];
const realFetch = globalThis.fetch;

function mockFetch(handler: (url: string) => Promise<Response> | Response) {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return handler(url);
  }) as typeof fetch;
  return calls;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  resetPreviews();
  globalThis.fetch = realFetch;
});

test("loads geometry once and shares concurrent requests", async () => {
  const calls = mockFetch(() => json({ shapes: SHAPES }));
  let notified = 0;
  const off = subscribePreviews(() => notified++);
  await Promise.all([loadPreview("/api/admin/parts/3001/drawing"), loadPreview("/api/admin/parts/3001/drawing")]);
  await loadPreview("/api/admin/parts/3001/drawing");
  off();
  assert.deepEqual(calls, ["/api/admin/parts/3001/drawing"]);
  const state = previewState("/api/admin/parts/3001/drawing");
  assert.equal(state?.status, "ready");
  assert.ok(notified >= 2);
});

test("errors, empty geometry and malformed shapes become the error state", async () => {
  mockFetch((url) =>
    url.endsWith("/a") ? json({ detail: "nope" }, 404) : url.endsWith("/b") ? json({ shapes: [] }) : json({ shapes: [{}] }),
  );
  await Promise.all(["/a", "/b", "/c"].map((u) => loadPreview(u)));
  for (const u of ["/a", "/b", "/c"]) assert.equal(previewState(u)?.status, "error");
});

test("network failure is an error and forgetPreview allows a retry", async () => {
  let fail = true;
  const calls = mockFetch(() => {
    if (fail) throw new TypeError("offline");
    return json({ shapes: SHAPES });
  });
  await loadPreview("/x");
  assert.equal(previewState("/x")?.status, "error");
  fail = false;
  forgetPreview("/x");
  assert.equal(previewState("/x"), undefined);
  await loadPreview("/x");
  assert.equal(previewState("/x")?.status, "ready");
  assert.equal(calls.length, 2);
});

test("a forgotten in-flight request never overwrites the fresh result", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let n = 0;
  mockFetch(async () => {
    n++;
    if (n === 1) {
      await gate;
      return json({ shapes: [] });
    }
    return json({ shapes: SHAPES });
  });
  const stale = loadPreview("/r");
  forgetPreview("/r");
  await loadPreview("/r");
  release();
  await stale;
  assert.equal(previewState("/r")?.status, "ready");
});

test("caps concurrent requests at four", async () => {
  let active = 0;
  let peak = 0;
  mockFetch(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return json({ shapes: SHAPES });
  });
  await Promise.all(Array.from({ length: 10 }, (_, i) => loadPreview(`/p${i}`)));
  assert.equal(peak, 4);
});

test("shapesPrims fits shapes inside the preview box", () => {
  const box = { x: 6, y: 6, w: 88, h: 62 };
  const prims = shapesPrims(SHAPES as never, box, 1.15, "shaded", "#cc0000", true);
  assert.equal(prims.length, 1);
  const p = prims[0];
  assert.equal(p.t, "path");
  if (p.t !== "path") return;
  for (const [x, y] of p.pts) {
    assert.ok(x >= box.x - 1e-9 && x <= box.x + box.w + 1e-9);
    assert.ok(y >= box.y - 1e-9 && y <= box.y + box.h + 1e-9);
  }
  assert.ok(p.fillRgb, "shaded + tint colours surfaces like catalog thumbnails");
});
