import qrcode from "qrcode-generator";
import { bbox, type Shape, type V2 } from "./geometry";
import { PART_MAP, getDrawing, getCatalogArtwork } from "./artwork-catalog";
import { barcodeBits } from "./barcode";
import { getCustomArt, getCustomArtForPart, isCustomId } from "./custom-artwork";
import { pluralizeType, typeNoun } from "./plural";
import { BRAND_MARK } from "./brand-mark";

/** Normalized color channels, 0 (black) .. 1 (white). */
export type Rgb = [number, number, number];

export type Prim =
  | {
      t: "path";
      pts: V2[];
      closed: boolean;
      fill: number | null;
      stroke: number | null;
      sw: number;
      dash?: [number, number];
      /** Pixel-align machine-readable QR modules during thermal rasterization. */
      crisp?: boolean;
      /** Full-colour fill. Renderers prefer this over the grayscale `fill`. */
      fillRgb?: Rgb;
      /** Full-colour stroke. Renderers prefer this over the grayscale `stroke`. */
      strokeRgb?: Rgb;
    }
  | {
      t: "text";
      x: number;
      y: number;
      size: number;
      bold: boolean;
      text: string;
      gray: number;
      /** Full-colour ink. Renderers prefer this over the gray text tone. */
      rgb?: Rgb;
    }
  | {
      /** Uploaded artwork, placed in a mm box (already aspect-fitted). */
      t: "image";
      x: number;
      y: number;
      w: number;
      h: number;
      /** Screen source (may be an SVG data URL). */
      src: string;
      /** Print source: JPEG data URL on white, natural pixel size pw × ph. */
      print: string;
      pw: number;
      ph: number;
    };

export interface Page {
  w: number;
  h: number;
  prims: Prim[];
}

export type TapeWidth = 6 | 9 | 12 | 18 | 24 | 36;
export const TAPES: { w: TapeWidth; printable: number; hint: string }[] = [
  { w: 6, printable: 4, hint: "Tiny bins" },
  { w: 9, printable: 6.5, hint: "Small drawers" },
  { w: 12, printable: 9, hint: "Most popular" },
  { w: 18, printable: 13.5, hint: "Bins & trays" },
  { w: 24, printable: 18, hint: "Large bins" },
  { w: 36, printable: 27, hint: "Big containers" },
];

export type DrawStyle = "shaded" | "line" | "color";
export type SheetOutput = "a4" | "letter";
export type StockId =
  | "avery5167"
  | "avery5195"
  | "avery5366"
  | "avery5160"
  | "avery5260"
  | "avery5161"
  | "avery5162"
  | "avery5163"
  | "avery5164"
  | "avery5126"
  | "avery4150"
  | "akro2x4"
  | "sortimo85x38";
export type Output = "tape" | SheetOutput | StockId;

/** Physical label stock. All sizes/margins in millimetres. */
export interface Stock {
  name: string;
  w: number;
  h: number;
  /** Sheet grid. Absent for continuous roll stock. */
  cols?: number;
  rows?: number;
  pageW?: number;
  pageH?: number;
  /** Top-left of the first label (mm). */
  x0?: number;
  y0?: number;
  /** Column/row pitch, i.e. label size + gap (mm). */
  dx?: number;
  dy?: number;
  /** One page per label copy (direct thermal roll). */
  roll?: boolean;
}

const inch = (v: number) => Math.round(v * 25.4 * 1e9) / 1e9;

/**
 * Precise Avery layouts. Grid numbers measured from Avery's own template
 * artwork (72 dpi "m" coordinates of the label outline paths):
 *  - 5167: https://www.avery.com/templates/5167 (U-0093-01.pdf, 80 labels,
 *    outline x 21.6, 169.2, 316.8, 464.4 pt; rows 756..72 pt step 36) →
 *    left 0.3in, top 0.5in, pitch 2.05in × 0.5in.
 *  - 5260: https://www.avery.com/templates/5260 (U-0087-01.pdf, 30 labels,
 *    outline x 13.5, 211.5, 409.5 pt; rows 756..108 pt step 72) →
 *    left 0.1875in, top 0.5in, pitch 2.75in × 1in.
 * Both grids are symmetric on US Letter: 2*margin + n*w + (n-1)*gap = 8.5in
 * horizontally and 11in vertically (no row gaps).
 *  - 4150: https://www.avery.com/templates/4150, 1-1/8in × 3-1/2in roll.
 *
 * Every other grid (5195, 5366, 5160, 5161, 5162, 5163, 5164, 5126) is taken
 * from the gLabels US-Letter Avery template set, which encodes each sheet as
 * nx × ny with an x0/y0 origin and a dx/dy pitch in inches.
 */
export const STOCKS: Record<StockId, Stock> = {
  avery5167: {
    name: "Avery 5167 · 1¾ × ½ in · 80/sheet",
    w: inch(1.75),
    h: inch(0.5),
    cols: 4,
    rows: 20,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.3),
    y0: inch(0.5),
    dx: inch(2.05),
    dy: inch(0.5),
  },
  avery5195: {
    name: "Avery 5195 · 1¾ × ⅔ in · 60/sheet",
    w: inch(1.75),
    h: inch(2 / 3),
    cols: 4,
    rows: 15,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.297),
    y0: inch(0.531),
    dx: inch(2.031),
    dy: inch(2 / 3),
  },
  avery5366: {
    name: "Avery 5366 · 3⁷⁄₁₆ × ⅔ in · 30/sheet",
    w: inch(3.4375),
    h: inch(2 / 3),
    cols: 2,
    rows: 15,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.53125),
    y0: inch(0.5),
    dx: inch(4),
    dy: inch(2 / 3),
  },
  avery5160: {
    name: "Avery 5160 · 2⅝ × 1 in · 30/sheet",
    w: inch(2.625),
    h: inch(1),
    cols: 3,
    rows: 10,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.1875),
    y0: inch(0.5),
    dx: inch(2.75),
    dy: inch(1),
  },
  avery5260: {
    name: "Avery 5260 · 2⅝ × 1 in · 30/sheet",
    w: inch(2.625),
    h: inch(1),
    cols: 3,
    rows: 10,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.1875),
    y0: inch(0.5),
    dx: inch(2.75),
    dy: inch(1),
  },
  avery5161: {
    name: "Avery 5161 · 4 × 1 in · 20/sheet",
    w: inch(4),
    h: inch(1),
    cols: 2,
    rows: 10,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.15625),
    y0: inch(0.5),
    dx: inch(4.1875),
    dy: inch(1),
  },
  avery5162: {
    name: "Avery 5162 · 4 × 1⅓ in · 14/sheet",
    w: inch(4),
    h: inch(4 / 3),
    cols: 2,
    rows: 7,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.15625),
    y0: inch(0.833333333),
    dx: inch(4.1875),
    dy: inch(4 / 3),
  },
  avery5163: {
    name: "Avery 5163 · 4 × 2 in · 10/sheet",
    w: inch(4),
    h: inch(2),
    cols: 2,
    rows: 5,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.1625),
    y0: inch(0.5),
    dx: inch(4.1875),
    dy: inch(2),
  },
  avery5164: {
    name: "Avery 5164 · 4 × 3⅓ in · 6/sheet",
    w: inch(4),
    h: inch(10 / 3),
    cols: 2,
    rows: 3,
    pageW: 215.9,
    pageH: 279.4,
    x0: inch(0.15625),
    y0: inch(0.5),
    dx: inch(4.1875),
    dy: inch(10 / 3),
  },
  avery5126: {
    name: "Avery 5126 · 8½ × 5½ in · 2/sheet",
    w: inch(8.5),
    h: inch(5.5),
    cols: 1,
    rows: 2,
    pageW: 215.9,
    pageH: 279.4,
    x0: 0,
    y0: 0,
    dx: inch(8.5),
    dy: inch(5.5),
  },
  avery4150: {
    name: "Avery 4150 · 3½ × 1⅛ in roll",
    w: inch(3.5),
    h: inch(1.125),
    roll: true,
  },
  /**
   * Storage bin labels, cut to size and placed one per page like the roll stocks.
   * Akro-Mils: label holders take up to 2 × 4 in adhesive labels
   * (akro-mils.com/product/label-holders-for-bins, item 40410).
   */
  akro2x4: {
    name: "Akro-Mils holder · 4 × 2 in (max)",
    w: inch(4),
    h: inch(2),
    roll: true,
  },
  /** Sortimo adhesive label, 85 × 38 mm (mysortimo.us, item 6000011233). */
  sortimo85x38: {
    name: "Sortimo BOXX · 85 × 38 mm",
    w: 85,
    h: 38,
    roll: true,
  },
};

export const STOCK_IDS = Object.keys(STOCKS) as StockId[];

export type TapeLayout = "separate" | "continuous";

/** Default artwork surface color. Linework remains black for visibility. */
export const DEFAULT_PART_COLOR = "#ffffff";

export interface Settings {
  tape: TapeWidth;
  lengthMode: "auto" | "fixed";
  length: number;
  style: DrawStyle;
  /** `style: "color"` base color, `#rrggbb`. */
  drawingColor: string;
  shadeColor: string;
  lineColor: string;
  borderColor: string;
  /** Apply `textColor` to the label text instead of the default black ink. */
  customTextColor: boolean;
  textColor: string;
  /** QR module color. Background stays white so the code keeps its contrast. */
  qrColor: string;
  emphasis: "name" | "size" | "number";
  typePlacement: "left" | "right";
  showDrawing: boolean;
  showName: boolean;
  /** Dimensions extracted from the part name, e.g. "2 x 4". */
  showSize: boolean;
  showNumber: boolean;
  /** Label background: white by default, selected Part Color, or transparent for pre-colored media. */
  labelColor: "white" | "partColor" | "transparent";
  /** Dedicated label background color, independent from the Part Color label element. */
  labelBackgroundColor: string;
  /** Color-name (or swatch) printed beside the part number. Empty name means not selected. */
  showPartColor: boolean;
  partColor: string;
  partColorName: string;
  /** Optional label override; an empty value follows the selected palette color name. */
  partColorCustomName: string;
  partColorSwatch: boolean;
  partColorSwatchShape: "square" | "circle" | "rectangle";
  partColorBold: boolean;
  partColorUnderline: boolean;
  /** Hide label text and centre the artwork across the label. */
  centerArtwork: boolean;
  /** Part artwork position within the label content area: left (default) or right. */
  artworkAlign: "left" | "right";
  numberBold: boolean;
  numberUnderline?: boolean;
  showNumberPrefix: boolean;
  numberPrefix: string;
  border: boolean;
  borderStyle: "solid" | "dotted" | "dashed" | "double";
  borderCorners: "square" | "rounded";
  /** Border line weight preset. */
  borderWidth: BorderWidth;
  /** Space between the border and the label content. */
  borderPadding: BorderPadding;
  /** Show the part type in its plural form ("Plate" -> "Plates"). */
  pluralType: boolean;
  showQr: boolean;
  /** Bottom Code 128 barcode for catalog parts. */
  showBarcode?: boolean;
  /** Catalog labels: centered caption and a large barcode, no artwork/QR. */
  barcodeOnly?: boolean;
  /** Barcode Only: include the part name in the caption (default true). */
  barcodeShowTitle?: boolean;
  /** Barcode Only: include the part number in the caption (default true). */
  barcodeShowNumber?: boolean;
  /** Barcode Only: caption above or below the bars (default above). */
  barcodeTextPlacement?: "above" | "below";
  /** Barcode Only: continuous caption scale from 0.5× to 2.5×. */
  barcodeTextScale?: number;
  /** Legacy Barcode Only caption size preset. */
  barcodeTextSize?: ElementSize;
  qrPlacement: "left" | "center" | "right";
  /** Small / Medium / Large per label element; always shrunk to fit the label. */
  elementSizes: ElementSizes;
  output: Output;
  /** Tape only: one sheet per label, or a single continuous strip. */
  tapeLayout: TapeLayout;
  /** Append one small "Printed at BrickLabelStudio.com" label after the last label. */
  brandLabel: boolean;
}

export type ElementSize = "small" | "medium" | "large";
export type BorderWidth = "thin" | "regular" | "thick";
export type BorderPadding = "tight" | "normal" | "roomy";
const BORDER_WIDTH: Record<BorderWidth, number> = { thin: 0.6, regular: 1, thick: 1.8 };
export interface ElementSizes {
  name: ElementSize;
  size: ElementSize;
  number: ElementSize;
  drawing: ElementSize;
}

export const DEFAULT_SETTINGS: Settings = {
  tape: 12,
  lengthMode: "fixed",
  length: 42,
  style: "line",
  drawingColor: DEFAULT_PART_COLOR,
  shadeColor: DEFAULT_PART_COLOR,
  lineColor: "#000000",
  borderColor: "#000000",
  customTextColor: false,
  textColor: "#000000",
  qrColor: "#000000",
  emphasis: "name",
  typePlacement: "left",
  showDrawing: true,
  showName: true,
  showSize: true,
  showNumber: true,
  labelColor: "white",
  labelBackgroundColor: "#ffffff",
  showPartColor: false,
  partColor: "",
  partColorName: "",
  partColorCustomName: "",
  partColorSwatch: false,
  partColorSwatchShape: "square",
  partColorBold: false,
  partColorUnderline: false,
  centerArtwork: false,
  artworkAlign: "left",
  numberBold: false,
  numberUnderline: false,
  showNumberPrefix: false,
  numberPrefix: "Part #",
  border: false,
  borderStyle: "solid",
  borderCorners: "square",
  borderWidth: "regular",
  borderPadding: "normal",
  pluralType: false,
  showQr: false,
  showBarcode: false,
  barcodeOnly: false,
  barcodeShowTitle: true,
  barcodeShowNumber: true,
  barcodeTextPlacement: "below",
  qrPlacement: "right",
  elementSizes: { name: "medium", size: "medium", number: "small", drawing: "medium" },
  output: "tape",
  tapeLayout: "separate",
  brandLabel: true,
};

export function isThermalOutput(output: Output): boolean {
  return output === "tape" || !!stockOf(output)?.roll;
}

/**
 * BrickLink search for a part: number plus its singular type noun
 * ("3001 Brick"), restricted to the Parts tab (`#T=P`) so sets, minifigs and
 * books sharing the number don't crowd the results.
 */
export function bricklinkSearchUrl(partNumber: string, partName = ""): string {
  const noun = partName ? typeNoun(splitPartName(partName).name) : "";
  const q = [partNumber.trim(), noun].filter(Boolean).join(" ");
  return `https://www.bricklink.com/v2/search.page?q=${encodeURIComponent(q)}#T=P`;
}

/** Barcode Only caption multiplier, honoring legacy preset-only settings. */
export function barcodeTextScale(s: Settings): number {
  if (typeof s.barcodeTextScale === "number" && Number.isFinite(s.barcodeTextScale)) {
    return clamp(s.barcodeTextScale, 0.5, 2.5);
  }
  return ({ small: 0.8, medium: 1, large: 1.25 } as const)[s.barcodeTextSize ?? "medium"];
}

// Encode locally. No remote image service, tracking request or network dependency.
const qrCache = new Map<string, ReturnType<typeof qrcode>>();
export function bricklinkQr(partNumber: string, partName = "") {
  const url = bricklinkSearchUrl(partNumber, partName);
  const cached = qrCache.get(url);
  if (cached) return cached;
  const code = qrcode(0, "M");
  code.addData(url, "Byte");
  code.make();
  if (qrCache.size >= 256) qrCache.delete(qrCache.keys().next().value!);
  qrCache.set(url, code);
  return code;
}

/**
 * Square QR with the required four-module quiet zone, shared by SVG/PDF/LBX.
 *
 * The paper stays white and only the dark modules take `color`, so contrast
 * for scanners is preserved. Thermal output rasterizes the ink in one color.
 */
export function qrPrims(partNumber: string, x: number, y: number, side: number, color?: string, partName = ""): Prim[] {
  const code = bricklinkQr(partNumber, partName);
  const n = code.getModuleCount();
  const cell = side / (n + 8);
  const ink = color ? parseHexColor(color) : null;
  const rect = (rx: number, ry: number, w: number, h: number, fill: number, inkRgb?: Rgb | null): Prim => ({
    t: "path", pts: [[rx, ry], [rx + w, ry], [rx + w, ry + h], [rx, ry + h]],
    closed: true, fill, stroke: null, sw: 0, crisp: true,
    ...(inkRgb ? { fillRgb: inkRgb } : {}),
  });
  const out: Prim[] = [rect(x, y, side, side, 1)];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      if (!code.isDark(row, col)) continue;
      const start = col;
      while (col + 1 < n && code.isDark(row, col + 1)) col++;
      out.push(rect(x + (start + 4) * cell, y + (row + 4) * cell, (col - start + 1) * cell, cell, 0, ink));
    }
  }
  return out;
}

export function stockOf(output: Output): Stock | null {
  return output in STOCKS ? STOCKS[output as StockId] : null;
}

export interface PartColorSpec {
  /** Hex color, #rrggbb. */
  color: string;
  /** Color name as chosen from the palette; used when no custom text is set. */
  name: string;
  /** Custom text to print instead of the color name; blank means use `name`. */
  customName: string;
  swatch: boolean;
  swatchShape: Settings["partColorSwatchShape"];
  bold: boolean;
  underline: boolean;
}

export interface QueueItem {
  uid: string;
  partId: string;
  qty: number;
  name?: string;
  number?: string;
  /** Per-label Part Color. Absent means this label prints without a Part Color. */
  partColor?: PartColorSpec;
}

export interface Resolved {
  partId: string;
  name: string;
  number: string;
  partColor?: PartColorSpec;
}

export function resolve(item: QueueItem): Resolved {
  const partColor = item.partColor;
  const custom = isCustomId(item.partId) ? getCustomArt(item.partId) : undefined;
  if (isCustomId(item.partId)) {
    return { partId: item.partId, name: item.name ?? custom?.name ?? "Custom Label", number: item.number ?? "", partColor };
  }
  const p = PART_MAP.get(item.partId);
  return {
    partId: item.partId,
    name: item.name ?? p?.name ?? "Custom part",
    number: item.number ?? p?.id ?? item.partId,
    partColor,
  };
}

/**
 * The label's settings with its own Part Color applied. Part Color is per label: a label
 * without one prints no Part Color, whatever the global settings hold.
 */
export function withPartColor(r: Resolved, s: Settings): Settings {
  const pc = r.partColor;
  if (!pc) return s.showPartColor ? { ...s, showPartColor: false } : s;
  return {
    ...s,
    showPartColor: true,
    partColor: pc.color,
    partColorName: pc.name,
    partColorCustomName: pc.customName,
    partColorSwatch: pc.swatch,
    partColorSwatchShape: pc.swatchShape,
    partColorBold: pc.bold,
    partColorUnderline: pc.underline,
  };
}

// ---------- Helvetica metrics (Adobe AFM, per 1000 em), chars 32..126 ----------
// prettier-ignore
const REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
// prettier-ignore
const BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const EXTRA: Record<string, number> = { "×": 584, "°": 400, "½": 834, "–": 556, "—": 1000, "•": 350, "’": 278 };

export function textWidth(text: string, size: number, bold: boolean) {
  const table = bold ? BOLD : REG;
  let w = 0;
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c <= 126) w += table[c - 32];
    else w += EXTRA[ch] ?? 556;
  }
  return (w / 1000) * size;
}

function wrap(text: string, maxW: number, size: number, bold: boolean, maxLines: number): string[] | null {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const next = cur ? `${cur} ${word}` : word;
    if (textWidth(next, size, bold) <= maxW) cur = next;
    else {
      if (!cur) return null;
      lines.push(cur);
      cur = word;
      if (textWidth(cur, size, bold) > maxW) return null;
    }
  }
  if (cur) lines.push(cur);
  return lines.length <= maxLines ? lines : null;
}

function ellipsize(text: string, maxW: number, size: number, bold: boolean) {
  if (textWidth(text, size, bold) <= maxW) return text;
  let t = text;
  while (t.length > 1 && textWidth(`${t}…`.replace("…", "..."), size, bold) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}...`;
}

// ---------- color ----------

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** `#rrggbb` / `#rgb` / `rrggbb` → normalised channels. Invalid input is black. */
export function parseHexColor(hex: string | null | undefined): Rgb {
  const raw = (hex ?? "").trim().replace(/^#/, "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [0, 0, 0];
  return [
    parseInt(full.slice(0, 2), 16) / 255,
    parseInt(full.slice(2, 4), 16) / 255,
    parseInt(full.slice(4, 6), 16) / 255,
  ];
}

/** Relative luminance, matching the thermal dither weighting. */
export const colorLuma = (c: Rgb) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/**
 * Base color shaded by a surface grayscale value (0 = dark .. 1 = light).
 *
 * Dark bases get a white ambient lift that grows with the surface brightness,
 * so a pure-black part still renders as a readable ramp of distinguishable
 * faces instead of a solid black silhouette.
 */
export function shadeColor(base: Rgb, shade: number): Rgb {
  const v = clamp01(shade);
  const k = 0.3 + 0.7 * v;
  // Dark bases get a white ambient highlight: without it every face of a black
  // part would print as the same solid black and the shape would be unreadable.
  // It stays well below mid-gray so a black part still reads as black.
  const lift = Math.pow(1 - clamp01(colorLuma(base)), 3) * (0.06 + 0.24 * v);
  return [clamp01(base[0] * k + lift), clamp01(base[1] * k + lift), clamp01(base[2] * k + lift)];
}

// ---------- drawing → prims ----------

export function drawingPrims(
  partId: string,
  box: { x: number; y: number; w: number; h: number },
  lineW: number,
  style: DrawStyle,
  color: string = DEFAULT_PART_COLOR,
  tint = false,
): Prim[] {
  const sharedArt = getCatalogArtwork(partId);
  const personalArt = getCustomArtForPart(partId);
  if (personalArt || isCustomId(partId) || sharedArt) {
    const art = personalArt ?? sharedArt ?? getCustomArt(partId);
    if (!art) return [];
    const k = Math.min(box.w / art.w, box.h / art.h);
    const w = art.w * k;
    const h = art.h * k;
    return [{ t: "image", x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h, src: art.src, print: art.print, pw: art.w, ph: art.h }];
  }
  const d = getDrawing(partId);
  return shapesPrims(d.shapes, box, lineW, style, color, tint);
}

/** Fits drawing shapes into `box`; shared by labels, thumbnails and admin previews. */
export function shapesPrims(
  shapes: Shape[],
  box: { x: number; y: number; w: number; h: number },
  lineW: number,
  style: DrawStyle,
  color: string = DEFAULT_PART_COLOR,
  tint = false,
): Prim[] {
  const base = parseHexColor(color);
  const bb = bbox(shapes);
  const s = Math.min(box.w / bb.w, box.h / bb.h);
  const ref = Math.min(box.w, box.h) / 4.2;
  const lw = lineW * Math.min(1, Math.max(0.28, s / ref));
  const ox = box.x + (box.w - bb.w * s) / 2 - bb.x * s;
  const oy = box.y + (box.h - bb.h * s) / 2 - bb.y * s;
  const out: Prim[] = [];
  for (const sh of shapes) {
    let fill = sh.fill;
    let stroke = sh.stroke;
    let fillRgb: Rgb | undefined;
    let strokeRgb: Rgb | undefined;
    if (style === "line" && sh.face) {
      if (fill !== null) fill = 1;
      if (stroke !== null && stroke > 0.001) stroke = 1;
    } else if (style === "color" && sh.face) {
      // Only surfaces take the chosen color. Cut-outs, hole interiors and
      // hard outline edges keep their existing grayscale treatment, so hard
      // edges stay black and hole shadows stay dark.
      if (fill !== null) fillRgb = shadeColor(base, fill);
      // `Drawing.face()` outlines a surface with its own tone; recolour those
      // strokes too. Hard black edges (stroke 0) are left alone.
      if (stroke !== null && fill !== null && Math.abs(stroke - fill) < 1e-9) {
        strokeRgb = shadeColor(base, stroke);
      }
    }
    if (tint && style === "shaded" && sh.face) {
      if (fill !== null) fillRgb = shadeColor(base, fill);
      if (stroke !== null && sh.fill !== null && Math.abs(stroke - sh.fill) < 1e-9) strokeRgb = shadeColor(base, stroke);
    } else if (tint && style === "line") {
      // White paper stays white; tint only the visible linework/shadows.
      const ink = (gray: number): Rgb => base.map((v) => gray + (1 - gray) * v) as Rgb;
      if (fill !== null && fill < 0.999) fillRgb = ink(fill);
      if (stroke !== null && stroke < 0.999) strokeRgb = ink(stroke);
    }
    const prim: Prim = {
      t: "path",
      pts: sh.pts.map(([x, y]) => [ox + x * s, oy + y * s] as V2),
      closed: sh.closed,
      fill,
      stroke,
      sw: lw * sh.w,
    };
    if (fillRgb) prim.fillRgb = fillRgb;
    if (strokeRgb) prim.strokeRgb = strokeRgb;
    out.push(prim);
  }
  return out;
}

export function rectPath(x: number, y: number, w: number, h: number): V2[] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

export function roundRect(x: number, y: number, w: number, h: number, r: number): V2[] {
  const pts: V2[] = [];
  const corners: [number, number, number][] = [
    [x + w - r, y + r, -Math.PI / 2],
    [x + w - r, y + h - r, 0],
    [x + r, y + h - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners)
    for (let k = 0; k <= 6; k++) {
      const a = a0 + (Math.PI / 2) * (k / 6);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  return pts;
}

// ---------- label layout ----------

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Border stroke width (mm) for the chosen weight. */
function borderStroke(s: Settings, lineW: number) {
  return lineW * 1.1 * BORDER_WIDTH[s.borderWidth ?? "regular"];
}

function geom(s: Settings) {
  const known = TAPES.find((t) => t.w === s.tape);
  // Recognised tape widths use the printer's printable band. Any other value
  // (stock labels injected via `settingsForOutput`) is a physical label height
  // and only needs a 1 mm safe inset on each edge.
  const ph = known ? known.printable : Math.max(1, s.tape - 2);
  const y0 = known ? (s.tape - ph) / 2 : 1;
  const pad = clamp(ph * 0.07, 0.35, 1.6);
  const lineW = clamp(ph * 0.022, 0.1, 0.32);
  const inset = stockOf(s.output) ? 1 : Math.min(0.35, pad * 0.5);
  // Keep all content inside the innermost border, including double borders,
  // plus the chosen Tight / Normal / Roomy gap.
  const sw = borderStroke(s, lineW);
  const padding = s.borderPadding ?? "normal";
  const gap = padding === "tight" ? 0.05 : padding === "roomy" ? 0.2 + clamp(ph * 0.08, 0.5, 2.5) : 0.2;
  const clearance = s.border ? inset + sw * 0.5 + (s.borderStyle === "double" ? sw * 2.5 : 0) + gap : 0;
  const shrink = s.border && padding === "tight" ? 0.75 : 1;
  const safePad = Math.max(pad * shrink, clearance);
  const padX = Math.max(1.2 * shrink, pad * 1.4 * shrink, s.border ? clearance + gap : 0);
  const ih = ph - safePad * 2;
  return { ph, y0, pad: safePad, padX, ih, lineW };
}

/**
 * Local label settings for the selected output.
 *
 * Tape/A4/Letter pass through unchanged so the user's tape + length choices
 * survive switching to a stock and back. Avery stocks resolve to a fixed
 * physical label box: `length` becomes the stock width and `tape` the stock
 * height (geometry treats unknown heights as label media).
 */
export function settingsForOutput(s: Settings): Settings {
  const stock = stockOf(s.output);
  if (!stock) return s;
  return { ...s, tape: stock.h as TapeWidth, lengthMode: "fixed", length: stock.w };
}

/** Media size of one label for the current output (mm). */
export function effectiveLabelSize(s: Settings, r?: Resolved): { w: number; h: number } {
  const stock = stockOf(s.output);
  if (stock) return { w: stock.w, h: stock.h };
  if (s.output === "tape") return { w: r ? labelLength(r, s) : s.lengthMode === "fixed" ? s.length : 0, h: s.tape };
  const sheet = SHEETS[s.output as SheetOutput];
  return { w: sheet.w, h: sheet.h };
}

// ---------- label elements ----------

/** Dimension token such as "2", "1.5", "2/3" or "1 2/3". */
const DIM = String.raw`\d+(?:\.\d+)?(?:\s+\d+\/\d+|\/\d+)?`;
const SIZE_RE = new RegExp(String.raw`\b${DIM}(?:\s*[x×]\s*${DIM}){1,2}\b`, "i");

/**
 * Split a catalog name into the element name and its stud dimensions:
 * "Plate 1 x 2 with Clip" -> { name: "Plate with Clip", size: "1 x 2" }.
 */
export function splitPartName(full: string): { name: string; size: string } {
  const text = full.trim();
  const m = SIZE_RE.exec(text);
  if (!m) return { name: text, size: "" };
  const size = m[0].replace(/\s*[x×]\s*/gi, " x ").replace(/\s+/g, " ").trim();
  const name = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`
    .replace(/\s+,/g, ",")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,]+|[\s,]+$/g, "");
  return { name, size };
}

/** Font size as a fraction of the printable inner height, before fitting. */
const TEXT_SCALE: Record<"name" | "size" | "number", Record<ElementSize, number>> = {
  name: { small: 0.3, medium: 0.4, large: 0.52 },
  size: { small: 0.3, medium: 0.4, large: 0.52 },
  number: { small: 0.24, medium: 0.32, large: 0.42 },
};
/** Drawing width (x inner height), height fraction and max share of label length. */
const DRAWING_SCALE: Record<ElementSize, { w: number; h: number; cap: number }> = {
  small: { w: 1.0, h: 0.72, cap: 0.34 },
  medium: { w: 1.45, h: 1, cap: 0.46 },
  large: { w: 1.9, h: 1, cap: 0.58 },
};

export function elementSizesOf(s: Settings): ElementSizes {
  return { ...DEFAULT_SETTINGS.elementSizes, ...(s.elementSizes ?? {}) };
}

interface Seg { text: string; size: number; bold: boolean; gray: number; underline?: boolean; rgb?: Rgb; swatch?: Rgb; swatchShape?: Settings["partColorSwatchShape"] }
type Row = Seg[];
const ROW_GAP = 0.3; // space between inline segments, x segment size
const swatchAdvance = (sg: Seg) => sg.size * (sg.swatchShape === "rectangle" ? 2.82 : 0.85);
const rowWidth = (row: Row) =>
  row.reduce((w, sg, i) => w + (sg.swatch ? swatchAdvance(sg) : textWidth(sg.text, sg.size, sg.bold)) + (i ? sg.size * ROW_GAP : 0), 0);
const rowSize = (row: Row) => Math.max(...row.map((sg) => sg.size));
const rowAdvance = (prev: number, cur: number) => prev * 0.3 + cur * 0.78;
/** Cap height of the first row to descender of the last row. */
function blockExtent(rows: Row[]) {
  if (!rows.length) return 0;
  let h = rowSize(rows[0]) * 0.72;
  for (let i = 1; i < rows.length; i++) h += rowAdvance(rowSize(rows[i - 1]), rowSize(rows[i]));
  return h + rowSize(rows[rows.length - 1]) * 0.22;
}

/**
 * Lay out the enabled text elements so the block fits `tw` x `ih` (mm).
 * Requested Small/Medium/Large ratios are kept; the whole block is scaled down
 * until it fits, and single-line elements shrink further only if too wide.
 */
function layoutText(r: Resolved, s: Settings, tw: number, ih: number, ph: number): Row[] {
  // Center Artwork hides text without touching the individual element switches.
  if (s.centerArtwork) return [];
  const sizes = elementSizesOf(s);
  const split = splitPartName(r.name);
  const name = s.showName ? (s.pluralType ? pluralizeType(split.name) : split.name) : "";
  const size = s.showSize ? split.size : "";
  const numberText = s.showNumber ? r.number.trim() : "";
  const partColor = s.showPartColor && numberText && /^#[0-9a-fA-F]{6}$/.test(s.partColor ?? "") ? s.partColor : "";
  const partColorName = partColor ? (s.partColorCustomName?.trim() || s.partColorName?.trim() || partColor) : "";
  const partColorRgb = partColor ? parseHexColor(partColor) : undefined;

  const partColorInk = partColorRgb && !isThermalOutput(s.output) ? partColorRgb : undefined;
  const partColorGray = partColorRgb ? colorLuma(partColorRgb) : 0;
  if (!name && !size && !numberText) return [];
  const enabled = { name: Boolean(name), size: Boolean(size), number: Boolean(numberText) };
  const first = enabled[s.emphasis] ? s.emphasis : name ? "name" : numberText ? "number" : "size";
  const numberFirst = first === "number";
  const sizeFirst = s.typePlacement === "right" || (s.typePlacement === undefined && first === "size");
  const base = {
    name: ih * TEXT_SCALE.name[sizes.name],
    size: ih * TEXT_SCALE.size[sizes.size],
    number: ih * TEXT_SCALE.number[sizes.number],
  };
  const others = (size ? 1 : 0) + (numberText ? 1 : 0);
  const maxLines = ph >= 8 ? (others ? 2 : 3) : 1;
  const widthFit = (text: string, sz: number, bold: boolean) =>
    Math.min(sz, (tw / Math.max(1e-6, textWidth(text, 1, bold))) * 0.999);
  const nameSeg = (text: string, sz: number): Seg => ({ text, size: sz, bold: true, gray: 0 });
  const sizeSeg = (sz: number): Seg => ({ text: size, size: sz, bold: true, gray: 0 });
  const order = (group: Row[], k: number) => {
    const numRow: Row[] = [];
    if (numberText) {
      const prefix = s.showNumberPrefix ? (s.numberPrefix ?? "Part #").trim() : "";
      const row: Row = [
        ...(prefix ? [{ text: prefix, size: base.number * k, bold: false, gray: 0.1 }] : []),
        { text: numberText, size: base.number * k, bold: s.numberBold ?? false, gray: 0.1, underline: s.numberUnderline ?? false },
      ];
      if (partColor && !s.partColorSwatch) {
        row.push({ text: partColorName, size: base.number * k, bold: s.partColorBold ?? false, gray: partColorGray, rgb: partColorInk, underline: s.partColorUnderline ?? false });
      }
      if (partColor && s.partColorSwatch) {
        row.push({ text: "", size: base.number * k, bold: false, gray: partColorGray, swatch: partColorInk ?? [partColorGray, partColorGray, partColorGray], swatchShape: s.partColorSwatchShape ?? "square" });
      }
      const fit = Math.min(1, tw * 0.999 / Math.max(1e-6, rowWidth(row)));
      numRow.push(row.map((sg) => ({ ...sg, size: sg.size * fit })));
    }
    return numberFirst ? [...numRow, ...group] : [...group, ...numRow];
  };

  let k = 1;
  for (let i = 0; i < 40; i++, k *= 0.93) {
    const candidates: Row[][] = [];
    if (name && size) {
      const inline: Row = sizeFirst ? [sizeSeg(base.size * k), nameSeg(name, base.name * k)] : [nameSeg(name, base.name * k), sizeSeg(base.size * k)];
      if (rowWidth(inline) <= tw) candidates.push(order([inline], k));
    }
    const lines = name ? wrap(name, tw, base.name * k, true, maxLines) : [];
    if (lines) {
      const group: Row[] = lines.map((t) => [nameSeg(t, base.name * k)]);
      if (size) {
        const sizeRow = [sizeSeg(widthFit(size, base.size * k, true))];
        if (sizeFirst) group.unshift(sizeRow); else group.push(sizeRow);
      }
      candidates.push(order(group, k));
    }
    const fit = candidates.find((rows) => blockExtent(rows) <= ih);
    if (fit) return fit;
  }
  // Fallback: one ellipsized name line, then hard-scale everything into the band.
  const group: Row[] = [];
  if (name) group.push([nameSeg(ellipsize(name, tw, base.name * k, true), base.name * k)]);
  if (size) {
    const sizeRow = [sizeSeg(widthFit(size, base.size * k, true))];
    if (sizeFirst) group.unshift(sizeRow); else group.push(sizeRow);
  }
  const rows = order(group, k);
  const h = blockExtent(rows);
  if (h <= ih) return rows;
  const f = ih / h;
  return rows.map((row) => row.map((sg) => ({ ...sg, size: sg.size * f })));
}

function drawingWidth(s: Settings, ih: number, length: number, padX: number) {
  const d = DRAWING_SCALE[elementSizesOf(s).drawing];
  return Number.isFinite(length) ? Math.min(ih * d.w, (length - padX * 2) * d.cap) : ih * d.w;
}

/** Catalog parts share barcode eligibility across rendering, preview and export. */
export function labelBarcode(r: Resolved, s: Settings): string {
  return s.showBarcode && !s.centerArtwork && !isCustomId(r.partId) && !isBrandId(r.partId) ? barcodeBits(r.number) : "";
}

const CAPTION_SEP = " · ";
/**
 * Barcode Only caption: title and number on one centred line. The number is
 * never shortened; the title is ellipsized first and dropped only if no room is left.
 */
function barcodeCaption(r: Resolved, s: Settings, available: number, size: number): string {
  const title = (s.barcodeShowTitle ?? true) ? r.name.trim() : "";
  const number = (s.barcodeShowNumber ?? true) ? r.number : "";
  if (!title) return number;
  if (!number) {
    const fitted = ellipsize(title, available, size, false);
    return textWidth(fitted, size, false) <= available ? fitted : "";
  }
  const full = `${title}${CAPTION_SEP}${number}`;
  if (textWidth(full, size, false) <= available) return full;
  const tail = `${CAPTION_SEP}${number}`;
  const budget = available - textWidth(tail, size, false);
  if (budget <= 0) return number;
  const shortTitle = ellipsize(title, budget, size, false);
  return textWidth(shortTitle, size, false) <= budget ? `${shortTitle}${tail}` : number;
}

/** Pure black vector bars with ten-module quiet zones on both sides. */
export function barcodePrims(bits: string, x: number, y: number, width: number, height: number): Prim[] {
  if (!bits) return [];
  const module = width / (bits.length + 20);
  const prims: Prim[] = [];
  // White backing keeps the quiet zones clear on previews and exports.
  prims.push({ t: "path", pts: rectPath(x, y, width, height), closed: true, fill: 1, stroke: null, sw: 0 });
  for (let i = 0; i < bits.length;) {
    if (bits[i] !== "1") { i++; continue; }
    const start = i;
    while (bits[i] === "1") i++;
    prims.push({ t: "path", pts: rectPath(x + (start + 10) * module, y, (i - start) * module, height), closed: true, fill: 0, stroke: null, sw: 0, crisp: true });
  }
  return prims;
}

export function labelLength(r: Resolved, s0: Settings): number {
  const s = withPartColor(r, s0);
  // The brand label always keeps its own compact length on tape.
  if (isBrandId(r.partId)) {
    const g = geom(s);
    return clamp(Math.ceil(g.padX * 2 + brandBlock(s, g.ih).w + 0.5), 14, 160);
  }
  if (s.lengthMode === "fixed") return s.length;
  const g = geom(s);
  if (s.showBarcode && s.barcodeOnly && labelBarcode(r, s)) {
    return clamp(Math.ceil(g.padX * 2 + (barcodeBits(r.number).length + 20) * 0.33), 14, 160);
  }
  if (s.centerArtwork) {
    // Artwork Only ignores saved text and QR settings without changing them.
    const art = s.showDrawing ? drawingWidth(s, g.ih, Infinity, g.padX) : 0;
    return clamp(Math.ceil(g.padX * 2 + art + 0.5), 14, 160);
  }
  const img = s.showDrawing ? drawingWidth(s, g.ih, Infinity, g.padX) + g.ih * 0.2 : 0;
  const rows = layoutText(r, s, 10000, g.ih, 0);
  const tw = rows.length ? Math.max(...rows.map(rowWidth)) : 0;
  // BrickLink QR codes only exist for catalog parts, never uploaded artwork.
  const qr = s.showQr && !isCustomId(r.partId) ? g.ih + Math.max(0.8, g.ih * 0.12) : 0;
  const bits = labelBarcode(r, s);
  const barcodeWidth = bits ? (bits.length + 20) * 0.25 : 0;
  return clamp(Math.ceil(g.padX * 2 + Math.max(img + tw + qr + 0.5, barcodeWidth)), 14, 160);
}

export function labelPrims(r: Resolved, s0: Settings, length: number, dx = 0, dy = 0, placeholderDrawing = false): Prim[] {
  const s = withPartColor(r, s0);
  const g = geom(s);
  const prims: Prim[] = [];
  if (s.labelColor === "partColor" && !isThermalOutput(s.output) && /^#[0-9a-fA-F]{6}$/.test(s.labelBackgroundColor ?? "")) {
    const bgRgb = parseHexColor(s.labelBackgroundColor);
    prims.push({
      t: "path",
      pts: rectPath(0, 0, length, s.tape),
      closed: true,
      fill: colorLuma(bgRgb),
      stroke: null,
      sw: 0,
      fillRgb: bgRgb,
    });
  }
  const top = g.y0 + g.pad;
  if (s.border) {
    // Precut stock labels need the same 1 mm safe inset as their content.
    const inset = stockOf(s.output) ? 1 : Math.min(0.35, clamp(g.ph * 0.07, 0.35, 1.6) * 0.5);
    const sw = borderStroke(s, g.lineW);
    const square = s.borderCorners === "square";
    // Equal corner rounding on both axes, so a wide label never looks elliptical.
    const radius = Math.max(0.1, Math.min(g.ph * 0.14, 2));
    const border = (extra: number): Prim => ({
      t: "path",
      pts: square
        ? rectPath(inset + 0.2 + extra, g.y0 + inset + extra, length - inset * 2 - 0.4 - extra * 2, g.ph - inset * 2 - extra * 2)
        : roundRect(inset + 0.2 + extra, g.y0 + inset + extra, length - inset * 2 - 0.4 - extra * 2, g.ph - inset * 2 - extra * 2, Math.max(0.1, radius - extra)),
      closed: true,
      fill: null,
      stroke: 0,
      sw,
      ...(!isThermalOutput(s.output) ? { strokeRgb: parseHexColor(s.borderColor ?? "#000000") } : {}),
      ...(s.borderStyle === "dotted" ? { dash: [sw, sw * 2.2] as [number, number] }
        : s.borderStyle === "dashed" ? { dash: [sw * 6, sw * 3] as [number, number] } : {}),
    });
    prims.push(border(0));
    if (s.borderStyle === "double") prims.push(border(sw * 2.5));
  }
  if (isBrandId(r.partId)) {
    prims.push(...brandPrims(s, g, length));
    return !dx && !dy ? prims : prims.map((p) => shiftPrim(p, dx, dy));
  }
  const bits = labelBarcode(r, s);
  if (bits && s.showBarcode && s.barcodeOnly) {
    const available = length - 2 * g.padX;
    const ink = s.customTextColor && !isThermalOutput(s.output) ? parseHexColor(s.textColor ?? "#000000") : undefined;
    const baseSize = Math.min(2.4, g.ih * 0.34 * 0.38);
    const maxCaptionSize = g.ih * 0.34;
    let fittedSize = Math.min(maxCaptionSize, baseSize * barcodeTextScale(s));
    // Keep the complete number visible even on very short labels; title fitting
    // and ellipsis are then evaluated at this final size.
    if (s.barcodeShowNumber ?? true) {
      const number = r.number;
      if (number) fittedSize = Math.min(fittedSize, available / textWidth(number, 1, false));
    }
    const caption = barcodeCaption(r, s, available, fittedSize);
    // A hidden caption gives the bars the full inner height.
    const headerHeight = caption ? g.ih * 0.34 : 0;
    const gap = caption ? g.ih * 0.06 : 0;
    const below = s.barcodeTextPlacement === "below";
    const captionTop = below ? top + g.ih - fittedSize : top;
    const barsTop = below ? top : top + headerHeight + gap;
    if (caption) {
      const width = textWidth(caption, fittedSize, false);
      prims.push({ t: "text", x: (length - width) / 2, y: captionTop + fittedSize * 0.8, size: fittedSize, bold: false, text: caption, gray: 0, ...(ink ? { rgb: ink } : {}) });
    }
    const width = Math.min(available, (bits.length + 20) * 0.33);
    prims.push(...barcodePrims(bits, (length - width) / 2, barsTop, width, g.ih - headerHeight - gap));
    return !dx && !dy ? prims : prims.map((p) => shiftPrim(p, dx, dy));
  }
  const fullInnerHeight = g.ih;
  const barcodeHeight = bits ? Math.min(10, fullInnerHeight * 0.34) : 0;
  const barcodeGap = bits ? Math.min(0.8, fullInnerHeight * 0.08) : 0;
  if (bits) {
    // Reserve a separate bottom band; artwork, text and QR never overlap it.
    g.ih -= barcodeHeight + barcodeGap;
    const available = length - 2 * g.padX;
    const width = Math.min(available, (bits.length + 20) * 0.33);
    prims.push(...barcodePrims(bits, (length - width) / 2, top + fullInnerHeight - barcodeHeight, width, barcodeHeight));
  }
  // Reserve the QR square before dividing the remaining width between drawing/text.
  const showQr = s.showQr && !s.centerArtwork && !isCustomId(r.partId);
  const qrSide = showQr ? Math.min(g.ih, (length - 2 * g.padX) * 0.38) : 0;
  const qrGap = showQr ? Math.min(Math.max(0.8, g.ih * 0.12), (length - 2 * g.padX) * 0.06) : 0;
  const qrSpace = qrSide + qrGap;
  const qrLeft = s.qrPlacement === "left";
  const qrCenter = s.qrPlacement === "center";
  const qrRight = showQr && !qrLeft && !qrCenter;
  const contentX = g.padX + (qrLeft ? qrSpace : 0);
  const contentEnd = length - g.padX - (qrRight ? qrSpace : 0);
  let textX = contentX;
  let textEnd = contentEnd;
  if (s.showDrawing) {
    const d = DRAWING_SCALE[elementSizesOf(s).drawing];
    // Artwork Only uses the full inner label width.
    const centerW = Math.max(0.1, length - 2 * g.padX - 2 * qrSpace);
    const imgW = s.centerArtwork ? Math.min(g.ih * d.w, centerW) : drawingWidth(s, g.ih, length - qrSpace, g.padX);
    // Right alignment pins the artwork to the right edge of the content area; text fills the left side.
    const artRight = !s.centerArtwork && s.artworkAlign === "right";
    const imgX = s.centerArtwork ? (length - imgW) / 2 : artRight ? contentEnd - imgW : contentX;
    const imgH = g.ih * d.h;
    if (placeholderDrawing) {
      const boxW = imgW * 0.78;
      const boxH = imgH * 0.62;
      prims.push({
        t: "path",
        pts: roundRect(imgX + (imgW - boxW) / 2, top + (g.ih - boxH) / 2, boxW, boxH, Math.min(boxH * 0.12, 0.8)),
        closed: true,
        fill: null,
        stroke: 0.55,
        sw: Math.max(0.12, g.lineW * 0.7),
        dash: [Math.max(0.3, g.lineW * 2), Math.max(0.25, g.lineW * 1.5)],
      });
    } else {
      const thermal = isThermalOutput(s.output);
      const style = thermal && s.style === "color" ? "line" : s.style;
      const color = style === "line" ? s.lineColor ?? "#000000" : style === "shaded" ? s.shadeColor ?? DEFAULT_PART_COLOR : s.drawingColor;
      prims.push(...drawingPrims(r.partId, { x: imgX, y: top + (g.ih - imgH) / 2, w: imgW, h: imgH }, g.lineW, style, color, !thermal));
    }
    const artGap = Math.min(g.ih * 0.2, (contentEnd - contentX) * 0.1);
    if (artRight) textEnd = imgX - artGap;
    else textX = contentX + imgW + artGap;
  }
  if (showQr) {
    const qrX = qrLeft ? g.padX : qrCenter ? textX : length - g.padX - qrSide;
    // Thermal output is single-ink: keep QR modules pure black there.
    const qrColor = isThermalOutput(s.output) ? undefined : s.qrColor ?? "#000000";
    prims.push(...qrPrims(r.number, qrX, top + (g.ih - qrSide) / 2, qrSide, qrColor, r.name));
    if (qrCenter) textX += qrSpace;
  }
  const tw = Math.max(0.1, textEnd - textX);
  const rows = layoutText(r, s, tw, g.ih, g.ph);
  // Optional custom ink for every text element; black stays the default.
  const textRgb = s.customTextColor && !isThermalOutput(s.output) ? parseHexColor(s.textColor ?? "#000000") : undefined;
  if (rows.length) {
    let base = top + g.ih / 2 - blockExtent(rows) / 2 + rowSize(rows[0]) * 0.72;
    rows.forEach((row, i) => {
      if (i) base += rowAdvance(rowSize(rows[i - 1]), rowSize(row));
      let x = textX + (bits ? Math.max(0, (tw - rowWidth(row)) / 2) : 0);
      row.forEach((sg, j) => {
        if (j) x += sg.size * ROW_GAP;
        const width = sg.swatch ? swatchAdvance(sg) : textWidth(sg.text, sg.size, sg.bold);
        if (sg.swatch) {
          const box = sg.size * 0.68;
          const swatchWidth = sg.swatchShape === "rectangle" ? sg.size * 2.82 : box;
          const swatchHeight = sg.swatchShape === "rectangle" ? sg.size * 0.46 : box;
          const left = x + (width - swatchWidth) / 2;
          const top = base - sg.size * 0.62 + (box - swatchHeight) / 2;
          const pts = sg.swatchShape === "circle"
            ? Array.from({ length: 32 }, (_, n) => {
              const angle = (2 * Math.PI * n) / 32;
              return [left + swatchWidth / 2 + Math.cos(angle) * swatchWidth / 2, top + swatchHeight / 2 + Math.sin(angle) * swatchHeight / 2] as [number, number];
            })
            : rectPath(left, top, swatchWidth, swatchHeight);
          prims.push({ t: "path", pts, closed: true, fill: sg.gray, stroke: null, sw: 0, ...(sg.swatch && !isThermalOutput(s.output) ? { fillRgb: sg.swatch } : {}) });
        } else {
          prims.push({ t: "text", x, y: base, size: sg.size, bold: sg.bold, text: sg.text, gray: sg.gray, ...((sg.rgb ?? textRgb) ? { rgb: sg.rgb ?? textRgb } : {}) });
        }
        if (sg.underline && !sg.swatch) {
          prims.push({ t: "path", pts: rectPath(x, base + sg.size * 0.1, width, sg.size * 0.055), closed: true, fill: sg.gray, stroke: null, sw: 0, ...((sg.rgb ?? textRgb) ? { fillRgb: sg.rgb ?? textRgb } : {}) });
        }
        x += width;
      });
    });
  }
  if (!dx && !dy) return prims;
  return prims.map((p) => shiftPrim(p, dx, dy));
}

/** Translate any primitive by (dx, dy) mm. */
export function shiftPrim(p: Prim, dx: number, dy: number): Prim {
  return p.t === "path" ? { ...p, pts: p.pts.map(([x, y]) => [x + dx, y + dy] as V2) } : { ...p, x: p.x + dx, y: p.y + dy };
}

// ---------- brand label ----------

export const BRAND_ID = "brand-bricklabelstudio";
export const BRAND_TEXT = "Printed at BrickLabelStudio.com";
export const BRAND_LABEL: Resolved = { partId: BRAND_ID, name: BRAND_TEXT, number: "" };
export const isBrandId = (id: string) => id === BRAND_ID;
/** Whether exports append the brand label (on by default). */
export const wantsBrandLabel = (s: Settings, labelCount: number) => labelCount > 0 && (s.brandLabel ?? true);

/** Logo mark + two text rows at scale `k`; mark and text are capped so tall media stay compact. */
function brandBlock(s: Settings, ih: number, k = 1) {
  const markH = Math.min(ih, 14) * k;
  const markW = (markH * BRAND_MARK.w) / BRAND_MARK.h;
  const gap = markH * 0.18;
  const t2 = Math.min(ih * 0.46, 4.5) * k;
  const t1 = t2 * 0.8;
  const thermal = isThermalOutput(s.output);
  const rows: Row[] = [
    [{ text: "Printed at", size: t1, bold: false, gray: thermal ? 0 : 0.35 }],
    [{ text: "BrickLabelStudio.com", size: t2, bold: true, gray: 0 }],
  ];
  const tw = Math.max(...rows.map(rowWidth));
  return { markW, markH, gap, rows, w: markW + gap + tw };
}

function brandPrims(s: Settings, g: ReturnType<typeof geom>, length: number): Prim[] {
  const avail = Math.max(0.1, length - g.padX * 2);
  let b = brandBlock(s, g.ih);
  if (b.w > avail) b = brandBlock(s, g.ih, avail / b.w);
  const x0 = (length - b.w) / 2;
  const mid = g.y0 + g.ph / 2;
  // Single-ink printers get crisp line art instead of a muddy dithered color logo.
  const mark = isThermalOutput(s.output) ? BRAND_MARK.thermal : BRAND_MARK.src;
  const prims: Prim[] = [{
    t: "image",
    x: x0,
    y: mid - b.markH / 2,
    w: b.markW,
    h: b.markH,
    src: mark,
    print: mark,
    pw: BRAND_MARK.w,
    ph: BRAND_MARK.h,
  }];
  const textRgb = s.customTextColor && !isThermalOutput(s.output) ? parseHexColor(s.textColor ?? "#000000") : undefined;
  let base = mid - blockExtent(b.rows) / 2 + rowSize(b.rows[0]) * 0.72;
  b.rows.forEach((row, i) => {
    if (i) base += rowAdvance(rowSize(b.rows[i - 1]), rowSize(row));
    const sg = row[0];
    prims.push({ t: "text", x: x0 + b.markW + b.gap, y: base, size: sg.size, bold: sg.bold, text: sg.text, gray: sg.gray, ...(textRgb ? { rgb: textRgb } : {}) });
  });
  return prims;
}

export function expand(items: QueueItem[]): Resolved[] {
  const out: Resolved[] = [];
  for (const it of items) for (let i = 0; i < Math.max(1, it.qty); i++) out.push(resolve(it));
  return out;
}

const SHEETS: Record<SheetOutput, { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 },
};

/** Brother P-touch practical continuous strip limit (mm). */
export const MAX_TAPE_STRIP = 1000;
/** Gap between separate labels on a continuous strip (mm). */
export const TAPE_GAP = 3;

/**
 * Concatenate independent tape labels into one continuous strip: same height,
 * exact per-label length, 3 mm clear gap, quantities preserved. No border or
 * cut guides are added — only primitives the caller already produced.
 */
export function composeTapePages(pages: Page[]): Page[] {
  if (pages.length === 0) return [];
  const h = pages[0].h;
  if (pages.some((p) => Math.abs(p.h - h) > 1e-6)) throw new Error("composeTapePages: all labels must share one height");
  const total = pages.reduce((sum, p) => sum + p.w, 0) + TAPE_GAP * (pages.length - 1);
  if (total > MAX_TAPE_STRIP) {
    throw new Error(
      `Continuous tape strip would be ${Math.round(total)} mm, over the ${MAX_TAPE_STRIP} mm limit for P-touch tape. ` +
        "Reduce the label quantity, shorten labels, or export one label per sheet (Tape layout: separate).",
    );
  }
  const prims: Prim[] = [];
  let x = 0;
  for (const page of pages) {
    for (const p of page.prims) {
      prims.push(shiftPrim(p, x, 0));
    }
    x += page.w + TAPE_GAP;
  }
  return [{ w: total, h, prims }];
}

function sheetPage(stock: Stock, labels: Resolved[], s: Settings): Page {
  const prims: Prim[] = [];
  labels.forEach((r, i) => {
    const x = (stock.x0 ?? 0) + (i % (stock.cols ?? 1)) * (stock.dx ?? stock.w);
    const y = (stock.y0 ?? 0) + Math.floor(i / (stock.cols ?? 1)) * (stock.dy ?? stock.h);
    prims.push(...labelPrims(r, s, stock.w, x, y));
  });
  return { w: stock.pageW ?? SHEETS.letter.w, h: stock.pageH ?? SHEETS.letter.h, prims };
}

export function buildPages(items: QueueItem[], settings: Settings): Page[] {
  const s = settingsForOutput(settings);
  const labels = expand(items);
  const brand = wantsBrandLabel(s, labels.length);
  if (brand) labels.push(BRAND_LABEL);
  if (s.output === "tape") {
    const pages = labels.map((r) => {
      const len = labelLength(r, s);
      return { w: len, h: s.tape, prims: labelPrims(r, s, len) };
    });
    return s.tapeLayout === "continuous" ? composeTapePages(pages) : pages;
  }

  const stock = stockOf(s.output);
  if (stock) {
    // Precut stock: labels are placed but never outlined — no cut guides.
    if (stock.roll) {
      return labels.map((r) => ({ w: stock.w, h: stock.h, prims: labelPrims(r, s, stock.w) }));
    }
    const per = (stock.cols ?? 1) * (stock.rows ?? 1);
    const pages: Page[] = [];
    for (let p = 0; p < labels.length; p += per) pages.push(sheetPage(stock, labels.slice(p, p + per), s));
    return pages;
  }

  const sheet = SHEETS[s.output as SheetOutput];
  // The brand label shrinks to the sheet's shared length instead of widening it.
  const len = Math.min(sheet.w - 20, labels.reduce((m, r) => (isBrandId(r.partId) ? m : Math.max(m, labelLength(r, settings))), 14));
  const margin = 10;
  const gap = 3;
  const cols = Math.max(1, Math.floor((sheet.w - margin * 2 + gap) / (len + gap)));
  const rows = Math.max(1, Math.floor((sheet.h - margin * 2 + gap) / (s.tape + gap)));
  const per = cols * rows;
  const usedW = cols * len + (cols - 1) * gap;
  const left = (sheet.w - usedW) / 2;
  const pages: Page[] = [];
  for (let p = 0; p < labels.length; p += per) {
    const prims: Prim[] = [];
    labels.slice(p, p + per).forEach((r, i) => {
      const x = left + (i % cols) * (len + gap);
      const y = margin + Math.floor(i / cols) * (s.tape + gap);
      prims.push({
        t: "path",
        pts: roundRect(x, y, len, s.tape, 0.8),
        closed: true,
        fill: null,
        stroke: 0.62,
        sw: 0.15,
        dash: [1, 0.8],
      });
      prims.push(...labelPrims(r, s, len, x, y));
    });
    pages.push({ w: sheet.w, h: sheet.h, prims });
  }
  return pages;
}
