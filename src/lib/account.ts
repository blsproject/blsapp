/**
 * Member accounts. Sign-in goes to Neon Auth through the app's own
 * `/api/neon-auth/*` proxy so the session cookie lives on this domain; saved
 * labels and preferences go to `/api/account/*`.
 */
import type { QueueItem, Settings } from "@/lib/label";

export interface Member {
  id: string;
  email: string;
  name: string;
  admin?: boolean;
  tier?: "free" | "supporter";
  emailVerified?: boolean;
  /** Admin switch: members may hide the brand label on their exports. */
  brandLabelChoice?: boolean;
  supporterHideBrandLabel?: boolean;
  supporterHideThanks?: boolean;
}

export interface SavedState {
  settings: Partial<Settings> | null;
  queue: QueueItem[] | null;
  updatedAt: string | null;
}

export interface LabelSetSummary {
  id: string;
  name: string;
  labels: number;
  parts: number;
  createdAt: string;
  updatedAt: string;
}

export interface LabelSet extends LabelSetSummary {
  settings: Partial<Settings>;
  queue: QueueItem[];
}

export class AccountError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

const AUTH_MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "That email and password don’t match an account.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "An account with this email already exists. Sign in instead.",
  PASSWORD_TOO_SHORT: "Use at least 8 characters for your password.",
  PASSWORD_TOO_LONG: "That password is too long.",
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_ORIGIN: "Sign-in isn’t available from this address.",
};

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "same-origin",
      ...init,
      // FormData must keep the browser-generated multipart boundary, so only JSON bodies get a type.
      headers: {
        ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new AccountError("Can’t reach the server. Check your connection and try again.", 0);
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
    const body = (data ?? {}) as { code?: string; message?: string; detail?: unknown };
    const detail = typeof body.detail === "string" ? body.detail : undefined;
    const message =
      (body.code && AUTH_MESSAGES[body.code]) || body.message || detail || `Something went wrong (${res.status}).`;
    throw new AccountError(message, res.status, body.code);
  }
  return data as T;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });

// -- auth ---------------------------------------------------------------------

export async function accountsEnabled(): Promise<boolean> {
  try {
    const res = await request<{ enabled: boolean }>("/api/account/config");
    return !!res?.enabled;
  } catch {
    return false;
  }
}

/** Current member, or null when signed out. */
export async function currentMember(): Promise<Member | null> {
  try {
    return await request<Member>("/api/account/me");
  } catch (e) {
    if (e instanceof AccountError && e.status === 401) return null;
    throw e;
  }
}

export async function signIn(email: string, password: string): Promise<Member> {
  await request("/api/neon-auth/sign-in/email", { method: "POST", ...json({ email: email.trim(), password }) });
  const me = await currentMember();
  if (!me) throw new AccountError("Signed in, but the session couldn’t be confirmed. Try again.", 401);
  return me;
}

export async function signUp(name: string, email: string, password: string): Promise<Member> {
  await request("/api/neon-auth/sign-up/email", {
    method: "POST",
    ...json({ name: name.trim() || email.trim().split("@")[0], email: email.trim(), password }),
  });
  const me = await currentMember();
  if (!me) throw new AccountError("Account created. Sign in to continue.", 401);
  return me;
}

export async function sendVerificationEmail(email: string): Promise<void> {
  await request("/api/neon-auth/email-otp/send-verification-otp", {
    method: "POST",
    ...json({ email: email.trim(), type: "email-verification" }),
  });
}

export async function verifyEmailCode(email: string, otp: string): Promise<void> {
  if (!/^\d{6}$/.test(otp.trim())) throw new Error("Enter the six-digit code from your email.");
  await request("/api/neon-auth/email-otp/verify-email", {
    method: "POST",
    ...json({ email: email.trim(), otp: otp.trim() }),
  });
}

export async function signOut(): Promise<void> {
  await request("/api/neon-auth/sign-out", { method: "POST", ...json({}) });
}

/** Best-effort, client-reported completed download; never delays or fails an export. */
export async function recordLabelExport(
  labelCount: number,
  format: "PDF" | "LBX",
  partLines: { partId: string; qty: number }[] = [],
): Promise<void> {
  const eventId = crypto.randomUUID();
  const body = json({
    eventId,
    labelCount,
    format,
    // Popularity breakdown; the server drops custom artwork ids itself.
    ...(partLines.length ? { partLines } : {}),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await request("/api/account/exports", { method: "POST", ...body, keepalive: true });
      return;
    } catch (error) {
      if (error instanceof AccountError && error.status > 0 && error.status < 500) return;
      // Reuse the event id on retry so a lost response cannot double-count.
    }
  }
}

// -- saved data ---------------------------------------------------------------

export const getState = () => request<SavedState>("/api/account/state");

export interface SavedDefault {
  settings: Settings | null;
  updatedAt: string | null;
}

export const getDefault = () => request<SavedDefault>("/api/account/defaults");

export const putDefault = (settings: Settings) =>
  request<{ ok: true; updatedAt: string }>("/api/account/defaults", {
    method: "PUT",
    ...json({ settings }),
  });

export const deleteDefault = () => request<void>("/api/account/defaults", { method: "DELETE" });

export interface SavedParts {
  favorites: string[];
  recents: string[];
}

export const getParts = () => request<SavedParts>("/api/account/parts");

export const putParts = (parts: SavedParts, init: RequestInit = {}) =>
  request<{ ok: true } & SavedParts>("/api/account/parts", {
    method: "PUT",
    ...json(parts),
    ...init,
  });

export const putState = (settings: Settings, queue: QueueItem[], init: RequestInit = {}) =>
  request<{ ok: true; updatedAt: string }>("/api/account/state", {
    method: "PUT",
    ...json({ settings, queue }),
    ...init,
  });

export const listSets = () => request<LabelSetSummary[]>("/api/account/sets");

export interface SupporterPreferences {
  hideBrandLabel: boolean;
  hideThanks: boolean;
}

export const putSupporterPreferences = (preferences: SupporterPreferences) =>
  request<SupporterPreferences>("/api/account/supporter-preferences", {
    method: "PUT",
    ...json(preferences),
  });

export const getSet = (id: string) => request<LabelSet>(`/api/account/sets/${encodeURIComponent(id)}`);

export const createSet = (name: string, settings: Settings, queue: QueueItem[]) =>
  request<LabelSetSummary>("/api/account/sets", { method: "POST", ...json({ name, settings, queue }) });

export const updateSet = (id: string, name: string, settings: Settings, queue: QueueItem[]) =>
  request<LabelSetSummary>(`/api/account/sets/${encodeURIComponent(id)}`, {
    method: "PUT",
    ...json({ name, settings, queue }),
  });

export const renameSet = (id: string, name: string) =>
  request<LabelSetSummary>(`/api/account/sets/${encodeURIComponent(id)}`, { method: "PATCH", ...json({ name }) });

export const deleteSet = (id: string) =>
  request<void>(`/api/account/sets/${encodeURIComponent(id)}`, { method: "DELETE" });

// -- part submissions ---------------------------------------------------------

export type SubmissionState = "pending" | "approved" | "merged" | "rejected";

export interface PartSubmission {
  id: string;
  state: SubmissionState;
  name: string;
  size: string;
  partNumbers: string[];
  createdAt: string | null;
  decidedAt: string | null;
  targetPartId: string | null;
}

export const SUBMISSION_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const SUBMISSION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export interface SubmissionDraft {
  name: string;
  size: string;
  partNumber: string;
  alternateNumbers: string;
  image: File;
}

export const listSubmissions = () => request<{ items: PartSubmission[] }>("/api/submissions");

/** Multipart upload; the image travels as bytes, never inside JSON. */
export function createSubmission(draft: SubmissionDraft): Promise<{ id: string; state: SubmissionState }> {
  const form = new FormData();
  form.append("name", draft.name.trim());
  form.append("size", draft.size.trim());
  form.append("part_number", draft.partNumber.trim());
  form.append("alternate_numbers", draft.alternateNumbers.trim());
  form.append("image", draft.image, draft.image.name);
  return request("/api/submissions", { method: "POST", body: form });
}

export const submissionImageUrl = (id: string) => `/api/submissions/${encodeURIComponent(id)}/image`;

/** Strip local-only noise so two copies of the same labels compare equal. */
export function cleanQueue(queue: unknown): QueueItem[] {
  if (!Array.isArray(queue)) return [];
  return queue
    .filter((i): i is QueueItem => !!i && typeof i.partId === "string" && typeof i.uid === "string")
    .map((i) => ({
      uid: i.uid,
      partId: i.partId,
      qty: Math.max(1, Math.round(Number(i.qty) || 1)),
      ...(typeof i.name === "string" ? { name: i.name } : {}),
      ...(typeof i.number === "string" ? { number: i.number } : {}),
      ...(i.partColor && typeof i.partColor === "object" ? { partColor: i.partColor } : {}),
    }));
}

/** Order-insensitive fingerprint of a JSON value (Postgres JSONB reorders keys). */
export function fingerprint(value: unknown): string {
  const norm = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v as object)
              .sort()
              .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(norm(value));
}

export function initials(member: Member): string {
  const source = member.name.trim() || member.email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? parts[1][0] : "")).toUpperCase();
}
