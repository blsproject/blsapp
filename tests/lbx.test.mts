import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";

import {
  buildLbxArchive,
  encodeBmp24,
  pagesToLbx,
  renderPaths,
  ditherToInk,
  zipStore,
  charLen,
  xmlEscape,
  labelXmlOf,
  propXmlOf,
  PT_PER_MM,
} from "../src/lib/lbx.ts";
import type { Page } from "../src/lib/label.ts";

test('thermal dithering preserves black, white and gray dot coverage', () => {
  for (const [gray, expected] of [[0, 16], [64, 12], [128, 8], [192, 4], [255, 0]]) {
    const pixels = new Uint8Array(16 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([gray, gray, gray, 255], i);
    ditherToInk(pixels, 4);
    const ink = Array.from(pixels).filter((v, i) => i % 4 === 0 && v === 0).length;
    assert.equal(ink, expected, `gray ${gray} must have ${expected}/16 ink, not a black silhouette`);
  }
});


// ---------------------------------------------------------------- zip reader
interface Entry {
  name: string;
  data: Uint8Array;
  crc: number;
  method: number;
  localExtra: number;
  centralExtra: number;
  flags: number;
}

function readZip(bytes: Uint8Array): Entry[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // EOCD: scan backwards for signature (no zip comment written here).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, "EOCD not found");
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  assert.equal(dv.getUint16(eocd + 8, true), count, "disk 0 entry count mismatch");
  assert.equal(cdOffset + cdSize, eocd, "central directory must precede EOCD with no gap");

  const entries: Entry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50, "bad central header");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOffset = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));

    assert.equal(dv.getUint32(localOffset, true), 0x04034b50, "bad local header");
    const lNameLen = dv.getUint16(localOffset + 26, true);
    const lExtraLen = dv.getUint16(localOffset + 28, true);
    const lStart = localOffset + 30 + lNameLen + lExtraLen;
    const data = bytes.subarray(lStart, lStart + size);

    entries.push({
      name,
      data,
      crc,
      method,
      localExtra: lExtraLen,
      centralExtra: extraLen,
      flags,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entry(zip: Entry[], name: string): Entry {
  const found = zip.find((e) => e.name === name);
  assert.ok(found, `missing zip entry ${name}`);
  return found;
}

const xmlOf = (zip: Entry[], name: string) => new TextDecoder().decode(entry(zip, name).data);

// -------------------------------------------------------------- page fixtures
const rect = (x: number, y: number, w: number, h: number) =>
  ({
    t: "path" as const,
    pts: [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ] as [number, number][],
    closed: true,
    fill: null,
    stroke: 0.62,
    sw: 0.15,
    dash: [1, 0.8] as [number, number],
  });

function tapePage(w: number, h: number, texts: { x: number; y: number; size: number; bold: boolean; text: string; gray: number }[] = []): Page {
  return {
    w,
    h,
    prims: [
      rect(0.5, 0.5, w - 1, h - 1),
      { t: "path", pts: [[2, 2], [6, 2], [6, 6]], closed: false, fill: 0.55, stroke: 0 },
      ...texts.map((t) => ({ t: "text" as const, ...t })),
    ],
  };
}

const bmp = encodeBmp24(new Uint8Array(2 * 2 * 4).fill(255), 2, 2);

// ------------------------------------------------------------------- tests

test("crc32 matches zlib for known and random payloads", () => {
  const { crc32 } = { crc32: (u: Uint8Array) => readZip(zipStore([{ name: "a", data: u }]))[0].crc };
  for (const payload of [new Uint8Array(0), new TextEncoder().encode("123456789"), new Uint8Array(1000).map((_, i) => (i * 37) & 0xff)]) {
    assert.equal(crc32(payload), zlib.crc32(payload), "crc mismatch");
  }
});

test("zip archive: names, stored method, CRC, no extras, deterministic", () => {
  const pages = [tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "2x4 Brick", gray: 0 }])];
  const a = buildLbxArchive(pages, { images: [bmp] });
  const b = buildLbxArchive(pages, { images: [bmp] });
  assert.deepEqual(Array.from(a), Array.from(b), "archive must be byte-deterministic");

  const zip = readZip(a);
  assert.deepEqual(zip.map((e) => e.name), ["label.xml", "Object0.bmp", "prop.xml"]);
  for (const e of zip) {
    assert.equal(e.method, 0, "entries must be stored, not deflated");
    assert.equal(e.flags & 0x08, 0, "no data descriptor flag");
    assert.equal(e.localExtra, 0, "no local extra field");
    assert.equal(e.centralExtra, 0, "no central extra field");
    assert.equal(zlib.crc32(e.data), e.crc, `crc mismatch for ${e.name}`);
  }
  assert.deepEqual(Array.from(entry(zip, "Object0.bmp").data), Array.from(bmp));
});

test("bmp: 24-bit bottom-up, page-sized, byte-exact pixel order", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]); // 2x2
  const out = encodeBmp24(rgba, 2, 2);
  const dv = new DataView(out.buffer);
  assert.equal(String.fromCharCode(out[0], out[1]), "BM");
  assert.equal(dv.getUint32(10, true), 54, "pixel data at 54");
  assert.equal(dv.getInt32(18, true), 2, "width");
  assert.equal(dv.getInt32(22, true), 2, "height positive (bottom-up)");
  assert.equal(dv.getUint16(28, true), 24, "24 bpp");
  assert.equal(dv.getUint32(2, true), out.length, "file size field");
  // Row stride: 2px * 3 = 6 bytes -> padded to 8. Bottom row first: blue, white.
  assert.equal(out.length, 54 + 16, "2 rows of 8-byte stride");
  assert.deepEqual(Array.from(out.subarray(54)), [
    // bottom row (pixels 3,4): BGR blue, BGR white, 2 pad bytes
    255, 0, 0, 255, 255, 255, 0, 0,
    // top row (pixels 1,2): BGR red, BGR green, 2 pad bytes
    0, 0, 255, 0, 255, 0, 0, 0,
  ]);
});

test("label.xml: 12mm tape page becomes landscape paper 33.6pt wide, length as height", () => {
  const pages = [tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "Brick 2x4", gray: 0 }])];
  const zip = readZip(buildLbxArchive(pages, { images: [bmp] }));
  const xml = xmlOf(zip, "label.xml");
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.ok(xml.includes('xmlns:pt="http://schemas.brother.info/ptouch/2007/lbx/main"'));
  assert.ok(xml.includes('xmlns:style="http://schemas.brother.info/ptouch/2007/lbx/style"'));
  assert.ok(xml.includes('xmlns:text="http://schemas.brother.info/ptouch/2007/lbx/text"'));
  assert.ok(xml.includes('xmlns:image="http://schemas.brother.info/ptouch/2007/lbx/image"'));
  assert.ok(xml.includes('xmlns:draw="http://schemas.brother.info/ptouch/2007/lbx/draw"'));
  assert.ok(xml.includes('xmlns:meta') === false, "label.xml carries no meta namespace");

  const paper = xml.match(/<style:paper[^>]*>/);
  assert.ok(paper, "paper element present");
  const attrs = Object.fromEntries(
    Array.from(paper[0].matchAll(/([a-zA-Z]+)="([^"]*)"/g)).map((m) => [m[1], m[2]]),
  );
  assert.equal(attrs.width, "33.6pt", "paper width = tape width");
  assert.equal(attrs.height, `${Math.round(42 * PT_PER_MM * 1000) / 1000}pt`, "paper height = label length");
  assert.equal(attrs.orientation, "landscape");
  assert.equal(attrs.format, "259", "12 mm tape format code");
  assert.equal(attrs.autoLength, "false");

  // One sheet per page, and the sheet name is what pt:body points at.
  assert.equal((xml.match(/<style:sheet /g) ?? []).length, 1);
  assert.ok(xml.includes('<pt:body currentSheet="Sheet 1"'));
  assert.ok(xml.includes('name="Sheet 1"'));
});

test("label.xml: embedded raster is referenced by an image object covering the page", () => {
  const pages = [tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "Brick", gray: 0 }])];
  const zip = readZip(buildLbxArchive(pages, { images: [bmp] }));
  const xml = xmlOf(zip, "label.xml");
  const style = xml.match(/<image:imageStyle[^>]*>/);
  assert.ok(style, "imageStyle present");
  assert.ok(style[0].includes('fileName="Object0.bmp"'));
  assert.ok(style[0].includes('originalName="Object0.bmp"'));
  assert.ok(xml.includes('<image:orgPos x="0pt" y="0pt" width="119.055pt" height="33.6pt"/>'), "orgPos spans the page");
  assert.ok(xml.includes('operationKind="BINARY"'), "bitmap goes through the binary mono pass");
  // Image must be emitted before the text objects (raster sits underneath).
  assert.ok(xml.indexOf("<image:image>") < xml.indexOf("<text:text>"));
});

test("label.xml: text is native text:text, positioned and sized in pt, no raster text", () => {
  const pages = [
    tapePage(60, 12, [
      { x: 4, y: 8, size: 3.5, bold: true, text: "Technic Beam", gray: 0 },
      { x: 4, y: 11, size: 2.5, bold: false, text: "3701", gray: 0.1 },
    ]),
  ];
  const xml = labelXmlOf(pages, ["Object0.bmp"]);
  assert.equal((xml.match(/<text:text>/g) ?? []).length, 2);
  assert.ok(xml.includes('<text:logFont name="Arial" width="0" italic="false" weight="700"'));
  assert.ok(xml.includes('weight="400"'));
  assert.ok(xml.includes('<pt:data>Technic Beam</pt:data>'));
  assert.ok(xml.includes('<pt:data>3701</pt:data>'));
  assert.ok(xml.includes('size="9.921pt"'), "3.5mm => 9.921pt");
  assert.ok(xml.includes('size="7.087pt"'), "2.5mm => 7.087pt");
  assert.ok(xml.includes('textColor="#1a1a1a"'), "gray 0.1 => #1a1a1a (0 = black, 1 = white)");
  assert.ok(xml.includes('textColor="#000000"'));
  assert.ok(xml.includes('<text:stringItem charLen="12">'), "charLen counts characters");
  assert.ok(xml.includes('<text:textControl control="FREE"'));
  assert.ok(!xml.includes("draw:"), "no invented native vector primitives");
  // Baseline y (8mm => 22.677pt) minus ascent => box top.
  assert.ok(xml.includes('x="11.339pt"'), "x = 4mm in pt");
  const textStyles = [...xml.matchAll(/<text:text><pt:objectStyle[^>]*y="([\d.]+)pt"[^>]*height="([\d.]+)pt"/g)];
  assert.ok(Math.abs(Number(textStyles[0][1]) - ((8 - 0.905 * 3.5) * PT_PER_MM)) < 0.002, 'baseline converted to points exactly once');
  assert.ok(Number(textStyles[0][2]) < 15, 'text height converted to points exactly once');
});

test("multi-sheet: one sheet per expanded label, sequential image names", () => {
  const pages = [
    tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "Brick 1", gray: 0 }]),
    tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "Brick 1", gray: 0 }]),
    tapePage(42, 12, [{ x: 3, y: 8, size: 3, bold: true, text: "Plate 2", gray: 0 }]),
  ];
  const zip = readZip(buildLbxArchive(pages, { images: [bmp, bmp, bmp] }));
  assert.deepEqual(zip.map((e) => e.name), [
    "label.xml",
    "Object0.bmp",
    "Object1.bmp",
    "Object2.bmp",
    "prop.xml",
  ]);
  const xml = xmlOf(zip, "label.xml");
  assert.equal((xml.match(/<style:sheet /g) ?? []).length, 3);
  for (const i of [0, 1, 2]) {
    assert.ok(xml.includes(`name="Sheet ${i + 1}"`), `sheet ${i + 1} named`);
    assert.ok(xml.includes(`fileName="Object${i}.bmp"`), `sheet ${i + 1} image ref`);
    assert.ok(entry(zip, `Object${i}.bmp`), `Object${i}.bmp present`);
  }
  // Object naming restarts per sheet, as P-touch Editor does.
  assert.equal((xml.match(/objectName="Text1"/g) ?? []).length, 3);
  assert.equal((xml.match(/objectName="Image0"/g) ?? []).length, 1);
  assert.equal((xml.match(/objectName="Image2"/g) ?? []).length, 1);

  const prop = xmlOf(zip, "prop.xml");
  assert.ok(prop.includes("<meta:numPages>3</meta:numPages>"));
});

test("mixed lengths and widths: each sheet keeps its own paper geometry", () => {
  const pages = [tapePage(42, 12), tapePage(80, 24), tapePage(30, 6)];
  const xml = labelXmlOf(pages);
  const papers = Array.from(xml.matchAll(/<style:paper[^>]*>/g)).map((m) => m[0]);
  assert.equal(papers.length, 3);
  assert.ok(papers[0].includes('width="33.6pt"') && papers[0].includes('height="119.055pt"'));
  assert.ok(papers[1].includes('width="68pt"') && papers[1].includes('height="226.772pt"'), "24 mm tape");
  assert.ok(papers[2].includes('width="17pt"') && papers[2].includes('height="85.039pt"'), "6 mm tape");
  assert.ok(papers[1].includes('format="261"'));

  // A sheet-sized page (A4) is written portrait with no tape format code.
  const a4: Page = { w: 210, h: 297, prims: [] };
  const paperA4 = labelXmlOf([a4]).match(/<style:paper[^>]*>/)![0];
  assert.ok(paperA4.includes('orientation="portrait"'));
  assert.ok(paperA4.includes('width="595.276pt"'));
  assert.ok(paperA4.includes('format=""'), "no tape format for sheet pages");
});

test("pages without path primitives get no image object or BMP entry", () => {
  const textOnly: Page = { w: 42, h: 12, prims: [{ t: "text", x: 3, y: 8, size: 3, bold: true, text: "Only text", gray: 0 }] };
  const zip = readZip(buildLbxArchive([textOnly], { images: [null] }));
  assert.deepEqual(zip.map((e) => e.name), ["label.xml", "prop.xml"]);
  const xml = xmlOf(zip, "label.xml");
  assert.ok(!xml.includes("<image:image>"));
  assert.ok(xml.includes("<text:text>"));
});

test("text content is XML-escaped and charLen counts UTF-16 units", () => {
  const tricky = `A & B <tag> "q" 'a' — 2×4 🧱`;
  assert.equal(xmlEscape(tricky), "A &amp; B &lt;tag&gt; &quot;q&quot; &apos;a&apos; — 2×4 🧱");
  assert.equal(xmlEscape("bad\u0007ctl"), "badctl", "XML-illegal control chars dropped");
  assert.equal(charLen("abc"), 3);
  assert.equal(charLen("🧱"), 2, "astral chars count as two UTF-16 units");

  const page: Page = { w: 42, h: 12, prims: [{ t: "text", x: 3, y: 8, size: 3, bold: true, text: tricky, gray: 0 }] };
  const xml = labelXmlOf([page]);
  assert.ok(xml.includes("<pt:data>A &amp; B &lt;tag&gt; &quot;q&quot; &apos;a&apos; — 2×4 🧱</pt:data>"));
  assert.ok(xml.includes(`<text:stringItem charLen="${charLen(tricky)}">`));
});

test("prop.xml carries the LBX meta namespace and page count", () => {
  const prop = propXmlOf([tapePage(42, 12), tapePage(42, 12)], new Date(Date.UTC(2025, 0, 2, 3, 4, 5)), "tester");
  assert.ok(prop.includes('xmlns:meta="http://schemas.brother.info/ptouch/2007/lbx/meta"'));
  assert.ok(prop.includes("xmlns:dc=\"http://purl.org/dc/elements/1.1/\""));
  assert.ok(prop.includes("xmlns:dcterms=\"http://purl.org/dc/terms/\""));
  assert.ok(prop.includes("<meta:appName>Brick Label Studio</meta:appName>"));
  assert.ok(prop.includes("<dcterms:created>2025-01-02T03:04:05Z</dcterms:created>"));
  assert.ok(prop.includes("<meta:numPages>2</meta:numPages>"));
  assert.ok(prop.includes("<dc:creator>tester</dc:creator>"));
});

test("raster path is browser-only and pagesToLbx refuses without a DOM", async () => {
  assert.equal(typeof globalThis.document, "undefined");
  assert.throws(() => renderPaths(tapePage(42, 12)), /requires a DOM/);
  await assert.rejects(pagesToLbx([tapePage(42, 12)]), /requires a DOM/);
});

test("archive tolerates a large sheet without blowing the pixel budget", () => {
  // buildLbxArchive itself is streaming-free but must not scale with dpi;
  // sanity check that a sheet-sized page stays small (only XML, no bitmap).
  const a4: Page = { w: 210, h: 297, prims: [rect(10, 10, 190, 20)] };
  const bytes = buildLbxArchive([a4], { images: [bmp] });
  assert.ok(bytes.length < 20_000, `unexpected bulk: ${bytes.length}`);
});
