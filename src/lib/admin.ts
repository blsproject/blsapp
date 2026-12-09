/**
 * Admin API client. Every endpoint lives under `/api/admin` and is gated on the
 * server; this module only forwards the same-origin session cookie and surfaces
 * the server's own error detail.
 */

export type Tier = "free" | "supporter";

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  emailVerified: boolean;
  lastSignInAt: string | null;
  tier: Tier;
  admin: boolean;
  /** Optional so responses from before these fields existed still render (treated as 0 / false / null). */
  suspended?: boolean;
  /** Client-reported label count since usage tracking began. Not a count of physical prints. */
  labelsExported?: number;
  /** Client-reported export count since usage tracking began. */
  exportCount?: number;
  lastExportAt?: string | null;
}

export interface AdminUserPage {
  users: AdminUser[];
  total: number;
  page: number;
}

export interface AdminPart {
  id: string;
  name: string;
  cat: string;
  hidden: boolean;
  deleted: boolean;
  imageHidden: boolean;
  artworkUrl?: string;
  /** Admin-only LDraw geometry route; present when the part has an LDraw source. */
  drawingUrl?: string;
  /** Part has admin overrides; the public catalog then uses LDraw instead of built-in drawings. */
  adminOverride?: boolean;
}

export interface AdminPartPage {
  parts: AdminPart[];
  total: number;
  page: number;
}

export interface PartPatch {
  name?: string;
  cat?: string;
  hidden?: boolean;
  deleted?: boolean;
  imageHidden?: boolean;
}

export interface NewPart {
  id: string;
  name: string;
  cat: string;
}

export interface AdminCategory {
  name: string;
  hidden: boolean;
  deleted: boolean;
  count: number;
}

export interface CategoryPatch {
  hidden?: boolean;
  deleted?: boolean;
}

export interface AdminAuditEvent {
  id: string | number;
  actor: string;
  action: string;
  target: string;
  createdAt: string;
  /** True when the entry stored a before-state, so Revert can undo it. */
  revertible: boolean;
}

export const ARTWORK_MAX_BYTES = 5 * 1024 * 1024;
export const ARTWORK_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export const SESSION_MESSAGE = "For security, admin changes require a sign-in within the last 15 minutes. Sign out using the account menu, sign back in, then retry your change. Refreshing the page won’t renew this window.";
const READ_SESSION_MESSAGE = "Your admin session isn’t active. Sign out and sign back in to continue.";

export class AdminError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
    this.name = "AdminError";
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  form?: FormData;
  /** Mutations use the recent-session wording on 401/403. */
  mutation?: boolean;
}

function detailText(data: unknown): string | undefined {
  if (!data || typeof data !== "object") return undefined;
  const detail = (data as { detail?: unknown }).detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const msgs = detail
      .map((d) => (d && typeof d === "object" && typeof (d as { msg?: unknown }).msg === "string" ? (d as { msg: string }).msg : null))
      .filter((m): m is string => !!m);
    if (msgs.length) return msgs.join("; ");
  }
  return undefined;
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.form) {
    // Let the browser set the multipart boundary; do not set Content-Type here.
    body = opts.form;
  } else if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }

  let res: Response;
  try {
    res = await fetch(`/api/admin${path}`, {
      method: opts.method ?? "GET",
      credentials: "same-origin",
      headers,
      body,
    });
  } catch {
    throw new AdminError("Can’t reach the server. Check your connection and try again.", 0);
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    const upstream = detailText(data);
    if (res.status === 403 && opts.mutation && upstream === "Recent sign-in required") {
      throw new AdminError(SESSION_MESSAGE, res.status);
    }
    if (res.status === 401) {
      throw new AdminError(READ_SESSION_MESSAGE, res.status);
    }
    throw new AdminError(upstream ?? `Request failed (${res.status}).`, res.status);
  }
  return data as T;
}

const mutate = <T>(path: string, opts: Omit<RequestOptions, "mutation">) =>
  request<T>(path, { ...opts, mutation: true });

export function validateArtwork(file: File): string | null {
  if (!(ARTWORK_TYPES as readonly string[]).includes(file.type)) return "Artwork must be a PNG, JPEG, or WebP image.";
  if (file.size > ARTWORK_MAX_BYTES) return "Artwork must be 5 MB or smaller.";
  return null;
}

export function listUsers(q: string, page: number) {
  const params = new URLSearchParams({ q, page: String(page) });
  return request<AdminUserPage>(`/users?${params}`).then((data) => ({
    ...data,
    users: data.users.map((u) => ({
      ...u,
      suspended: u.suspended ?? false,
      labelsExported: u.labelsExported ?? 0,
      exportCount: u.exportCount ?? 0,
      lastExportAt: u.lastExportAt ?? null,
    })),
  }));
}

export function updateUserTier(id: string, tier: Tier) {
  return mutate<AdminUser>(`/users/${encodeURIComponent(id)}`, { method: "PATCH", json: { tier } });
}

export interface AccountPatch {
  name: string;
  email: string;
}

export interface AccountUpdate {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
}

export function updateUserAccount(id: string, patch: AccountPatch) {
  return mutate<AccountUpdate>(`/users/${encodeURIComponent(id)}/account`, { method: "PUT", json: patch });
}

export function resendUserVerification(id: string) {
  return mutate<{ id: string; sent: boolean }>(`/users/${encodeURIComponent(id)}/verification-email`, {
    method: "POST",
    json: {},
  });
}

export function revokeUserSessions(id: string) {
  return mutate<{ id: string; revoked: boolean }>(`/users/${encodeURIComponent(id)}/revoke-sessions`, {
    method: "POST",
    json: {},
  });
}

export function setUserSuspension(id: string, suspended: boolean) {
  return mutate<{ id: string; suspended: boolean }>(`/users/${encodeURIComponent(id)}/suspension`, {
    method: "POST",
    json: { suspended },
  });
}

/** Permanent. `confirmEmail` must equal the account's email exactly; the server rejects anything else. */
export function deleteUser(id: string, confirmEmail: string) {
  return mutate<{ id: string; deleted: boolean }>(`/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
    json: { confirmEmail },
  });
}

export type PartFilter = "all" | "hidden" | "deleted" | "imageHidden" | "edited" | "uploaded" | "noArtwork";

export function listParts(q: string, page: number, category = "", filter: PartFilter = "all") {
  const params = new URLSearchParams({ q, page: String(page), status: "all", category, filter });
  return request<AdminPartPage>(`/parts?${params}`);
}

/** A part without artwork, with how often members exported labels for it (all time). */
export interface MissingArtworkPart extends AdminPart {
  exports: number;
  qty: number;
}

export function listMissingArtwork(limit = 20) {
  return request<{ parts: MissingArtworkPart[]; limit: number }>(`/missing-artwork?limit=${limit}`);
}

export function updatePart(id: string, patch: PartPatch) {
  return mutate<AdminPart>(`/parts/${encodeURIComponent(id)}`, { method: "PUT", json: patch });
}

export type BulkPartAction = "hide" | "unhide" | "category";

export interface BulkPartResult {
  changed: number;
  missing: string[];
  action: BulkPartAction;
}

export function bulkUpdateParts(ids: string[], action: BulkPartAction, cat?: string) {
  return mutate<BulkPartResult>("/parts/bulk", { method: "PUT", json: { ids, action, cat } });
}

export function createPart(part: NewPart) {
  return mutate<AdminPart>("/parts", { method: "POST", json: part });
}

export function uploadArtwork(id: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  return mutate<AdminPart>(`/parts/${encodeURIComponent(id)}/artwork`, { method: "POST", form });
}

export function rerenderPart(id: string) {
  return mutate<AdminPart>(`/parts/${encodeURIComponent(id)}/rerender`, { method: "POST" });
}

export function listCategories() {
  return request<{ categories: AdminCategory[] }>("/categories");
}

export function updateCategory(name: string, patch: CategoryPatch) {
  return mutate<AdminCategory>(`/categories/${encodeURIComponent(name)}`, { method: "PUT", json: patch });
}

export function listAudit() {
  return request<{ events: AdminAuditEvent[] }>("/audit");
}

/** Undo an Activity entry. Only entries recorded with a before-state can be reverted. */
export function revertAudit(id: string | number) {
  return mutate<{ reverted: string | number; action: string; target: string }>(`/audit/${encodeURIComponent(String(id))}/revert`, {
    method: "POST",
  });
}

/** Member artwork sync: global switch, per-member limits and bucket usage. */
export interface ArtworkSyncSummary {
  enabled: boolean;
  limits: { pieces: number; bytes: number };
  usage: { members: number; pieces: number; bytes: number };
  top: { id: string; email: string; pieces: number; bytes: number }[];
}

export function getArtworkSync() {
  return request<ArtworkSyncSummary>("/artwork-sync");
}

export function setArtworkSync(enabled: boolean) {
  return mutate<ArtworkSyncSummary>("/artwork-sync", { method: "PUT", json: { enabled } });
}

export function setArtworkLimits(limits: { pieces: number; bytes: number }) {
  return mutate<ArtworkSyncSummary>("/artwork-limits", { method: "PUT", json: limits });
}

/** Whether signed-in members may hide the "Printed at BrickLabelStudio.com" label. */
export function getBrandLabelChoice() {
  return request<{ enabled: boolean }>("/brand-label-choice");
}

export function setBrandLabelChoice(enabled: boolean) {
  return mutate<{ enabled: boolean }>("/brand-label-choice", { method: "PUT", json: { enabled } });
}
