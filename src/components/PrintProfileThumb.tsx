import { cn } from "@/lib/utils";
import type { Output } from "@/lib/label";

export const PRINT_PROFILES: { id: Output; name: string; spec: string }[] = [
  { id: "tape", name: "P-touch Tape", spec: "LBX · 6–36 mm" },
  { id: "avery5167", name: "Avery 5167", spec: "4 × 20 · 80/sheet" },
  { id: "avery5260", name: "Avery 5260", spec: "3 × 10 · 30/sheet" },
  { id: "avery4150", name: "Avery 4150", spec: "Roll · 1⅛ × 3½ in" },
  { id: "a4", name: "A4 Sheet", spec: "210 × 297 mm" },
  { id: "letter", name: "Letter Sheet", spec: "8.5 × 11 in" },
];

const CELL = "fill-white stroke-zinc-300";

function Grid({ cols, rows, x, y, w, h, gap = 0.6 }: { cols: number; rows: number; x: number; y: number; w: number; h: number; gap?: number }) {
  const cw = (w - gap * (cols - 1)) / cols;
  const ch = (h - gap * (rows - 1)) / rows;
  const cells = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push(
        <rect
          key={`${r}-${c}`}
          x={x + c * (cw + gap)}
          y={y + r * (ch + gap)}
          width={cw}
          height={ch}
          rx={0.35}
          strokeWidth={0.35}
          className={CELL}
        />,
      );
    }
  }
  return <>{cells}</>;
}

/** Miniature diagram of the physical media a print profile produces. */
export function PrintProfileThumb({ id, className }: { id: Output; className?: string }) {
  return (
    <svg viewBox="0 0 44 32" className={cn("h-8 w-11", className)} aria-hidden="true" focusable="false">
      {id === "tape" && (
        <>
          <rect x="2" y="11" width="40" height="10" rx="1.6" className="fill-white stroke-zinc-300" strokeWidth="0.7" />
          <path d="M15 11v10M29 11v10" className="stroke-zinc-300" strokeWidth="0.6" strokeDasharray="1.2 1.2" />
        </>
      )}
      {id === "avery5167" && (
        <>
          <rect x="9" y="2" width="26" height="28" rx="1" className="fill-white stroke-zinc-300" strokeWidth="0.7" />
          <Grid cols={4} rows={20} x={10.4} y={3.4} w={23.2} h={25.2} gap={0.35} />
        </>
      )}
      {id === "avery5260" && (
        <>
          <rect x="9" y="2" width="26" height="28" rx="1" className="fill-white stroke-zinc-300" strokeWidth="0.7" />
          <Grid cols={3} rows={10} x={10.4} y={3.4} w={23.2} h={25.2} gap={0.5} />
        </>
      )}
      {id === "avery4150" && (
        <>
          <rect x="4" y="10" width="36" height="12" rx="1.4" className="fill-white stroke-zinc-300" strokeWidth="0.7" />
          <path d="M4 10a6 6 0 0 1 0 12" className="fill-none stroke-zinc-300" strokeWidth="0.7" />
          <path d="M18 10v12M32 10v12" className="stroke-zinc-300" strokeWidth="0.6" strokeDasharray="1.2 1.2" />
        </>
      )}
      {(id === "a4" || id === "letter") && (
        <>
          <rect
            x={id === "a4" ? 12 : 11}
            y="2"
            width={id === "a4" ? 20 : 22}
            height="28"
            rx="1"
            className="fill-white stroke-zinc-300"
            strokeWidth="0.7"
          />
          <Grid cols={3} rows={7} x={id === "a4" ? 13.6 : 12.6} y={3.6} w={id === "a4" ? 16.8 : 18.8} h={24.8} gap={0.5} />
        </>
      )}
    </svg>
  );
}
