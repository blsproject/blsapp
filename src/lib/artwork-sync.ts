// Keeps a member's uploaded artwork in their account so it follows them to every device.
//
// The device library (custom-artwork.ts) stays the working copy. A sync is a
// three-way merge between this device, the account and a per-account marker of
// the ids that were on both sides after the last sync here:
//   - on both sides            → keep
//   - only here, never synced  → upload (unless another account synced it on this device)
//   - only here, synced before → it was removed on another device: remove here
//   - only in the account, never synced here → download
//   - only in the account, synced before     → it was removed here: remove from the account
// Nothing needs tombstones, and a failed step simply runs again next time.

import { addCustomArt, libraryReadable, libraryStored, listCustomArt, removeCustomArt, type CustomArt } from "./custom-artwork";

export const ARTWORK_SYNC_KEY = "brick-label-studio.artwork-sync.v1";
export const ART_ID = /^custom-[a-z0-9][a-z0-9-]{3,63}$/;
const API = "/api/account/artwork";
const SVG_DATA = /^data:image\/svg\+xml(?:;[A-Za-z0-9=+.-]+)*;base64,([A-Za-z0-9+/]+={0,2})$/;
const SVG_UNSAFE = /<\s*script|javascript:|\son[a-z]+\s*=/i;
const MAX_PRINT_CHARS = 1_250_000;
const MAX_SVG_CHARS = 600_000;

export interface RemoteArt {
  id: string;
  name: string;
  fileName: string;
  w: number;
  h: number;
  svg: boolean;
  bytes: number;
  targetPartId?: string | null;
}

export interface RemoteList {
  enabled: boolean;
  maxPieces: number;
  maxBytes: number;
  usedBytes: number;
  items: RemoteArt[];
}

export interface UploadBody {
  id: string;
  name: string;
  fileName: string;
  printData: string;
  svgData?: string;
  targetPartId?: string;
}

export interface ArtworkApi {
  list(): Promise<RemoteList>;
  upload(body: UploadBody): Promise<{ created: boolean; pieces: number; usedBytes: number }>;
  remove(id: string): Promise<void>;
  /** A stored file as a data URL. */
  file(id: string, kind: "print" | "svg"): Promise<string>;
}

export class SyncHttpError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// -- plan -------------------------------------------------------------------------------

export interface SyncPlan {
  keep: string[];
  upload: string[];
  download: string[];
  deleteRemote: string[];
  removeLocal: string[];
  /** Only here, but synced by another account on this device (or an id the account can't store). */
  skip: string[];
}

export function planSync(local: string[], remote: string[], base: string[], foreign: string[] = []): SyncPlan {
  const L = new Set(local), R = new Set(remote), B = new Set(base), F = new Set(foreign);
  const plan: SyncPlan = { keep: [], upload: [], download: [], deleteRemote: [], removeLocal: [], skip: [] };
  for (const id of L) {
    if (R.has(id)) plan.keep.push(id);
    else if (B.has(id)) plan.removeLocal.push(id);
    else if (F.has(id) || !ART_ID.test(id)) plan.skip.push(id);
    else plan.upload.push(id);
  }
  for (const id of R) {
    if (L.has(id)) continue;
    if (B.has(id)) plan.deleteRemote.push(id);
    else plan.download.push(id);
  }
  return plan;
}

// -- halt (Reset to Default) -----------------------------------------------------------------

// Reset clears this device's storage, then reloads. A sync still in flight must not write
// anything in between: a late marker would survive the reset and make the next sign-in
// here read "every account piece was removed on this device", and a late download would
// write the in-memory library back to storage.
let halted = false;

export class SyncHalted extends Error {
  constructor() {
    super("Artwork sync stopped.");
  }
}

export function haltArtworkSync(): void {
  halted = true;
}

/** Only for tests; the app reloads after a reset instead. */
export function resumeArtworkSync(): void {
  halted = false;
}

// -- per-device marker ---------------------------------------------------------------------

type Marker = Record<string, string[]>;

function readMarker(): Marker {
  try {
    const raw = globalThis.localStorage?.getItem(ARTWORK_SYNC_KEY);
    const value = raw ? (JSON.parse(raw) as unknown) : {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Marker = {};
    for (const [user, ids] of Object.entries(value)) {
      if (Array.isArray(ids)) out[user] = ids.filter((id): id is string => typeof id === "string");
    }
    return out;
  } catch {
    return {};
  }
}

function writeMarker(marker: Marker): void {
  try {
    globalThis.localStorage?.setItem(ARTWORK_SYNC_KEY, JSON.stringify(marker));
  } catch {
    /* storage full: the next sync re-plans from the same base, which is safe */
  }
}

// -- payloads ---------------------------------------------------------------------------------

const decodedSize = (dataUrl: string) => {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
};

/** The original SVG when it's vector on screen and safe to store; otherwise only the print JPEG syncs. */
export function svgFor(art: CustomArt): string | undefined {
  const match = SVG_DATA.exec(art.src);
  if (!match || art.src.length > MAX_SVG_CHARS) return undefined;
  try {
    return SVG_UNSAFE.test(atob(match[1])) ? undefined : art.src;
  } catch {
    return undefined;
  }
}

export function uploadBody(art: CustomArt): UploadBody | null {
  if (!ART_ID.test(art.id) || art.print.length > MAX_PRINT_CHARS) return null;
  const svg = svgFor(art);
  return {
    id: art.id,
    name: art.name.trim().slice(0, 120) || "Custom Label",
    fileName: art.fileName.slice(0, 255),
    printData: art.print,
    ...(svg ? { svgData: svg } : {}),
    ...(art.targetPartId ? { targetPartId: art.targetPartId } : {}),
  };
}

export const uploadSize = (body: UploadBody) => decodedSize(body.printData) + (body.svgData ? decodedSize(body.svgData) : 0);

// -- run ----------------------------------------------------------------------------------------

export type NotSyncedReason = "limit" | "space" | "error";

export interface SyncResult {
  enabled: boolean;
  /** Pieces in the account after this sync. */
  pieces: number;
  usedBytes: number;
  maxPieces: number;
  maxBytes: number;
  /** Pieces on this device that are not in the account. */
  notSynced: number;
  /** Pieces in the account that could not be saved on this device. */
  notDownloaded: number;
  reason?: NotSyncedReason;
  /** Ids removed from this device because they were removed on another device. */
  removed: string[];
  /** Whether the device library changed (re-render). */
  changed: boolean;
}

export async function runArtworkSync(userId: string, api: ArtworkApi = httpApi): Promise<SyncResult> {
  if (halted) throw new SyncHalted();
  const list = await api.list();
  if (halted) throw new SyncHalted();
  const result: SyncResult = {
    enabled: list.enabled,
    pieces: list.items.length,
    usedBytes: list.usedBytes,
    maxPieces: list.maxPieces,
    maxBytes: list.maxBytes,
    notSynced: 0,
    notDownloaded: 0,
    removed: [],
    changed: false,
  };
  if (!list.enabled) return result; // switched off: leave both sides and the marker alone

  const marker = readMarker();
  // Unreadable device storage looks like "everything was removed here": merge without a base instead.
  // So does a library key that is gone while the marker still lists pieces (storage was cleared;
  // deleting every piece leaves `[]`, not a missing key). Without a base nothing is deleted.
  const base = libraryReadable() && libraryStored() ? marker[userId] ?? [] : [];
  const foreign = Object.entries(marker).flatMap(([user, ids]) => (user === userId ? [] : ids));
  const local = listCustomArt();
  const plan = planSync(local.map((a) => a.id), list.items.map((i) => i.id), base, foreign);
  const remoteById = new Map(list.items.map((i) => [i.id, i]));
  const synced = new Set(plan.keep);
  const note = (reason: NotSyncedReason) => {
    // A full account matters most to the member, then a full device, then a network hiccup.
    const rank = { limit: 3, space: 2, error: 1 };
    if (!result.reason || rank[reason] > rank[result.reason]) result.reason = reason;
  };

  for (const id of plan.deleteRemote) {
    if (halted) throw new SyncHalted();
    try {
      await api.remove(id);
      result.pieces -= 1;
      result.usedBytes -= remoteById.get(id)?.bytes ?? 0;
    } catch {
      synced.add(id); // still in the base, so the next sync retries the removal
      note("error");
    }
  }

  for (const id of plan.removeLocal) {
    if (halted) throw new SyncHalted();
    removeCustomArt(id);
    result.removed.push(id);
    result.changed = true;
  }

  let deviceFull = false;
  for (const id of plan.download) {
    const item = remoteById.get(id);
    if (!item) continue;
    if (deviceFull) {
      result.notDownloaded += 1;
      continue;
    }
    try {
      const print = await api.file(id, "print");
      let src = print;
      if (item.svg) src = await api.file(id, "svg").catch(() => print);
      if (halted) throw new SyncHalted();
      addCustomArt({ id, name: item.name, fileName: item.fileName, src, print, w: item.w, h: item.h,
        ...(item.targetPartId ? { targetPartId: item.targetPartId } : {}) });
      synced.add(id);
      result.changed = true;
    } catch (error) {
      if (error instanceof SyncHalted) throw error;
      result.notDownloaded += 1;
      if (error instanceof SyncHttpError) note("error");
      else {
        deviceFull = true; // addCustomArt only throws when browser storage is full
        note("space");
      }
    }
  }

  const byId = new Map(local.map((a) => [a.id, a]));
  for (const id of plan.upload) {
    if (halted) throw new SyncHalted();
    const art = byId.get(id);
    const body = art && uploadBody(art);
    if (!body) {
      result.notSynced += 1;
      note("error");
      continue;
    }
    const size = uploadSize(body);
    if (result.pieces >= result.maxPieces || result.usedBytes + size > result.maxBytes) {
      result.notSynced += 1;
      note("limit");
      continue;
    }
    try {
      const res = await api.upload(body);
      result.pieces = res.pieces;
      result.usedBytes = res.usedBytes;
      synced.add(id);
    } catch (error) {
      result.notSynced += 1;
      if (error instanceof SyncHttpError && error.status === 403) {
        result.enabled = false; // switched off mid-sync
        break;
      }
      note(error instanceof SyncHttpError && error.status === 413 ? "limit" : "error");
    }
  }
  if (!result.enabled) {
    result.notSynced = 0;
    result.notDownloaded = 0;
    result.reason = undefined;
  }

  if (halted) throw new SyncHalted();
  writeMarker({ ...readMarker(), [userId]: [...synced] });
  return result;
}

const mb = (bytes: number) => {
  const v = Math.max(0, bytes) / 1_000_000;
  return v > 0 && v < 0.1 ? "<0.1" : v.toFixed(1).replace(/\.0$/, "");
};

/** One short line for the "Your Own Artwork" section. */
export function artworkSyncText(state: SyncResult | "error" | null): string {
  if (state === null) return "Syncing with your account…";
  if (state === "error") return "Saved on this device. Account sync is unavailable right now.";
  if (!state.enabled) return "Saved on this device only.";
  const usage = `Synced to your account: ${state.pieces} of ${state.maxPieces} pieces, ${mb(state.usedBytes)} of ${mb(state.maxBytes)} MB.`;
  const notes: string[] = [];
  if (state.notSynced) {
    const n = state.notSynced === 1 ? "1 piece is" : `${state.notSynced} pieces are`;
    const why = state.reason === "limit" ? "your account limit is reached" : "it will retry later";
    notes.push(`${n} only on this device: ${why}.`);
  }
  if (state.notDownloaded) {
    const n = state.notDownloaded === 1 ? "1 piece" : `${state.notDownloaded} pieces`;
    const why = state.reason === "space" ? "this device's storage is full" : "it will retry later";
    notes.push(`${n} from your account couldn't be saved here: ${why}.`);
  }
  return [usage, ...notes].join(" ");
}

// One sync at a time; a request made while one runs schedules exactly one more.
let running: Promise<SyncResult> | null = null;
let again: string | null = null;

export function queueArtworkSync(userId: string, api: ArtworkApi = httpApi): Promise<SyncResult> {
  if (running) {
    again = userId; // the running loop picks this up and resolves with the newer result
    return running;
  }
  const loop = async (): Promise<SyncResult> => {
    let id = userId;
    for (;;) {
      again = null;
      const result = await runArtworkSync(id, api);
      if (!again) return result;
      id = again;
    }
  };
  running = loop().finally(() => {
    running = null;
  });
  return running;
}

// -- HTTP ------------------------------------------------------------------------------------------

async function call(path: string, init: RequestInit = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      credentials: "same-origin",
      ...init,
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    });
  } catch {
    throw new SyncHttpError("Can’t reach the server.", 0);
  }
  if (!res.ok) {
    let detail = `Artwork sync failed (${res.status}).`;
    try {
      const data = (await res.json()) as { detail?: unknown };
      if (typeof data.detail === "string") detail = data.detail;
    } catch {
      /* non-JSON */
    }
    throw new SyncHttpError(detail, res.status);
  }
  return res;
}

const blobToDataUrl = (blob: Blob, type: string) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new SyncHttpError("Could not read downloaded artwork.", 0));
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;,]*/, `data:${type}`));
    reader.readAsDataURL(blob);
  });

export const httpApi: ArtworkApi = {
  list: async () => (await call(API, { cache: "no-store" })).json() as Promise<RemoteList>,
  upload: async (body) => (await call(API, { method: "POST", body: JSON.stringify(body) })).json(),
  remove: async (id) => {
    try {
      await call(`${API}/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch (error) {
      if (!(error instanceof SyncHttpError && error.status === 404)) throw error;
    }
  },
  file: async (id, kind) => {
    const res = await call(`${API}/${encodeURIComponent(id)}/${kind}`);
    return blobToDataUrl(await res.blob(), kind === "print" ? "image/jpeg" : "image/svg+xml");
  },
};
