/**
 * Admin-editable page content: whitelisted text keys and uploaded images.
 * Values are plain strings rendered as text nodes — no HTML anywhere, so an
 * edit can never inject markup. Images are served from /api/page-content/….
 */

export type ContentKind = "text" | "image";

export interface ContentItem {
  key: string;
  kind: ContentKind;
  /** Text items only. */
  value?: string;
  /** Image items only: "" when the built-in artwork is shown. */
  url?: string;
}

export interface ContentPage {
  page: string;
  items: ContentItem[];
}

export type ContentMap = Record<string, string>;

export class ContentError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ContentError";
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: "same-origin", ...init });
  } catch {
    throw new ContentError("Can’t reach the server. Check your connection and try again.", 0);
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) {
    const detail = data && typeof data === "object" ? (data as { detail?: unknown }).detail : undefined;
    throw new ContentError(
      typeof detail === "string" ? detail : `Request failed (${res.status}).`,
      res.status,
    );
  }
  return data as T;
}

const adminRequest = (path: string, init: RequestInit) => request<void>(`/api/admin${path}`, init);

/** Public overrides for one page; anonymous visitors read them so edits apply site-wide. */
export async function loadPageContent(page: string): Promise<ContentMap> {
  try {
    const page_ = await request<{ items: ContentItem[] }>(`/api/page-content/${encodeURIComponent(page)}`);
    const map: ContentMap = {};
    for (const item of page_.items) {
      if (item.kind === "text" && typeof item.value === "string") map[item.key] = item.value;
      if (item.kind === "image" && typeof item.url === "string") map[item.key] = item.url;
    }
    return map;
  } catch (error) {
    if (error instanceof ContentError && (error.status === 401 || error.status === 403 || error.status === 404)) {
      return {};
    }
    // A transient stats-style failure must not blank the page: defaults still render.
    return {};
  }
}

export const listContent = (page: string) =>
  request<ContentPage>(`/api/admin/content/${encodeURIComponent(page)}`);

export const setContentText = (page: string, key: string, value: string) =>
  adminRequest(`/content/${encodeURIComponent(page)}/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value }),
  });

export function setContentImage(page: string, key: string, file: File): Promise<void> {
  const form = new FormData();
  form.append("file", file);
  return adminRequest(`/content/${encodeURIComponent(page)}/${encodeURIComponent(key)}/image`, {
    method: "PUT",
    body: form,
  });
}

export const resetContent = (page: string, key: string) =>
  adminRequest(`/content/${encodeURIComponent(page)}/${encodeURIComponent(key)}`, { method: "DELETE" });

export const CONTENT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const CONTENT_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export function validateContentImage(file: File): string | null {
  if (!(CONTENT_IMAGE_TYPES as readonly string[]).includes(file.type)) return "Images must be PNG, JPEG, or WebP.";
  if (file.size > CONTENT_IMAGE_MAX_BYTES) return "Images must be 5 MB or smaller.";
  return null;
}
