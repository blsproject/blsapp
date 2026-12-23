/**
 * Parses a Rebrickable inventory CSV (Part, Color, Quantity, optional Is Spare)
 * into the same shape as a set inventory, so the Part Out a Set review screen can
 * show it. Labels are one per part number, so colors are kept only for review and
 * quantities are summed per part. Spare rows are skipped when the column is present.
 */
import type { SetPart, SetPartColor } from "@/lib/set-inventory";

export interface InventoryCsvResult {
  parts: SetPart[];
  rowCount: number;
  spareRowsSkipped: number;
  /** Rows that could not be read (missing part number or non-numeric quantity). */
  invalidRows: number[];
}

/** Splits one CSV line, honouring double-quoted fields with "" escapes. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      out.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/** Returns null when the text is not a Rebrickable inventory export. */
export function parseRebrickableInventoryCsv(text: string): InventoryCsvResult | null {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) return null;

  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const partCol = header.indexOf("part");
  const colorCol = header.indexOf("color");
  const qtyCol = header.indexOf("quantity");
  const spareCol = header.indexOf("is spare");
  if (partCol < 0 || colorCol < 0 || qtyCol < 0) return null;

  const byPart = new Map<string, SetPart>();
  const invalidRows: number[] = [];
  let spareRowsSkipped = 0;
  let rowCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i]);
    rowCount++;
    const lineNo = i + 1;

    if (spareCol >= 0 && (cells[spareCol] ?? "").toLowerCase() === "true") {
      spareRowsSkipped++;
      continue;
    }

    const partId = cells[partCol] ?? "";
    const colorId = Number(cells[colorCol]);
    const quantity = Number(cells[qtyCol]);
    if (!partId || !Number.isInteger(colorId) || !Number.isInteger(quantity) || quantity < 0) {
      invalidRows.push(lineNo);
      continue;
    }

    const color: SetPartColor = {
      colorId,
      colorName: `Color ${colorId}`,
      rgb: null,
      quantity,
    };
    const existing = byPart.get(partId);
    if (existing) {
      existing.quantity += quantity;
      existing.colors.push(color);
    } else {
      byPart.set(partId, { partId, name: partId, quantity, colors: [color] });
    }
  }

  return {
    parts: [...byPart.values()],
    rowCount,
    spareRowsSkipped,
    invalidRows,
  };
}
