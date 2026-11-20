import type { Page, Prim } from "./label";

/**
 * Native Brother P-touch `.lbx` writer.
 *
 * An .lbx file is a ZIP archive holding:
 *   label.xml    layout + objects (Brother LBX XML schema, version 1.1)
 *   prop.xml     metadata
 *   ObjectN.bmp  embedded rasters (one per sheet here: the path primitives)
 *
 * Verified against real files:
 *  - https://github.com/Alecto3-D/brother-p-touch-editor-format (label.xml/prop.xml)
 *  - bil-lbx fixtures (12 mm tape: paper width=33.6pt landscape, height=length,
 *    autoLength=false; objects address x=along the tape, y=across the tape)
 *
 * Text is written as native `text:text` so it stays searchable/editable in
 * P-touch Editor. Everything else (part drawings, borders) is rasterized into
 * a single 24-bit BMP per sheet, placed underneath the text objects.
 *
 * Only `import type` is used for project modules, so this file runs unchanged
 * under `node --experimental-strip-types` (see tests/lbx.test.mts).
 */

export const PT_PER_MM = 72 / 25.4;

/** Schema namespaces, verbatim from a P-touch Editor file. */
export const LBX_NS = {
  pt: "http://schemas.brother.info/ptouch/2007/lbx/main",
  style: "http://schemas.brother.info/ptouch/2007/lbx/style",
  text: "http://schemas.brother.info/ptouch/2007/lbx/text",
  draw: "http://schemas.brother.info/ptouch/2007/lbx/draw",
  image: "http://schemas.brother.info/ptouch/2007/lbx/image",
  barcode: "http://schemas.brother.info/ptouch/2007/lbx/barcode",
  database: "http://schemas.brother.info/ptouch/2007/lbx/database",
  table: "http://schemas.brother.info/ptouch/2007/lbx/table",
  meta: "http://schemas.brother.info/ptouch/2007/lbx/meta",
} as const;

/** Tape width (pt) -> Brother paper `format` code, from bil-lbx / real files. */
const TAPE_FORMATS: { pt: number; format: number }[] = [
  { pt: 10, format: 257 }, // 3.5 mm
  { pt: 17, format: 258 }, // 6 mm
  { pt: 25.5, format: 264 }, // 9 mm
  { pt: 33.6, format: 259 }, // 12 mm
  { pt: 51, format: 260 }, // 18 mm
  { pt: 68, format: 261 }, // 24 mm
  { pt: 102, format: 262 }, // 36 mm
];

/** Leader/trailer and side margins P-touch writes for tape labels (pt). */
const TAPE_MARGIN_ALONG = 5.6;
const TAPE_MARGIN_ACROSS = 2.8;

/** Above this page height (mm) a page is treated as a sheet, not a tape. */
const TAPE_MAX_MM = 40;

const PRINTER_ID = 30256;
const PRINTER_NAME = "Brother PT-P710BT";

// ---------------------------------------------------------------- formatting

/** Fixed-point trim, at most 3 decimals: "33.6pt". */
function num(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const s = (Math.round(n * 1000) / 1000).toFixed(3);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

const pt = (mm: number) => `${num(mm * PT_PER_MM)}pt`;

/** XML attribute/text escaping (also strips XML-illegal control chars). */
export function xmlEscape(s: string): string {
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) continue;
    switch (ch) {
      case "&":
        out += "&amp;";
        break;
      case "<":
        out += "&lt;";
        break;
      case ">":
        out += "&gt;";
        break;
      case '"':
        out += "&quot;";
        break;
      case "'":
        out += "&apos;";
        break;
      default:
        out += ch;
    }
  }
  return out;
}

/**
 * Character count recorded in `<text:stringItem charLen>`. P-touch (and the
 * only known writer, bil-lbx) counts UTF-16 code units, so astral characters
 * count twice.
 */
export function charLen(text: string): number {
  return text.length;
}

type Attrs = Record<string, string | number | boolean | undefined>;

function tag(name: string, attrs: Attrs = {}, children?: string): string {
  let a = "";
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined) continue;
    a += ` ${k}="${typeof v === "boolean" ? String(v) : xmlEscape(String(v))}"`;
  }
  return children === undefined ? `<${name}${a}/>` : `<${name}${a}>${children}</${name}>`;
}

// ------------------------------------------------------------------ ZIP (STORED)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

/** Standard CRC-32 (IEEE 802.3), as used by ZIP. */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

// 1980-01-01 00:00:00, so archives are byte-for-byte deterministic.
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

/** Minimal deterministic ZIP writer: no compression, no data descriptors. */
export function zipStore(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: { header: Uint8Array; body: Uint8Array }[] = [];
  let offset = 0;
  const central: Uint8Array[] = [];

  for (const e of entries) {
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, 0, true); // method: stored
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, e.data.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);
    parts.push({ header: local, body: e.data });

    const cen = new Uint8Array(46 + name.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true); // version needed
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, e.data.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk
    cv.setUint16(36, 0, true); // internal attrs
    cv.setUint32(38, 0, true); // external attrs
    cv.setUint32(42, offset, true);
    cen.set(name, 46);
    central.push(cen);

    offset += local.length + e.data.length;
  }

  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const { header, body } of parts) {
    out.set(header, p);
    p += header.length;
    out.set(body, p);
    p += body.length;
  }
  for (const c of central) {
    out.set(c, p);
    p += c.length;
  }
  out.set(eocd, p);
  return out;
}

// ------------------------------------------------------------------ BMP writer

/**
 * 24-bit, bottom-up, uncompressed BMP from RGBA pixels.
 * 24bpp is the safest depth: no alpha channel, so P-touch renders it as an
 * opaque raster (empirically verified in bil-lbx's compat matrix).
 */
export function encodeBmp24(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
): Uint8Array<ArrayBuffer> {
  const rowBytes = Math.ceil((width * 3) / 4) * 4;
  const pixelBytes = rowBytes * height;
  const out = new Uint8Array(54 + pixelBytes);
  const dv = new DataView(out.buffer);
  out[0] = 0x42; // 'B'
  out[1] = 0x4d; // 'M'
  dv.setUint32(2, 54 + pixelBytes, true);
  dv.setUint32(10, 54, true); // pixel data offset
  dv.setUint32(14, 40, true); // BITMAPINFOHEADER
  dv.setInt32(18, width, true);
  dv.setInt32(22, height, true); // positive: bottom-up (top-down crashes P-touch)
  dv.setUint16(26, 1, true); // planes
  dv.setUint16(28, 24, true); // bpp
  dv.setUint32(34, pixelBytes, true);
  dv.setInt32(38, 2835, true); // 72 dpi x
  dv.setInt32(42, 2835, true); // 72 dpi y
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * width * 4;
    let dst = 54 + y * rowBytes;
    for (let x = 0; x < width; x++) {
      const i = src + x * 4;
      out[dst++] = rgba[i + 2]; // B
      out[dst++] = rgba[i + 1]; // G
      out[dst++] = rgba[i]; // R
    }
  }
  return out;
}

// ------------------------------------------------------------------- geometry

function pageIsTape(page: Page): boolean {
  return page.h <= TAPE_MAX_MM;
}

/** Paper geometry in pt, in sheet-document order. */
export function paperFor(page: Page): {
  width: number;
  height: number;
  orientation: "landscape" | "portrait";
  format: number | "";
  margins: { left: number; top: number; right: number; bottom: number };
} {
  const w = page.w * PT_PER_MM;
  const h = page.h * PT_PER_MM;
  if (pageIsTape(page)) {
    // Landscape: paper width = tape width (page height), paper height = label
    // length (page width). Verified against real 12 mm files: width=33.6pt.
    let best: { pt: number; format: number } | undefined;
    for (const t of TAPE_FORMATS) {
      if (!best || Math.abs(t.pt - h) < Math.abs(best.pt - h)) best = t;
    }
    const matched = best && Math.abs(best.pt - h) < 1.5 ? best : undefined;
    // P-touch writes the nominal tape width (12 mm -> 33.6pt, not 34.016pt),
    // so snap to the standard width when the page matches a real tape.
    return {
      width: matched ? matched.pt : h,
      height: w,
      orientation: "landscape",
      format: matched ? matched.format : "",
      margins: {
        left: TAPE_MARGIN_ACROSS,
        top: TAPE_MARGIN_ALONG,
        right: TAPE_MARGIN_ACROSS,
        bottom: TAPE_MARGIN_ALONG,
      },
    };
  }
  return {
    width: w,
    height: h,
    orientation: "portrait",
    format: "",
    margins: { left: TAPE_MARGIN_ACROSS, top: TAPE_MARGIN_ACROSS, right: TAPE_MARGIN_ACROSS, bottom: TAPE_MARGIN_ACROSS },
  };
}

/** Arial-ish advance widths (em) for text box sizing; LEFT aligned, no clip. */
function advanceEm(ch: string): number {
  if (ch === " ") return 0.278;
  if ("ilj|.,:;'`!".includes(ch)) return 0.278;
  if ("MWmw@".includes(ch)) return 0.889;
  if ("ftr()[]{}\"".includes(ch)) return 0.39;
  if (ch >= "0" && ch <= "9") return 0.556;
  if (ch >= "A" && ch <= "Z") return 0.667;
  return 0.556;
}

function estimateWidthPt(text: string, size: number): number {
  let em = 0;
  for (const ch of text) em += advanceEm(ch);
  return em * size;
}

/**
 * Arial ascender (hhea 1854 / 2048 em). Used to turn a baseline (the PDF /
 * canvas convention the Page prims use) into an LBX text-box top.
 */
const ASCENT_EM = 0.905;

// ------------------------------------------------------------------ XML parts

function objectStyle(
  x: number,
  y: number,
  width: number,
  height: number,
  name: string,
  lock: number,
  pen?: Prim,
): string {
  return tag(
    "pt:objectStyle",
    {
      x: pt(x),
      y: pt(y),
      width: pt(width),
      height: pt(height),
      backColor: "#FFFFFF",
      backPrintColorNumber: "0",
      ropMode: "COPYPEN",
      angle: 0,
      anchor: "TOPLEFT",
      flip: "NONE",
    },
    tag("pt:pen", {
      style: "NULL",
      widthX: pen ? `${num(Math.max(0.1, pen.t === "path" ? pen.sw : 0.5) * PT_PER_MM)}pt` : "0.5pt",
      widthY: "0.5pt",
      color: "#000000",
      printColorNumber: "1",
    }) +
      tag("pt:brush", { style: "NULL", color: "#000000", printColorNumber: "1", id: "0" }) +
      tag("pt:expanded", {
        objectName: name,
        ID: "0",
        lock,
        templateMergeTarget: "LABELLIST",
        templateMergeType: "NONE",
        templateMergeID: "0",
        linkStatus: "NONE",
        linkID: "0",
      }),
  );
}

function grayHex(gray: number): string {
  const v = Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, gray)) * 255)));
  const h = v.toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
}

/** LBX text ink: the RGB colour when the renderer supplied one, else the gray tone. */
function rgbHex(c: readonly [number, number, number]): string {
  const ch = (v: number) => Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 255).toString(16).padStart(2, "0");
  return `#${ch(c[0])}${ch(c[1])}${ch(c[2])}`;
}

function textObject(p: Extract<Prim, { t: "text" }>, index: number): string {
  const size = p.size * PT_PER_MM;
  const lines = p.text.split("\n");
  const lineH = size * 1.28;
  const top = p.y * PT_PER_MM - ASCENT_EM * size;
  const width = Math.max(
    p.size * PT_PER_MM,
    Math.max(...lines.map((l) => estimateWidthPt(l, size))) + size * 0.35,
  );
  const height = lineH * lines.length;
  const color = p.rgb ? rgbHex(p.rgb) : grayHex(p.gray);
  const weight = p.bold ? 700 : 400;

  const logFont = tag("text:logFont", {
    name: "Arial",
    width: 0,
    italic: false,
    weight,
    charSet: 0,
    pitchAndFamily: 2,
  });
  const fontExt = (orgSize: string) =>
    tag("text:fontExt", {
      effect: "NOEFFECT",
      underline: 0,
      strikeout: 0,
      size: `${num(size)}pt`,
      orgSize,
      textColor: color,
      textPrintColorNumber: "1",
    });
  const fontInfo = (orgSize: string) => tag("text:ptFontInfo", {}, logFont + fontExt(orgSize));

  const items: string[] = [];
  lines.forEach((line, i) => {
    if (i > 0) items.push(tag("text:stringItem", { charLen: 1 }, fontInfo(`${num(size)}pt`)));
    items.push(tag("text:stringItem", { charLen: charLen(line) }, fontInfo(`${num(size)}pt`)));
  });

  return tag(
    "text:text",
    {},
    objectStyle(p.x, top / PT_PER_MM, width / PT_PER_MM, height / PT_PER_MM, `Text${index}`, 0) +
      fontInfo(`${num(size)}pt`) +
      tag("text:textControl", {
        control: "FREE",
        clipFrame: false,
        aspectNormal: true,
        shrink: false,
        autoLF: false,
        avoidImage: false,
      }) +
      tag("text:textAlign", {
        horizontalAlignment: "LEFT",
        verticalAlignment: "TOP",
        inLineAlignment: "BASELINE",
      }) +
      tag("text:textStyle", {
        vertical: false,
        nullBlock: false,
        charSpace: 0,
        lineSpace: 0,
        orgPoint: `${num(size)}pt`,
        combinedChars: false,
      }) +
      tag("pt:data", {}, xmlEscape(p.text)) +
      items.join(""),
  );
}

function imageObject(page: Page, fileName: string, index: number): string {
  // Match the paper box so the raster does not stick out past the tape edge
  // when the page height is snapped to a nominal tape width.
  const paper = paperFor(page);
  const w = page.w;
  const h = (paper.orientation === "landscape" ? paper.width : paper.height) / PT_PER_MM;
  return tag(
    "image:image",
    {},
    objectStyle(0, 0, w, h, `Image${index}`, 2) +
      tag(
        "image:imageStyle",
        { originalName: fileName, alignInText: "NONE", firstMerge: true, IpName: "", fileName },
        tag("image:transparent", { flag: false, color: "#FFFFFF" }) +
          tag("image:trimming", {
            flag: false,
            shape: "RECTANGLE",
            trimOrgX: "0pt",
            trimOrgY: "0pt",
            trimOrgWidth: "0pt",
            trimOrgHeight: "0pt",
          }) +
          tag("image:orgPos", { x: pt(0), y: pt(0), width: pt(w), height: pt(h) }) +
          tag("image:effect", { effect: "MONO", brightness: 50, contrast: 50, photoIndex: "4" }) +
          tag("image:mono", {
            operationKind: "BINARY",
            reverse: "0",
            ditherKind: "MESH",
            threshold: 128,
            gamma: 100,
            ditherEdge: "0",
            rgbconvProportionRed: 30,
            rgbconvProportionGreen: 59,
            rgbconvProportionBlue: 11,
            rgbconvProportionReversed: 0,
          }),
      ),
  );
}

function sheetXml(page: Page, index: number, imageFile: string | undefined): string {
  const paper = paperFor(page);
  // The printable band runs x = along the label, y = across the tape; the
  // margins follow the paper box, so left/right inset the across axis.
  const bgX = paper.margins.left;
  const bgY = paper.margins.left;
  const bgW = Math.max(0, (paper.orientation === "landscape" ? paper.height : paper.width) - 2 * bgX);
  const bgH = Math.max(0, paper.width - 2 * bgY);

  const objects: string[] = [];
  if (imageFile) objects.push(imageObject(page, imageFile, index));
  let textCount = 0;
  for (const prim of page.prims) {
    if (prim.t !== "text") continue;
    if (!prim.text.trim()) continue;
    textCount += 1;
    objects.push(textObject(prim, textCount));
  }

  const sheet = tag(
    "style:sheet",
    { name: `Sheet ${index + 1}` },
    tag("style:paper", {
      media: 0,
      width: `${num(paper.width)}pt`,
      height: `${num(paper.height)}pt`,
      marginLeft: `${num(paper.margins.left)}pt`,
      marginTop: `${num(paper.margins.top)}pt`,
      marginRight: `${num(paper.margins.right)}pt`,
      marginBottom: `${num(paper.margins.bottom)}pt`,
      orientation: paper.orientation,
      autoLength: false,
      monochromeDisplay: true,
      printColorDisplay: false,
      printColorsID: 0,
      paperColor: "#FFFFFF",
      paperInk: "#000000",
      split: 1,
      format: paper.format,
      backgroundTheme: 0,
      printerID: PRINTER_ID,
      printerName: PRINTER_NAME,
    }) +
      tag("style:cutLine", { regularCut: "0pt", freeCut: "" }) +
      tag("style:backGround", {
        x: `${num(bgX)}pt`,
        y: `${num(bgY)}pt`,
        width: `${num(bgW)}pt`,
        height: `${num(bgH)}pt`,
        brushStyle: "NULL",
        brushId: 0,
        userPattern: "NONE",
        userPatternId: 0,
        color: "#000000",
        printColorNumber: 1,
        backColor: "#FFFFFF",
        backPrintColorNumber: 0,
      }) +
      tag("pt:objects", {}, objects.join("")),
  );
  return sheet;
}

/** label.xml for a set of pages (one `style:sheet` per page). */
export function labelXmlOf(pages: Page[], imageFiles: (string | undefined)[] = []): string {
  const sheets = pages.map((page, i) => sheetXml(page, i, imageFiles[i]));
  const doc = tag(
    "pt:document",
    {
      "xmlns:pt": LBX_NS.pt,
      "xmlns:style": LBX_NS.style,
      "xmlns:text": LBX_NS.text,
      "xmlns:draw": LBX_NS.draw,
      "xmlns:image": LBX_NS.image,
      "xmlns:barcode": LBX_NS.barcode,
      "xmlns:database": LBX_NS.database,
      "xmlns:table": LBX_NS.table,
      version: "1.1",
      generator: "Brick Label Studio",
    },
    tag("pt:body", { currentSheet: "Sheet 1", direction: "LTR" }, sheets.join("")),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n${doc}\n`;
}

export function propXmlOf(pages: Page[], now: Date = new Date(), creator = ""): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const doc = tag(
    "meta:properties",
    { "xmlns:meta": LBX_NS.meta, "xmlns:dc": "http://purl.org/dc/elements/1.1/", "xmlns:dcterms": "http://purl.org/dc/terms/" },
    tag("meta:appName", {}, "Brick Label Studio") +
      tag("dc:title", {}, "") +
      tag("dc:subject", {}, "") +
      tag("dc:creator", {}, xmlEscape(creator)) +
      tag("meta:keyword", {}, "") +
      tag("dc:description", {}, "") +
      tag("meta:template", {}, "") +
      tag("dcterms:created", {}, iso) +
      tag("dcterms:modified", {}, iso) +
      tag("meta:lastPrinted", {}, "") +
      tag("meta:modifiedBy", {}, "") +
      tag("meta:revision", {}, "1") +
      tag("meta:editTime", {}, "0") +
      tag("meta:numPages", {}, String(pages.length)) +
      tag("meta:numWords", {}, "0") +
      tag("meta:numChars", {}, "0") +
      tag("meta:security", {}, "0"),
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n${doc}\n`;
}

// ------------------------------------------------------------------- archive

export interface LbxOptions {
  /** One BMP (24-bit) per page; `null`/missing means "no raster for this sheet". */
  images?: (Uint8Array<ArrayBuffer> | null | undefined)[];
  /** Metadata timestamps; fixed by default so output is deterministic. */
  now?: Date;
  creator?: string;
}

/**
 * Synchronous archive builder — the testable half.
 * `opts.images[i]` is the BMP covering page i's path primitives.
 */
export function buildLbxArchive(pages: Page[], opts: LbxOptions = {}): Uint8Array<ArrayBuffer> {
  const images = opts.images ?? [];
  const imageFiles: (string | undefined)[] = pages.map((_, i) => (images[i] ? `Object${i}.bmp` : undefined));
  const entries: ZipEntry[] = [
    { name: "label.xml", data: new TextEncoder().encode(labelXmlOf(pages, imageFiles)) },
  ];
  pages.forEach((_, i) => {
    const bmp = images[i];
    if (bmp) entries.push({ name: `Object${i}.bmp`, data: bmp });
  });
  entries.push({
    name: "prop.xml",
    data: new TextEncoder().encode(propXmlOf(pages, opts.now ?? new Date(Date.UTC(2024, 0, 1)), opts.creator)),
  });
  return zipStore(entries);
}

// -------------------------------------------------------------- rasterization

export interface RasterOptions {
  /** Raster resolution. 360 dpi matches P-touch tape heads closely. */
  dpi?: number;
  /** Hard pixel budget per sheet, so a huge page cannot allocate GBs. */
  maxPixels?: number;
  /** Optional hard threshold; by default ordered dithering preserves shading. */
  inkThreshold?: number;
  /** Decoded uploaded artwork keyed by its print data URL (see loadPageImages). */
  images?: Map<string, CanvasImageSource>;
}

/** Decode every uploaded-artwork image used on the pages, for synchronous rasterizing. */
export async function loadPageImages(pages: Page[]): Promise<Map<string, CanvasImageSource>> {
  const srcs = new Set(pages.flatMap((pg) => pg.prims.flatMap((p) => (p.t === "image" ? [p.print] : []))));
  const out = new Map<string, CanvasImageSource>();
  await Promise.all(
    [...srcs].map(
      (src) =>
        new Promise<void>((resolve, reject) => {
          const img = new Image();
          img.onload = () => { out.set(src, img); resolve(); };
          img.onerror = () => reject(new Error("Uploaded artwork could not be decoded for export."));
          img.src = src;
        }),
    ),
  );
  return out;
}

export interface Raster {
  width: number;
  height: number;
  /** RGBA, row-major, white background. */
  rgba: Uint8Array;
  pxPerMM: number;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

const grayCss = (g: number) => {
  const v = Math.round(clamp01(g) * 255);
  return `rgb(${v},${v},${v})`;
};

const rgbCss = (c: readonly [number, number, number]) =>
  `rgb(${Math.round(clamp01(c[0]) * 255)},${Math.round(clamp01(c[1]) * 255)},${Math.round(clamp01(c[2]) * 255)})`;

/** Perceptual luminance of a colour as 0..255, matching `ditherToInk`. */
export function rgbLuma(c: readonly [number, number, number]): number {
  return (0.299 * clamp01(c[0]) + 0.587 * clamp01(c[1]) + 0.114 * clamp01(c[2])) * 255;
}

/**
 * Draw every `path` primitive of a page onto a white canvas sized exactly to
 * the page in mm. Requires a DOM canvas (browser only).
 */
export function renderPaths(page: Page, opts: RasterOptions = {}): Raster {
  const dpi = opts.dpi ?? 360;
  const maxPixels = opts.maxPixels ?? 12_000_000;
  const threshold = opts.inkThreshold;
  const doc = (globalThis as { document?: Document }).document;
  if (!doc) throw new Error("renderPaths requires a DOM (browser) environment");

  const pageW = Math.max(0.1, page.w);
  const pageH = Math.max(0.1, page.h);
  let pxPerMM = dpi / 25.4;
  const budget = Math.sqrt(maxPixels / (pageW * pageH));
  pxPerMM = Math.min(pxPerMM, budget, 32760 / Math.max(pageW, pageH));
  // Never silently shrink a long tape strip until its drawing becomes unreadable.
  if (pxPerMM < 180 / 25.4) throw new Error('Tape strip is too large to export clearly. Use shorter strips or separate labels.');
  const width = Math.max(1, Math.min(32760, Math.round(pageW * pxPerMM)));
  const height = Math.max(1, Math.min(32760, Math.round(pageH * pxPerMM)));
  const sx = width / pageW;
  const sy = height / pageH;

  const canvas = doc.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("2D canvas context unavailable");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  for (const p of page.prims) {
    if (p.t === "image") {
      const img = opts.images?.get(p.print);
      if (!img) throw new Error("Uploaded artwork was not loaded before export.");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(img, p.x * sx, p.y * sy, p.w * sx, p.h * sy);
      continue;
    }
    if (p.t !== "path") continue;
    if (p.pts.length < 2 || (p.fill === null && p.stroke === null)) continue;
    ctx.beginPath();
    p.pts.forEach(([x, y], i) => {
      const px = p.crisp ? Math.round(x * sx) : x * sx;
      const py = p.crisp ? Math.round(y * sy) : y * sy;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    if (p.closed) ctx.closePath();
    if (p.fill !== null) {
      ctx.fillStyle = p.fillRgb ? rgbCss(p.fillRgb) : grayCss(p.fill);
      ctx.fill();
    }
    if (p.stroke !== null) {
      ctx.strokeStyle = p.strokeRgb ? rgbCss(p.strokeRgb) : grayCss(p.stroke);
      ctx.lineWidth = Math.max(0.5, p.sw * (sx + sy) / 2);
      ctx.setLineDash(p.dash ? [p.dash[0] * sx, Math.max(0.5, p.dash[1] * sx)] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  const img = ctx.getImageData(0, 0, width, height);
  const rgba = new Uint8Array(img.data.length);
  rgba.set(img.data);
  ditherToInk(rgba, width, threshold);
  return { width, height, rgba, pxPerMM };
}

/** Thermal printers use black dots: preserve gray as ordered dot coverage.
 * Endpoints remain exact: white faces stay white; black outlines stay black.
 */
export function ditherToInk(rgba: Uint8Array, width: number, threshold?: number): void {
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  for (let i = 0; i < rgba.length; i += 4) {
    const pixel = i / 4;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    const luma = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    const cutoff = threshold ?? ((bayer[(y % 4) * 4 + (x % 4)] + 0.5) * 255 / 16);
    const v = luma < cutoff ? 0 : 255;
    rgba[i] = v;
    rgba[i + 1] = v;
    rgba[i + 2] = v;
    rgba[i + 3] = 255;
  }
}

/**
 * Build a native P-touch `.lbx` blob: one `style:sheet` per page, text as
 * native editable text objects, all path primitives rasterized into a BMP per
 * sheet. Pages are already quantity-expanded by `buildPages`.
 */
export async function pagesToLbx(pages: Page[], opts: RasterOptions & LbxOptions = {}): Promise<Blob> {
  const decoded = opts.images ?? (await loadPageImages(pages));
  const images = pages.map((page) => {
    const hasPaths = page.prims.some(
      (p) => p.t === "image" || (p.t === "path" && p.pts.length >= 2 && (p.fill !== null || p.stroke !== null)),
    );
    if (!hasPaths) return null;
    const raster = renderPaths(page, { ...opts, images: decoded });
    return encodeBmp24(raster.rgba, raster.width, raster.height);
  });
  const bytes = buildLbxArchive(pages, { images, now: opts.now, creator: opts.creator });
  return new Blob([bytes], { type: "application/octet-stream" });
}
