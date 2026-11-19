import { useState } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** Common named inks, ordered light → dark so the palette reads as a ramp. */
export const NAMED_COLORS: { name: string; hex: string }[] = [
  { name: "Black", hex: "#000000" },
  { name: "White", hex: "#ffffff" },
  { name: "Light Grey", hex: "#a0a5a9" },
  { name: "Dark Grey", hex: "#5a5e63" },
  { name: "Red", hex: "#c91a09" },
  { name: "Blue", hex: "#0055bf" },
  { name: "Dark Azure", hex: "#078bc9" },
  { name: "Green", hex: "#237841" },
  { name: "Yellow", hex: "#f2cd37" },
];

const HEX_RE = /^#[0-9a-f]{6}$/i;

function isLight(hex: string) {
  const raw = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(raw)) return false;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
}

/**
 * Ink colour control: named swatches (names stay visible on small screens),
 * a native custom picker and a hex field. Values are `#rrggbb`.
 */
export function ColorField({
  label,
  value,
  onChange,
  defaultValue,
}: {
  label: string;
  value: string;
  onChange: (hex: string) => void;
  defaultValue?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [lastValue, setLastValue] = useState(value);
  // Keep the hex field in sync when the colour changes elsewhere (preset, reset).
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(value);
  }

  const current = value.toLowerCase();
  const commit = (text: string) => {
    setDraft(text);
    if (HEX_RE.test(text)) onChange(text.toLowerCase());
  };

  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 bg-white px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-zinc-500">{label}</span>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[11px] uppercase tabular-nums text-zinc-500">{value}</span>
          {defaultValue && current !== defaultValue.toLowerCase() && (
            <button
              type="button"
              onClick={() => onChange(defaultValue)}
              className="rounded text-[11px] font-medium text-zinc-500 transition hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <div role="group" aria-label={`${label} Presets`} className="grid grid-cols-3 gap-1 sm:grid-cols-5">
        {NAMED_COLORS.map((c) => {
          const selected = current === c.hex.toLowerCase();
          return (
            <button
              key={c.hex}
              type="button"
              aria-pressed={selected}
              aria-label={`${c.name} ${c.hex}`}
              title={`${c.name} ${c.hex}`}
              onClick={() => onChange(c.hex)}
              className={cn(
                "flex flex-col items-center gap-1 rounded-lg px-1 py-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                selected ? "bg-primary/10" : "hover:bg-zinc-100",
              )}
            >
              <span
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.16)]",
                  selected && "ring-2 ring-primary ring-offset-1",
                )}
                style={{ background: c.hex }}
              >
                {selected && (
                  <Check className={cn("h-3.5 w-3.5", isLight(c.hex) ? "text-zinc-900" : "text-white")} strokeWidth={3} />
                )}
              </span>
              <span className="text-[10px] leading-tight text-zinc-600">{c.name}</span>
            </button>
          );
        })}
      </div>

      <div className="flex items-center gap-2 border-t border-zinc-100 pt-2">
        <label
          className="relative h-7 w-7 shrink-0 cursor-pointer overflow-hidden rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.16)] focus-within:ring-2 focus-within:ring-primary/60 focus-within:ring-offset-1"
          style={{ background: value }}
        >
          <input
            type="color"
            aria-label={`${label} Custom`}
            value={HEX_RE.test(value) ? value : "#000000"}
            onChange={(e) => onChange(e.target.value)}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>
        <span className="text-[12px] text-zinc-600">Custom</span>
        <input
          type="text"
          aria-label={`${label} Hex`}
          value={draft}
          onChange={(e) => commit(e.target.value)}
          onBlur={() => setDraft(value)}
          spellCheck={false}
          className="ml-auto h-7 w-[92px] rounded-lg border border-zinc-200 px-2 font-mono text-[12px] uppercase text-zinc-800 outline-none transition focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
        />
      </div>
    </div>
  );
}
