import { DEFAULT_SETTINGS, STOCKS, resolve, type PartColorSpec, type QueueItem, type Settings } from "./label";
import { isCustomId, type CustomArt } from "./custom-artwork";
import { PART_MAP } from "./artwork-catalog";

export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const MAX_QUEUE_ITEMS = 500;
const MAX_PART_ID = 200;
const MAX_UID = 120;
const MAX_ART_DATA_URL = 12 * 1024 * 1024;

export interface LabelBackup {
  format: "brick-label-studio";
  version: 1;
  createdAt: string;
  settings: Settings;
  queue: QueueItem[];
  artwork: CustomArt[];
}

function fail(message: string): never { throw new Error(`Invalid backup: ${message}`); }
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number, label: string, allowEmpty = false): string => {
  if (typeof v !== "string" || v.length > max || (!allowEmpty && !v.trim())) return fail(`${label} must be a string of at most ${max} characters`);
  return v;
};
const enumValue = <T extends string | number>(v: unknown, values: readonly T[], label: string): T => {
  if (!values.includes(v as T)) fail(`${label} has an unsupported value`);
  return v as T;
};
const boolValue = (v: unknown, label: string): boolean => {
  if (typeof v !== "boolean") return fail(`${label} must be a boolean`);
  return v;
};
const finiteRange = (v: unknown, min: number, max: number, label: string): number => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) return fail(`${label} must be between ${min} and ${max}`);
  return v;
};
const own = (obj: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

const OPTIONAL_COLOR_KEYS = ["partColor"] as const;
const COLOR_KEYS = ["drawingColor", "shadeColor", "lineColor", "borderColor", "textColor", "qrColor", "labelBackgroundColor"] as const;
const BOOL_KEYS = ["customTextColor", "showDrawing", "showName", "showSize", "showNumber", "showPartColor", "partColorSwatch", "partColorBold", "partColorUnderline", "centerArtwork", "numberBold", "numberUnderline", "showNumberPrefix", "border", "pluralType", "showQr", "showBarcode", "barcodeOnly", "barcodeShowTitle", "barcodeShowNumber", "brandLabel"] as const;
const STRING_ENUMS = {
  lengthMode: ["auto", "fixed"], style: ["shaded", "line", "color"], emphasis: ["name", "size", "number"],
  typePlacement: ["left", "right"], artworkAlign: ["left", "right"], borderStyle: ["solid", "dotted", "dashed", "double"],
  borderCorners: ["square", "rounded"], borderWidth: ["thin", "regular", "thick"],
  borderPadding: ["tight", "normal", "roomy"], barcodeTextPlacement: ["above", "below"],
  partColorSwatchShape: ["square", "circle", "rectangle"],
  qrPlacement: ["left", "center", "right"], tapeLayout: ["separate", "continuous"],
  barcodeTextSize: ["small", "medium", "large"],
} as const;

function validatedSettings(input: unknown): Settings {
  if (!isRecord(input)) return fail("settings must be an object");
  const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!own(input, key)) continue;
    const value = input[key];
    if (key === "tape") out[key] = enumValue(value, [6, 9, 12, 18, 24, 36], key);
    else if (key === "labelColor") out[key] = enumValue(value, ["white", "partColor", "transparent"], key);
    else if (key === "output") out[key] = enumValue(value, ["tape", "a4", "letter", ...Object.keys(STOCKS)], key);
    else if (key === "length") out[key] = finiteRange(value, 20, 120, key);
    else if (COLOR_KEYS.includes(key as typeof COLOR_KEYS[number])) {
      if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value)) return fail(`${key} must be a #rrggbb color`);
      out[key] = value;
    } else if (OPTIONAL_COLOR_KEYS.includes(key as typeof OPTIONAL_COLOR_KEYS[number])) {
      if (typeof value !== "string" || (value !== "" && !/^#[0-9a-fA-F]{6}$/.test(value))) return fail(`${key} must be empty or a #rrggbb color`);
      out[key] = value;
    } else if (BOOL_KEYS.includes(key as typeof BOOL_KEYS[number])) out[key] = boolValue(value, key);
    else if (key === "partColorName") out[key] = str(value, 80, key, true);
    else if (key === "partColorCustomName") out[key] = str(value, 80, key, true);
    else if (key === "numberPrefix") out[key] = str(value, 80, key, true);
    else if (key === "elementSizes") {
      if (!isRecord(value)) return fail("elementSizes must be an object");
      const sizes: Record<string, unknown> = { ...DEFAULT_SETTINGS.elementSizes };
      for (const el of ["name", "size", "number", "drawing"] as const) {
        if (own(value, el)) sizes[el] = enumValue(value[el], ["small", "medium", "large"], `elementSizes.${el}`);
      }
      out[key] = sizes;
    } else if (key in STRING_ENUMS) out[key] = enumValue(value, STRING_ENUMS[key as keyof typeof STRING_ENUMS], key);
  }
  for (const key of Object.keys(STRING_ENUMS)) {
    if (!own(input, key)) continue;
    out[key] = enumValue(input[key], STRING_ENUMS[key as keyof typeof STRING_ENUMS], key);
  }
  for (const key of BOOL_KEYS) {
    if (!own(defaults, key) && own(input, key)) out[key] = boolValue(input[key], key);
  }
  if (own(input, "barcodeTextScale")) out.barcodeTextScale = finiteRange(input.barcodeTextScale, 0.5, 2.5, "barcodeTextScale");
  return out as unknown as Settings;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
function validDataUrl(value: unknown, kind: "screen" | "print", label: string): string {
  const url = str(value, MAX_ART_DATA_URL, label);
  if (kind === "print") {
    if (!url.startsWith("data:image/jpeg;base64,") || !BASE64.test(url.slice("data:image/jpeg;base64,".length))) fail(`${label} must be a base64 JPEG data URL`);
  } else {
    const match = /^data:image\/(png|jpeg|gif|webp|svg\+xml);base64,([A-Za-z0-9+/]*={0,2})$/.exec(url);
    if (!match) fail(`${label} must be a base64 raster or SVG data URL`);
  }
  return url;
}

function validatedArtwork(input: unknown): CustomArt[] {
  if (!Array.isArray(input)) fail("artwork must be an array");
  const seen = new Set<string>();
  return input.map((raw, i) => {
    if (!isRecord(raw)) fail(`artwork[${i}] must be an object`);
    const id = str(raw.id, 120, `artwork[${i}].id`);
    if (!isCustomId(id) || seen.has(id)) fail(`artwork[${i}].id must be a unique custom id`);
    seen.add(id);
    return {
      id,
      name: str(raw.name, 120, `artwork[${i}].name`),
      fileName: str(raw.fileName, 255, `artwork[${i}].fileName`, true),
      src: validDataUrl(raw.src, "screen", `artwork[${i}].src`),
      print: validDataUrl(raw.print, "print", `artwork[${i}].print`),
      w: finiteRange(raw.w, Number.MIN_VALUE, 10000, `artwork[${i}].w`),
      h: finiteRange(raw.h, Number.MIN_VALUE, 10000, `artwork[${i}].h`),
    };
  });
}

function validatedPartColor(input: unknown, label: string): PartColorSpec {
  if (!isRecord(input)) fail(`${label} must be an object`);
  const color = str(input.color, 7, `${label}.color`);
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) fail(`${label}.color must be a #rrggbb color`);
  const shape = input.swatchShape ?? "square";
  if (shape !== "square" && shape !== "circle" && shape !== "rectangle") fail(`${label}.swatchShape is not recognised`);
  const flag = (key: "swatch" | "bold" | "underline") => {
    const v = input[key] ?? false;
    if (typeof v !== "boolean") fail(`${label}.${key} must be true or false`);
    return v;
  };
  return {
    color,
    name: str(input.name ?? "", 80, `${label}.name`, true),
    customName: str(input.customName ?? "", 80, `${label}.customName`, true),
    swatch: flag("swatch"),
    swatchShape: shape,
    bold: flag("bold"),
    underline: flag("underline"),
  };
}

function validatedQueue(input: unknown, artworks: CustomArt[], snapshot: boolean): QueueItem[] {
  if (!Array.isArray(input) || input.length > MAX_QUEUE_ITEMS) fail(`queue must contain at most ${MAX_QUEUE_ITEMS} items`);
  const artIds = new Set(artworks.map((art) => art.id));
  const used = new Set<string>();
  return input.map((raw, i) => {
    if (!isRecord(raw)) fail(`queue[${i}] must be an object`);
    const uid = str(raw.uid, MAX_UID, `queue[${i}].uid`);
    const partId = str(raw.partId, MAX_PART_ID, `queue[${i}].partId`);
    if (typeof raw.qty !== "number" || !Number.isInteger(raw.qty) || raw.qty < 1 || raw.qty > 9999) fail(`queue[${i}].qty must be an integer from 1 to 9999`);
    if (isCustomId(partId) && !artIds.has(partId)) fail(`queue[${i}] references missing artwork`);
    let uniqueUid = uid;
    if (used.has(uniqueUid)) {
      let suffix = 2;
      while (used.has(`${uid}-${suffix}`)) suffix++;
      uniqueUid = `${uid}-${suffix}`;
    }
    used.add(uniqueUid);
    const item: QueueItem = { uid: uniqueUid, partId, qty: raw.qty };
    if (raw.name !== undefined) item.name = str(raw.name, 200, `queue[${i}].name`, true);
    if (raw.number !== undefined) item.number = str(raw.number, 120, `queue[${i}].number`, true);
    if (raw.partColor !== undefined) item.partColor = validatedPartColor(raw.partColor, `queue[${i}].partColor`);
    if (snapshot && !isCustomId(partId) && PART_MAP.has(partId)) {
      const resolved = resolve(item);
      item.name = resolved.name;
      item.number = resolved.number;
    }
    return item;
  });
}

function byteLength(text: string): number { return new TextEncoder().encode(text).byteLength; }

export function createBackup(settings: Settings, queue: QueueItem[], artwork: CustomArt[]): LabelBackup {
  const referenced = new Set(queue.filter((item) => isCustomId(item.partId)).map((item) => item.partId));
  const included = validatedArtwork(artwork.filter((art) => referenced.has(art.id)));
  for (const id of referenced) if (!included.some((art) => art.id === id)) fail(`queue references missing artwork ${id}`);
  const backup: LabelBackup = {
    format: "brick-label-studio", version: 1, createdAt: new Date().toISOString(),
    settings: validatedSettings(settings), queue: validatedQueue(queue, included, true), artwork: included,
  };
  if (byteLength(JSON.stringify(backup)) > MAX_BACKUP_BYTES) fail("backup exceeds the 20 MB size limit");
  return backup;
}

export function serializeBackup(settings: Settings, queue: QueueItem[], artwork: CustomArt[]): string {
  const text = JSON.stringify(createBackup(settings, queue, artwork), null, 2);
  if (byteLength(text) > MAX_BACKUP_BYTES) fail("backup exceeds the 20 MB size limit");
  return text;
}

export function parseBackup(text: string): LabelBackup {
  if (typeof text !== "string" || byteLength(text) > MAX_BACKUP_BYTES) fail("file exceeds the 20 MB size limit");
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return fail("file is not valid JSON"); }
  if (!isRecord(raw) || raw.format !== "brick-label-studio" || raw.version !== 1) fail("unsupported format or version");
  if (typeof raw.createdAt !== "string" || raw.createdAt.length > 64 || !Number.isFinite(Date.parse(raw.createdAt))) fail("createdAt must be a valid date");
  if (!own(raw, "settings") || !own(raw, "queue")) fail("settings and queue are required");
  const artwork = raw.artwork === undefined ? [] : validatedArtwork(raw.artwork);
  const queue = validatedQueue(raw.queue, artwork, false);
  return {
    format: "brick-label-studio", version: 1, createdAt: raw.createdAt,
    settings: validatedSettings(raw.settings), queue, artwork: artwork.filter((art) => queue.some((item) => item.partId === art.id)),
  };
}
