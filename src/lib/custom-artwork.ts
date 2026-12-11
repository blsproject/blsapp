// User-uploaded label artwork. Stored in the device library and synced to the member account when enabled;
// queue items can reference it directly or attach it as a personal override to a catalog part.

export interface CustomArt {
  id: string;
  /** Label text shown as the part type; editable per label like any part. */
  name: string;
  fileName: string;
  /** Catalog part whose artwork this member has replaced. */
  targetPartId?: string;
  /** Screen artwork: original SVG data URL, or the print JPEG for rasters. */
  src: string;
  /** Print artwork: JPEG composited on white, used by PDF and P-touch export. */
  print: string;
  /** Pixel size of `print` (also the artwork aspect ratio). */
  w: number;
  h: number;
}

export const CUSTOM_ART_KEY = "brick-label-studio.custom-artwork.v1";
export const CUSTOM_PREFIX = "custom-";
export const ARTWORK_ACCEPT = "image/png,image/jpeg,image/svg+xml,image/gif,image/webp,.svg";

const MAX_RASTER_BYTES = 10_000_000;
const MAX_SVG_BYTES = 400_000;
/** Longest side of the stored print image (≈ 1000 px is ~2 in at 500 dpi). */
const PRINT_PX = 1000;

const isArt = (a: unknown): a is CustomArt => {
  const v = a as CustomArt;
  return !!v && typeof v.id === "string" && v.id.startsWith(CUSTOM_PREFIX) && typeof v.name === "string" &&
    typeof v.src === "string" && v.src.startsWith("data:image/") && typeof v.print === "string" &&
    v.print.startsWith("data:image/jpeg;base64,") && v.w > 0 && v.h > 0 &&
    (v.targetPartId === undefined || (typeof v.targetPartId === "string" && v.targetPartId.length <= 80));
};

let readable = true;

function load(): Map<string, CustomArt> {
  try {
    const raw = globalThis.localStorage?.getItem(CUSTOM_ART_KEY);
    const list = raw ? (JSON.parse(raw) as unknown[]) : [];
    return new Map((Array.isArray(list) ? list : []).filter(isArt).map((a) => [a.id, a]));
  } catch {
    readable = false;
    return new Map();
  }
}

const library = load();

/** False when stored artwork existed but could not be read; sync must not treat that as deletions. */
export const libraryReadable = () => readable;

/**
 * Whether the library key exists in storage right now. Removing every piece leaves `[]`
 * behind, so a missing key means the storage was cleared (Reset to Default, "clear site
 * data"), not that the member deleted their artwork.
 */
export function libraryStored(): boolean {
  try {
    return globalThis.localStorage?.getItem(CUSTOM_ART_KEY) !== null;
  } catch {
    return true; // unreadable is handled by libraryReadable(); don't claim "cleared" here
  }
}

function persist(): void {
  globalThis.localStorage?.setItem(CUSTOM_ART_KEY, JSON.stringify([...library.values()]));
  readable = true;
}


/** Reuse identical artwork; remap conflicts so existing saved lists keep their images. */
export function restoreCustomArtwork(artwork: CustomArt[]): Map<string, string> {
  const ids = new Map<string, string>();
  const restored: CustomArt[] = [];
  for (const art of artwork) {
    const same = [...library.values(), ...restored].find((existing) =>
      existing.name === art.name && existing.fileName === art.fileName && existing.src === art.src &&
      existing.print === art.print && existing.w === art.w && existing.h === art.h &&
      existing.targetPartId === art.targetPartId);
    const id = same?.id ?? `${CUSTOM_PREFIX}${crypto.randomUUID()}`;
    ids.set(art.id, id);
    if (!same) restored.push({ ...art, id });
  }
  if (!restored.length) return ids;
  for (const art of restored) library.set(art.id, art);
  try {
    persist();
  } catch {
    for (const art of restored) library.delete(art.id);
    throw new Error("Browser storage is full. Import cancelled; your current labels and artwork are unchanged.");
  }
  return ids;
}

export const isCustomId = (id: string) => id.startsWith(CUSTOM_PREFIX);
export const getCustomArt = (id: string) => library.get(id);
export const listCustomArt = () => [...library.values()];


/** Latest member-specific replacement attached to a catalog part, if any. */
export function getCustomArtForPart(partId: string): CustomArt | undefined {
  return [...library.values()].reverse().find((art) => art.targetPartId === partId);
}

/** Add artwork to the device library. Throws when browser storage is full. */
export function addCustomArt(art: CustomArt): void {
  library.set(art.id, art);
  try {
    persist();
  } catch {
    library.delete(art.id);
    throw new Error("Browser storage is full. Remove some uploaded artwork and try again.");
  }
}

export function removeCustomArt(id: string): void {
  library.delete(id);
  try { persist(); } catch { /* storage unavailable */ }
}

/** Test hook: register artwork without touching storage. */
export function registerCustomArt(art: CustomArt): void {
  library.set(art.id, art);
}

const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("That image could not be opened. Try a PNG, JPG or SVG."));
    img.src = src;
  });

/**
 * Bounds of visible content: anything not (near-)white and not transparent.
 * Uploaded logos usually carry generous margins; cropping them lets the
 * artwork fill the label's artwork box like the catalog drawings do.
 */
function contentBounds(data: Uint8ClampedArray, w: number, h: number) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 16) continue;
      if (data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const baseName = (fileName: string) =>
  fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Custom Label";

/** Validate, crop and normalise an uploaded image or SVG for labels. */
export async function processArtworkFile(file: File): Promise<CustomArt> {
  const svg = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  if (!svg && !file.type.startsWith("image/")) throw new Error("Choose an image (PNG, JPG, GIF, WebP) or an SVG vector.");
  if (svg && file.size > MAX_SVG_BYTES) throw new Error("That SVG is over 400 KB. Simplify it or export a PNG instead.");
  if (!svg && file.size > MAX_RASTER_BYTES) throw new Error("That image is over 10 MB. Pick a smaller file.");
  let original = await readAsDataUrl(file);
  // Some browsers report SVGs without a MIME type; <img> needs it to render.
  if (svg && !original.startsWith("data:image/svg+xml")) original = original.replace(/^data:[^;,]*/, "data:image/svg+xml");
  const img = await loadImage(original);

  // SVGs without intrinsic size report 0; rasterise them at the print size.
  let nw = img.naturalWidth || PRINT_PX;
  let nh = img.naturalHeight || PRINT_PX;
  const fit = svg ? PRINT_PX / Math.max(nw, nh) : Math.min(1, PRINT_PX / Math.max(nw, nh));
  nw = Math.max(1, Math.round(nw * fit));
  nh = Math.max(1, Math.round(nh * fit));

  const canvas = document.createElement("canvas");
  canvas.width = nw;
  canvas.height = nh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Image processing is unavailable in this browser.");
  ctx.drawImage(img, 0, 0, nw, nh);
  const box = contentBounds(ctx.getImageData(0, 0, nw, nh).data, nw, nh);
  if (!box) throw new Error("That image looks blank. Upload artwork with some visible, non-white content.");

  // Small breathing room so strokes at the edge are not clipped.
  const pad = Math.round(Math.max(box.w, box.h) * 0.02);
  const cx = Math.max(0, box.x - pad);
  const cy = Math.max(0, box.y - pad);
  const cw = Math.min(nw, box.x + box.w + pad) - cx;
  const ch = Math.min(nh, box.y + box.h + pad) - cy;

  const out = document.createElement("canvas");
  out.width = cw;
  out.height = ch;
  const octx = out.getContext("2d");
  if (!octx) throw new Error("Image processing is unavailable in this browser.");
  // Labels print on white; flattening here keeps PDF/P-touch output identical to the preview.
  octx.fillStyle = "#ffffff";
  octx.fillRect(0, 0, cw, ch);
  octx.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
  const print = out.toDataURL("image/jpeg", 0.92);

  // Uncropped SVGs stay vector on screen; cropped ones use the 1000 px print image.
  const uncropped = cx === 0 && cy === 0 && cw === nw && ch === nh;
  const src = svg && uncropped ? original : print;

  const id = `${CUSTOM_PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return { id, name: baseName(file.name), fileName: file.name, src, print, w: cw, h: ch };
}
