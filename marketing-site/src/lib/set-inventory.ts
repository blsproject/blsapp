/**
 * Rebrickable set inventory lookup used by the review-first set import flow.
 * The server proxies Rebrickable and sums each part across colors; this module
 * only fetches, validates the shape, and normalizes user input.
 */

export interface SetInfo {
  setNum: string;
  name: string;
  year: number | null;
  numParts: number;
  imageUrl: string | null;
}

export interface SetPartColor {
  colorId: number | null;
  colorName: string;
  rgb: string | null;
  quantity: number;
}

export interface SetPart {
  partId: string;
  name: string;
  quantity: number;
  colors: SetPartColor[];
}

export interface SetPartsResponse {
  source: "Rebrickable" | "File import";
  set: SetInfo;
  parts: SetPart[];
}

export class SetInventoryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Accepts "31120" or "31120-1" (case-insensitive whitespace trimmed). Returns "31120-1" or null. */
export function normalizeSetNumber(input: string): string | null {
  const m = input.trim().match(/^(\d{1,8})(?:-(\d{1,3}))?$/);
  if (!m) return null;
  return `${m[1]}-${m[2] ?? "1"}`;
}

/** Converts a Rebrickable rgb value ("C91A09" or "#C91A09") into a CSS color, or null. */
export function swatchColor(rgb: string | null | undefined): string | null {
  if (!rgb) return null;
  const hex = rgb.replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex}` : null;
}

export async function fetchSetParts(setNum: string, signal?: AbortSignal): Promise<SetPartsResponse> {
  let res: Response;
  try {
    res = await fetch(`/api/sets/${encodeURIComponent(setNum)}/parts`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new SetInventoryError("Can’t reach the server. Check your connection and try again.", 0);
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : res.status === 404
          ? `No set matches ${setNum}.`
          : `Couldn’t load set ${setNum} (${res.status}).`;
    throw new SetInventoryError(message, res.status);
  }

  const body = data as Partial<SetPartsResponse> | null;
  if (!body || !body.set || !Array.isArray(body.parts)) {
    throw new SetInventoryError("The set inventory response was not recognized.", res.status);
  }
  return body as SetPartsResponse;
}
