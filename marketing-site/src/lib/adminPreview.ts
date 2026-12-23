// Admin catalog previews: original LDraw geometry fetched from the admin-only
// drawing route, rendered locally (no AI, no image generation).
import type { Shape } from "./geometry";

export type PreviewState =
  | { status: "loading" }
  | { status: "ready"; shapes: Shape[] }
  | { status: "error" };

const MAX_CONCURRENT = 4;
const cache = new Map<string, PreviewState>();
const inflight = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const queue: (() => void)[] = [];
let active = 0;
let generation = 0;

function notify() {
  for (const listener of listeners) listener();
}

export function subscribePreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function previewState(url: string): PreviewState | undefined {
  return cache.get(url);
}

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((resolve) => queue.push(resolve));
  else active++;
  try {
    return await task();
  } finally {
    const next = queue.shift();
    if (next) next();
    else active--;
  }
}

function validShapes(data: unknown): Shape[] | null {
  const shapes = (data as { shapes?: unknown } | null)?.shapes;
  if (!Array.isArray(shapes) || !shapes.length) return null;
  for (const shape of shapes) {
    if (!shape || !Array.isArray((shape as Shape).pts)) return null;
  }
  return shapes as Shape[];
}

/** Loads geometry once per URL; concurrent callers share the request. */
export function loadPreview(url: string): Promise<void> {
  const known = cache.get(url);
  if (known && known.status !== "loading") return Promise.resolve();
  const pending = inflight.get(url);
  if (pending) return pending;
  const gen = generation;
  cache.set(url, { status: "loading" });
  const request = limited(async () => {
    let next: PreviewState = { status: "error" };
    try {
      const response = await fetch(url, { credentials: "same-origin" });
      if (response.ok) {
        const shapes = validShapes(await response.json());
        if (shapes) next = { status: "ready", shapes };
      }
    } catch {
      // Network failures surface as the error state; retry re-requests.
    }
    if (gen === generation && inflight.get(url) === request) cache.set(url, next);
  }).finally(() => {
    if (inflight.get(url) === request) inflight.delete(url);
    notify();
  });
  inflight.set(url, request);
  notify();
  return request;
}

/** Drops one cached preview (after Regenerate or a failed load) so the next view refetches. */
export function forgetPreview(url: string): void {
  cache.delete(url);
  inflight.delete(url);
  notify();
}

/** Test helper: clears every cached preview. */
export function resetPreviews(): void {
  generation++;
  cache.clear();
  inflight.clear();
  notify();
}
