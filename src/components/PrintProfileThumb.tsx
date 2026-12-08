import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { STOCKS, type Output, type Stock, type StockId } from "@/lib/label";

export interface ProfileEntry {
  id: Output;
  /** Short name for the tile chip. */
  name: string;
  /** Geometry summary, e.g. "4 × 20 · 80/sheet". */
  spec: string;
  /** Products that share this exact geometry (5260 is the same sheet as 5160). */
  aliases?: Output[];
}

/** Tile row: the profiles worth a one-tap tile. Everything else lives under Other. */
export const PRINT_PROFILES: ProfileEntry[] = [
  { id: "tape", name: "Brother P-touch", spec: "LBX · 6–36 mm" },
  { id: "avery5167", name: "Avery 5167", spec: "4 × 20 · 80/sheet" },
  { id: "avery5195", name: "Avery 5195", spec: "4 × 15 · 60/sheet" },
  { id: "avery5160", name: "Avery 5160", spec: "3 × 10 · 30/sheet", aliases: ["avery5260"] },
  { id: "avery4150", name: "Avery 4150", spec: "Roll · 1⅛ × 3½ in" },
  { id: "avery5163", name: "Avery 5163", spec: "2 × 5 · 10/sheet" },
  { id: "a4", name: "A4 Sheet", spec: "210 × 297 mm" },
  { id: "letter", name: "Letter Sheet", spec: "8.5 × 11 in" },
];

/** The complete list behind the "Other" dropdown, grouped by practical use. */
export const OTHER_PROFILE_GROUPS: { label: string; options: { id: Output; text: string }[] }[] = [
  {
    label: "Brother P-touch",
    options: [{ id: "tape", text: "Brother P-touch · LBX" }],
  },
  {
    label: "Storage Bins",
    options: [
      { id: "akro2x4", text: 'Akro-Mils label holder — up to 4" × 2" (cut-to-size, one label per page)' },
      { id: "sortimo85x38", text: "Sortimo BOXX label — 85 × 38 mm (one label per page)" },
    ],
  },
  {
    label: "Small Labels (Great for Storage Drawers & Bins)",
    options: [
      {
        id: "avery5167",
        text: 'Avery 5167 / 8167 — 1/2" × 1-3/4" (80 per sheet): Small return-address size, ideal for narrow LEGO organizer drawers.',
      },
      {
        id: "avery5195",
        text: 'Avery 5195 / 8195 — 2/3" × 1-3/4" (60 per sheet): Slightly taller than 5167 for an extra line of text or part icon.',
      },
      {
        id: "avery5366",
        text: 'Avery 5366 — 2/3" × 3-7/16" (30 per sheet): Standard file-folder size, great for wider bin fronts.',
      },
      {
        id: "avery5160",
        text: 'Avery 5160 / 8160 — 1" × 2-5/8" (30 per sheet): The most common everyday address label, great for medium bins and part images.',
      },
      { id: "avery5260", text: 'Avery 5260 — 1" × 2-5/8" (30 per sheet): Inkjet version of 5160, same sheet geometry.' },
    ],
  },
  {
    label: "Medium & Large Labels (Great for Totes & Boxes)",
    options: [
      { id: "avery5161", text: 'Avery 5161 / 8161 — 1" × 4" (20 per sheet): Wide address label.' },
      { id: "avery5162", text: 'Avery 5162 / 8162 — 1-1/3" × 4" (14 per sheet): Large address / small shipping label.' },
      { id: "avery5163", text: 'Avery 5163 / 8163 — 2" × 4" (10 per sheet): Standard shipping label.' },
      { id: "avery5164", text: 'Avery 5164 / 8164 — 3-1/3" × 4" (6 per sheet): Large parcel / tote label.' },
      { id: "avery5126", text: 'Avery 5126 / 8126 — 5-1/2" × 8-1/2" (2 per sheet): Half-sheet shipping label.' },
    ],
  },
  {
    label: "Plain Paper",
    options: [
      { id: "a4", text: "A4 Sheet · 210 × 297 mm" },
      { id: "letter", text: "US Letter Sheet · 8.5 × 11 in" },
    ],
  },
];

export function isTileProfile(id: Output): boolean {
  return PRINT_PROFILES.some((p) => p.id === id || p.aliases?.includes(id));
}

// ---- miniature media diagrams -------------------------------------------------

const BOX = { x: 6, y: 1, w: 32, h: 30 };
const PAGE = { w: 215.9, h: 279.4 };

// Outlines are deliberately dark with a substantial hairline: at tile size a
// pale stroke anti-aliases away, so the diagrams must read as drawn boxes.
const PAGE_STROKE = "fill-white stroke-zinc-600";
const CELL_FILL = "fill-zinc-100";
const CELL_STROKE = "stroke-zinc-500";

function Sheet({ w, h, children }: { w: number; h: number; children: ReactNode }) {
  const k = Math.min(BOX.w / w, BOX.h / h);
  const x = BOX.x + (BOX.w - w * k) / 2;
  const y = BOX.y + (BOX.h - h * k) / 2;
  return (
    <>
      <rect x={x} y={y} width={w * k} height={h * k} rx={0.5} strokeWidth={0.45} className={PAGE_STROKE} />
      {children}
    </>
  );
}

/** Real Avery grid drawn to scale, so the tile matches the physical sheet. */
function StockCells({ stock, pageW, pageH }: { stock: Stock; pageW: number; pageH: number }) {
  const k = Math.min(BOX.w / pageW, BOX.h / pageH);
  const ox = BOX.x + (BOX.w - pageW * k) / 2;
  const oy = BOX.y + (BOX.h - pageH * k) / 2;
  const cols = stock.cols ?? 1;
  const rows = stock.rows ?? 1;
  const cells: ReactNode[] = [];
  const hairline = cols * rows > 40 ? 0.16 : 0.24;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push(
        <rect
          key={`${r}-${c}`}
          x={ox + ((stock.x0 ?? 0) + c * (stock.dx ?? stock.w)) * k}
          y={oy + ((stock.y0 ?? 0) + r * (stock.dy ?? stock.h)) * k}
          width={stock.w * k}
          height={stock.h * k}
          strokeWidth={hairline}
          className={cn(CELL_FILL, CELL_STROKE)}
        />,
      );
    }
  }
  return <>{cells}</>;
}

function StockThumb({ id }: { id: StockId }) {
  const stock = STOCKS[id];
  if (stock.roll) {
    return (
      <>
        <rect x="3" y="10.5" width="38" height="11" rx="1.4" strokeWidth={0.45} className={PAGE_STROKE} />
        <path d="M3 10.5a5.5 5.5 0 0 1 0 11" className="fill-none stroke-zinc-500" strokeWidth={0.45} />
        <path d="M16.5 10.5v11M30 10.5v11" className="stroke-zinc-500" strokeWidth={0.3} strokeDasharray="1.1 1.1" />
      </>
    );
  }
  const pageW = stock.pageW ?? PAGE.w;
  const pageH = stock.pageH ?? PAGE.h;
  return (
    <Sheet w={pageW} h={pageH}>
      <StockCells stock={stock} pageW={pageW} pageH={pageH} />
    </Sheet>
  );
}

/**
 * A4/Letter labels are placed by the app, not a fixed stock template: a
 * representative 3 × 7 grid, centred on the page with equal margins.
 */
function SheetGridThumb({ w, h }: { w: number; h: number }) {
  const k = Math.min(BOX.w / w, BOX.h / h);
  const pw = w * k;
  const ph = h * k;
  const px = BOX.x + (BOX.w - pw) / 2;
  const py = BOX.y + (BOX.h - ph) / 2;
  const cols = 3;
  const rows = 7;
  const margin = pw * 0.12;
  const gap = pw * 0.05;
  const cw = (pw - margin * 2 - gap * (cols - 1)) / cols;
  const rowGap = ph * 0.035;
  const marginY = ph * 0.08;
  const chh = (ph - marginY * 2 - rowGap * (rows - 1)) / rows;
  return (
    <Sheet w={w} h={h}>
      {Array.from({ length: cols * rows }, (_, i) => (
        <rect
          key={i}
          x={px + margin + (i % cols) * (cw + gap)}
          y={py + marginY + Math.floor(i / cols) * (chh + rowGap)}
          width={cw}
          height={chh}
          strokeWidth={0.2}
          className={cn(CELL_FILL, CELL_STROKE)}
        />
      ))}
    </Sheet>
  );
}

/** Miniature diagram of the physical media a print profile produces. */
export function PrintProfileThumb({ id, className }: { id: Output; className?: string }) {
  const stock = id in STOCKS ? STOCKS[id as StockId] : null;
  return (
    <svg viewBox="0 0 44 32" className={cn("h-8 w-11", className)} aria-hidden="true" focusable="false">
      {id === "tape" && (
        <>
          <rect x="2" y="11" width="40" height="10" rx="1.6" strokeWidth={0.45} className={PAGE_STROKE} />
          <path d="M15 11v10M29 11v10" className="stroke-zinc-500" strokeWidth={0.35} strokeDasharray="1.2 1.2" />
        </>
      )}
      {stock && <StockThumb id={id as StockId} />}
      {id === "a4" && <SheetGridThumb w={210} h={297} />}
      {id === "letter" && <SheetGridThumb w={PAGE.w} h={PAGE.h} />}
    </svg>
  );
}
