import test from "node:test";
import assert from "node:assert/strict";
import { fetchExportStats, formatStatCount } from "../src/lib/stats.ts";
import {
  CONTENT_IMAGE_MAX_BYTES,
  ContentError,
  loadPageContent,
  setContentText,
  resetContent,
  validateContentImage,
} from "../src/lib/pageContent.ts";

// Route every fetch through a stub; calls are recorded for assertions.
function mockFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>) {
  const original = globalThis.fetch;
  const calls: { url: string; init?: RequestInit }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test("formatStatCount groups below 100k and compacts above", () => {
  assert.equal(formatStatCount(0), "0");
  assert.equal(formatStatCount(999), "999");
  assert.equal(formatStatCount(12_345), "12,345");
  assert.ok(!formatStatCount(99_999).includes("."), "no decimals below the compact threshold");
  assert.equal(formatStatCount(150_000), "150K");
  assert.equal(formatStatCount(2_500_000), "2.5M");
});

test("fetchExportStats requests the chosen window and parses aggregates", async () => {
  const m = mockFetch(() =>
    Response.json({
      window: "month",
      labelsExported: 42,
      exports: 7,
      members: 3,
      popularParts: [{ partId: "3001", name: "Brick 2 x 4", cat: "Brick", qty: 12, exports: 3 }],
    }),
  );
  try {
    const stats = await fetchExportStats("month");
    assert.equal(m.calls.length, 1);
    assert.ok(m.calls[0].url.startsWith("/api/stats/exports?window=month"));
    assert.equal(stats.labelsExported, 42);
    assert.equal(stats.popularParts[0].partId, "3001");
  } finally {
    m.restore();
  }
});

test("fetchExportStats encodes the window and rejects non-2xx", async () => {
  const m = mockFetch(() => new Response("nope", { status: 503 }));
  try {
    await assert.rejects(() => fetchExportStats("week"), /Stats unavailable \(503\)/);
  } finally {
    m.restore();
  }
});

test("loadPageContent maps text and image items from the public endpoint", async () => {
  const m = mockFetch(() =>
    Response.json({
      page: "about",
      items: [
        { key: "intro", kind: "text", value: "Hello there" },
        { key: "art", kind: "image", url: "/api/page-content/about/art" },
        { key: "broken", kind: "image" }, // no url: ignored
      ],
    }),
  );
  try {
    const map = await loadPageContent("about");
    assert.deepEqual(map, { intro: "Hello there", art: "/api/page-content/about/art" });
    assert.equal(m.calls[0].url, "/api/page-content/about");
  } finally {
    m.restore();
  }
});

test("loadPageContent falls back to defaults on auth misses and server errors", async () => {
  for (const status of [401, 403, 404, 500]) {
    const m = mockFetch(() => new Response("no", { status }));
    try {
      assert.deepEqual(await loadPageContent("about"), {}, `${status} still renders built-in content`);
    } finally {
      m.restore();
    }
  }
  const offline = mockFetch(() => {
    throw new TypeError("network down");
  });
  try {
    assert.deepEqual(await loadPageContent("about"), {});
  } finally {
    offline.restore();
  }
});

test("setContentText PUTs JSON and resetContent DELETEs under /api/admin", async () => {
  const m = mockFetch(() => Response.json({ ok: true }));
  try {
    await setContentText("about", "intro", "New copy");
    await resetContent("about", "art");
    assert.deepEqual(
      m.calls.map((c) => `${c.init?.method ?? "GET"} ${c.url}`),
      ["PUT /api/admin/content/about/intro", "DELETE /api/admin/content/about/art"],
    );
    assert.equal((m.calls[0].init?.headers as Record<string, string>)["Content-Type"], "application/json");
    assert.equal(m.calls[0].init?.body, JSON.stringify({ value: "New copy" }));
  } finally {
    m.restore();
  }
});

test("setContentText surfaces backend detail strings as ContentError", async () => {
  const m = mockFetch(() => Response.json({ detail: "Text must be 600 characters or fewer" }, { status: 422 }));
  try {
    await assert.rejects(
      () => setContentText("about", "intro", "x".repeat(601)),
      (err: unknown) => {
        assert.ok(err instanceof ContentError);
        assert.equal((err as ContentError).status, 422);
        assert.match(err.message, /600 characters/);
        return true;
      },
    );
  } finally {
    m.restore();
  }
});

test("validateContentImage accepts raster types within the size cap", () => {
  const file = (type: string, size: number) => ({ type, size }) as File;
  assert.equal(validateContentImage(file("image/png", 1024)), null);
  assert.equal(validateContentImage(file("image/jpeg", CONTENT_IMAGE_MAX_BYTES)), null);
  assert.equal(validateContentImage(file("image/webp", 1)), null);
  assert.match(validateContentImage(file("image/svg+xml", 10)) ?? "", /PNG, JPEG, or WebP/);
  assert.match(validateContentImage(file("image/png", CONTENT_IMAGE_MAX_BYTES + 1)) ?? "", /5 MB/);
});
