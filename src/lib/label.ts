import { bbox, type V2 } from "./geometry";
import { PART_MAP, getDrawing } from "./parts";

/** Normalised colour channels, 0 (black) .. 1 (white). */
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
      /** Full-colour fill. Renderers prefer this over the grayscale `fill`. */
      fillRgb?: Rgb;
      /** Full-colour stroke. Renderers prefer this over the grayscale `stroke`. */
      strokeRgb?: Rgb;
    }
  | { t: "text"; x: number; y: number; size: number; bold: boolean; text: string; gray: number };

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
export type StockId = "avery5167" | "avery5260" | "avery4150";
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
  avery4150: {
    name: "Avery 4150 · 3½ × 1⅛ in roll",
    w: inch(3.5),
    h: inch(1.125),
    roll: true,
  },
};

export type TapeLayout = "separate" | "continuous";

/** Default Full Color part colour: LEGO Light Bluish Gray. */
export const DEFAULT_PART_COLOR = "#a0a5a9";

export interface Settings {
  tape: TapeWidth;
  lengthMode: "auto" | "fixed";
  length: number;
  style: DrawStyle;
  /** `style: "color"` base colour, `#rrggbb`. */
  drawingColor: string;
  emphasis: "name" | "number";
  showDrawing: boolean;
  showName: boolean;
  showNumber: boolean;
  border: boolean;
  textScale: number;
  output: Output;
  /** Tape only: one sheet per label, or a single continuous strip. */
  tapeLayout: TapeLayout;
}

export const DEFAULT_SETTINGS: Settings = {
  tape: 12,
  lengthMode: "fixed",
  length: 42,
  style: "shaded",
  drawingColor: DEFAULT_PART_COLOR,
  emphasis: "name",
  showDrawing: true,
  showName: true,
  showNumber: true,
  border: false,
  textScale: 1,
  output: "tape",
  tapeLayout: "separate",
};

export function stockOf(output: Output): Stock | null {
  return output === "avery5167" || output === "avery5260" || output === "avery4150" ? STOCKS[output] : null;
}

export interface QueueItem {
  uid: string;
  partId: string;
  qty: number;
  name?: string;
  number?: string;
}

export interface Resolved {
  partId: string;
  name: string;
  number: string;
}

export function resolve(item: QueueItem): Resolved {
  const p = PART_MAP.get(item.partId);
  return {
    partId: item.partId,
    name: item.name ?? p?.name ?? "Custom part",
    number: item.number ?? p?.id ?? item.partId,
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

// ---------- colour ----------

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
 * Base colour shaded by a surface grayscale value (0 = dark .. 1 = light).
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
): Prim[] {
  const base = parseHexColor(color);
  const d = getDrawing(partId);
  const bb = bbox(d.shapes);
  const s = Math.min(box.w / bb.w, box.h / bb.h);
  const ref = Math.min(box.w, box.h) / 4.2;
  const lw = lineW * Math.min(1, Math.max(0.28, s / ref));
  const ox = box.x + (box.w - bb.w * s) / 2 - bb.x * s;
  const oy = box.y + (box.h - bb.h * s) / 2 - bb.y * s;
  const out: Prim[] = [];
  for (const sh of d.shapes) {
    let fill = sh.fill;
    let stroke = sh.stroke;
    let fillRgb: Rgb | undefined;
    let strokeRgb: Rgb | undefined;
    if (style === "line" && sh.face) {
      if (fill !== null) fill = 1;
      if (stroke !== null && stroke > 0.001) stroke = 1;
    } else if (style === "color" && sh.face) {
      // Only surfaces take the chosen colour. Cut-outs, hole interiors and
      // hard outline edges keep their existing grayscale treatment, so hard
      // edges stay black and hole shadows stay dark.
      if (fill !== null) fillRgb = shadeColor(base, fill);
      // `Drawing.face()` outlines a surface with its own tone; recolour those
      // strokes too. Hard black edges (stroke 0) are left alone.
      if (stroke !== null && fill !== null && Math.abs(stroke - fill) < 1e-9) {
        strokeRgb = shadeColor(base, stroke);
      }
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

function geom(s: Settings) {
  const known = TAPES.find((t) => t.w === s.tape);
  // Recognised tape widths use the printer's printable band. Any other value
  // (stock labels injected via `settingsForOutput`) is a physical label height
  // and only needs a 1 mm safe inset on each edge.
  const ph = known ? known.printable : Math.max(1, s.tape - 2);
  const y0 = known ? (s.tape - ph) / 2 : 1;
  const pad = clamp(ph * 0.07, 0.35, 1.6);
  const padX = Math.max(1.2, pad * 1.4);
  const ih = ph - pad * 2;
  return { ph, y0, pad, padX, ih, lineW: clamp(ph * 0.022, 0.1, 0.32) };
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

function textParts(r: Resolved, s: Settings) {
  const nameOn = s.showName && r.name.trim().length > 0;
  const numOn = s.showNumber && r.number.trim().length > 0;
  let primary: string | null;
  let secondary: string | null;
  if (s.emphasis === "name") {
    primary = nameOn ? r.name : numOn ? r.number : null;
    secondary = nameOn && numOn ? r.number : null;
  } else {
    primary = numOn ? r.number : nameOn ? r.name : null;
    secondary = nameOn && numOn ? r.name : null;
  }
  return { primary, secondary };
}

export function labelLength(r: Resolved, s: Settings): number {
  if (s.lengthMode === "fixed") return s.length;
  const g = geom(s);
  const { primary, secondary } = textParts(r, s);
  const img = s.showDrawing ? g.ih * 1.45 + g.ih * 0.2 : 0;
  const P = g.ih * (secondary ? 0.4 : 0.52) * s.textScale;
  const S = g.ih * 0.3 * s.textScale;
  const tw = Math.max(primary ? textWidth(primary, P, true) : 0, secondary ? textWidth(secondary, S, false) : 0);
  return clamp(Math.ceil(g.padX * 2 + img + tw + 0.5), 14, 160);
}

export function labelPrims(r: Resolved, s: Settings, length: number, dx = 0, dy = 0): Prim[] {
  const g = geom(s);
  const prims: Prim[] = [];
  const top = g.y0 + g.pad;
  if (s.border) {
    // Precut stock labels need the same 1 mm safe inset as their content.
    const inset = stockOf(s.output) ? 1 : Math.min(0.35, g.pad * 0.5);
    prims.push({
      t: "path",
      pts: roundRect(inset + 0.2, g.y0 + inset, length - inset * 2 - 0.4, g.ph - inset * 2, Math.min(g.ph * 0.14, 2)),
      closed: true,
      fill: null,
      stroke: 0,
      sw: g.lineW * 1.1,
    });
  }
  let textX = g.padX;
  if (s.showDrawing) {
    const imgW = Math.min(g.ih * 1.45, (length - g.padX * 2) * 0.46);
    prims.push(...drawingPrims(r.partId, { x: g.padX, y: top, w: imgW, h: g.ih }, g.lineW, s.style, s.drawingColor));
    textX = g.padX + imgW + g.ih * 0.2;
  }
  const tw = Math.max(1, length - g.padX - textX);
  const { primary, secondary } = textParts(r, s);
  if (primary) {
    const Pmax = g.ih * (secondary ? 0.42 : 0.55) * s.textScale;
    const Smax = g.ih * 0.3 * s.textScale;
    const maxLines = g.ph >= 8 ? (secondary ? 2 : 3) : 1;
    let P = Pmax;
    let S = Smax;
    let lines: string[] | null = null;
    for (let i = 0; i < 24; i++) {
      S = Math.min(Smax, P * 0.82);
      if (secondary) S = Math.min(S, (tw / Math.max(1e-6, textWidth(secondary, 1, false))) * 0.98);
      const L = wrap(primary, tw, P, true, maxLines);
      const h = L ? P * 0.72 + (L.length - 1) * P * 1.08 + (secondary ? S * 1.4 : 0) : Infinity;
      if (L && h <= g.ih * 1.02) {
        lines = L;
        break;
      }
      P *= 0.93;
    }
    if (!lines) {
      P = Math.min(P, Pmax);
      lines = [ellipsize(primary, tw, P, true)];
      if (secondary) S = Math.min(Smax, P * 0.82);
    }
    // Vertical extent includes the secondary line's descender, so the block
    // keeps >=1 mm inset inside small stock labels.
    const extent = (p: number, sec: number) =>
      p * 0.72 + (lines.length - 1) * p * 1.08 + (secondary ? sec * 1.4 + sec * 0.25 : 0);
    let blockH = extent(P, S);
    // Hard fit: with large textScale the block can exceed the printable band.
    // Scale both sizes (never re-wrap, so the lines still fit horizontally).
    if (blockH > g.ih) {
      const f = g.ih / blockH;
      P *= f;
      S *= f;
      blockH = extent(P, S);
    }
    let base = g.y0 + g.ph / 2 - blockH / 2 + P * 0.72;
    for (const line of lines) {
      prims.push({ t: "text", x: textX, y: base, size: P, bold: true, text: line, gray: 0 });
      base += P * 1.08;
    }
    if (secondary) {
      base += S * 1.4 - P * 1.08;
      prims.push({ t: "text", x: textX, y: base, size: S, bold: false, text: ellipsize(secondary, tw, S, false), gray: 0.1 });
    }
  }
  if (!dx && !dy) return prims;
  return prims.map((p) =>
    p.t === "text" ? { ...p, x: p.x + dx, y: p.y + dy } : { ...p, pts: p.pts.map(([x, y]) => [x + dx, y + dy] as V2) },
  );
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
      prims.push(
        p.t === "text" ? { ...p, x: p.x + x } : { ...p, pts: p.pts.map(([px, py]) => [px + x, py] as V2) },
      );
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
  const len = Math.min(sheet.w - 20, labels.reduce((m, r) => Math.max(m, labelLength(r, settings)), 14));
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
