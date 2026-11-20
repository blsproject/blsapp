import type { Page, Prim, Rgb } from "./label";

// Minimal vector PDF writer: one PDF page per Page, sizes in millimetres.
const K = 72 / 25.4;
const WIN: Record<string, number> = { "–": 150, "—": 151, "•": 149, "’": 146, "‘": 145, "“": 147, "”": 148 };

const f = (n: number) => {
  const s = n.toFixed(3);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
};

function pdfString(text: string) {
  let out = "";
  for (const ch of text) {
    let c = ch.charCodeAt(0);
    if (WIN[ch]) c = WIN[ch];
    else if (c > 255) c = 63; // "?"
    if (ch === "(" || ch === ")" || ch === "\\") out += `\\${ch}`;
    else if (c < 32 || c > 126) out += `\\${c.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(c);
  }
  return `(${out})`;
}

/** JPEG data URL → hex string (ASCIIHexDecode keeps the PDF pure ASCII). */
function jpegHex(dataUrl: string): string {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
  let hex = "";
  for (let i = 0; i < bin.length; i++) {
    hex += bin.charCodeAt(i).toString(16).padStart(2, "0");
    if (i % 40 === 39) hex += "\n";
  }
  return `${hex}>`;
}

function primOps(p: Prim, images: Map<string, string>): string {
  if (p.t === "image") {
    const name = images.get(p.print);
    // Image space is unit-square, y-up; the page CTM is y-down, so flip it.
    return name ? `q ${f(p.w)} 0 0 ${f(-p.h)} ${f(p.x)} ${f(p.y + p.h)} cm /${name} Do Q\n` : "";
  }
  if (p.t === "text") {
    const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
    const ink = p.rgb ? `${f(clamp(p.rgb[0]))} ${f(clamp(p.rgb[1]))} ${f(clamp(p.rgb[2]))} rg ` : `${f(p.gray)} g `;
    return `BT /${p.bold ? "F2" : "F1"} 1 Tf ${ink}${f(p.size)} 0 0 ${f(-p.size)} ${f(p.x)} ${f(p.y)} Tm ${pdfString(p.text)} Tj ET\n`;
  }
  if (p.pts.length < 2 || (p.fill === null && p.stroke === null)) return "";
  const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
  const rg = (c: Rgb) => `${f(clamp(c[0]))} ${f(clamp(c[1]))} ${f(clamp(c[2]))}`;
  let s = "";
  if (p.fill !== null) s += p.fillRgb ? `${rg(p.fillRgb)} rg ` : `${f(p.fill)} g `;
  if (p.stroke !== null) {
    s += p.strokeRgb ? `${rg(p.strokeRgb)} RG ` : `${f(p.stroke)} G `;
    s += `${f(p.sw)} w ${p.dash ? `[${f(p.dash[0])} ${f(p.dash[1])}] 0 d` : "[] 0 d"} `;
  }
  s += `${f(p.pts[0][0])} ${f(p.pts[0][1])} m`;
  for (let i = 1; i < p.pts.length; i++) s += ` ${f(p.pts[i][0])} ${f(p.pts[i][1])} l`;
  if (p.closed) s += " h";
  const op = p.fill !== null && p.stroke !== null ? "B" : p.fill !== null ? "f" : "S";
  return `${s} ${op}\n`;
}

export function pagesToPdf(pages: Page[], title = "LEGO part labels"): Blob {
  const objs: string[] = [];
  const pageIds: number[] = [];
  // 1 catalog, 2 pages, 3 F1, 4 F2, 5 info, then page/content pairs
  pages.forEach((_, i) => pageIds.push(6 + i * 2));
  // Shared image XObjects follow the page/content pairs; one per distinct upload.
  const imageIds = new Map<string, { id: number; name: string }>();
  let next = 6 + pages.length * 2;
  for (const pg of pages) {
    for (const p of pg.prims) {
      if (p.t !== "image" || imageIds.has(p.print)) continue;
      const id = next++;
      const name = `Im${imageIds.size + 1}`;
      imageIds.set(p.print, { id, name });
      const data = jpegHex(p.print);
      objs[id] =
        `<< /Type /XObject /Subtype /Image /Width ${p.pw} /Height ${p.ph} /ColorSpace /DeviceRGB ` +
        `/BitsPerComponent 8 /Filter [/ASCIIHexDecode /DCTDecode] /Length ${data.length} >>\nstream\n${data}\nendstream`;
    }
  }
  const nameOf = new Map([...imageIds].map(([k, v]) => [k, v.name]));
  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objs[5] = `<< /Title ${pdfString(title)} /Producer (Brick Label Studio) /Subject ${pdfString('Part geometry adapted from LDraw.org Official Parts Library, CC BY 2.0 / CC BY 4.0 as marked per source file. https://www.ldraw.org/ https://creativecommons.org/licenses/by/4.0/ https://creativecommons.org/licenses/by/2.0/ Rendered as grayscale isometric vectors; detail may be simplified.')} >>`;
  pages.forEach((pg, i) => {
    const pid = 6 + i * 2;
    const cid = pid + 1;
    const content =
      `q ${f(K)} 0 0 ${f(-K)} 0 ${f(pg.h * K)} cm 1 j 1 J\n` + pg.prims.map((p) => primOps(p, nameOf)).join("") + "Q\n";
    const used = [...new Set(pg.prims.flatMap((p) => (p.t === "image" ? [p.print] : [])))];
    const xobjects = used.length
      ? ` /XObject << ${used.map((k) => `/${imageIds.get(k)!.name} ${imageIds.get(k)!.id} 0 R`).join(" ")} >>`
      : "";
    objs[pid] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pg.w * K)} ${f(pg.h * K)}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjects} >> /Contents ${cid} 0 R >>`;
    objs[cid] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = out.length;
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Blob([out], { type: "application/pdf" });
}
