import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  fetchLegoPalette,
  filterPalette,
  getCachedLegoPalette,
  isQrSafe,
  loadRecent,
  pushRecent,
  saveRecent,
  type PaletteColor,
  type PaletteGroup,
} from "@/lib/lego-colors";

export type { PaletteColor };

/**
 * Standard LEGO color families (BrickLink names + official RGB values).
 * Shared by artwork ink, border ink, custom text ink and the QR modules.
 */
export const LEGO_PALETTE: { group: string; colors: PaletteColor[] }[] = [
  {
    group: "Neutrals",
    colors: [
      { name: "Black", hex: "#05131d" },
      { name: "White", hex: "#ffffff" },
      { name: "Light Bluish Gray", hex: "#a0a5a9" },
      { name: "Dark Bluish Gray", hex: "#6c6e68" },
      { name: "Tan", hex: "#e4cd9e" },
      { name: "Reddish Brown", hex: "#582a12" },
    ],
  },
  {
    group: "Primary & Brights",
    colors: [
      { name: "Bright Red", hex: "#c91a09" },
      { name: "Bright Blue", hex: "#0055bf" },
      { name: "Bright Yellow", hex: "#f2cd37" },
      { name: "Bright Green", hex: "#4b9f4a" },
      { name: "Dark Green", hex: "#184632" },
      { name: "Bright Orange", hex: "#fe8a18" },
    ],
  },
  {
    group: "Modern Staples",
    colors: [
      { name: "Dark Azure", hex: "#078bc9" },
      { name: "Medium Azure", hex: "#36aebf" },
      { name: "Lime", hex: "#bbe90b" },
      { name: "Dark Red", hex: "#720e0f" },
      { name: "Dark Blue", hex: "#0a3463" },
    ],
  },
];

export const LEGO_COLORS: PaletteColor[] = LEGO_PALETTE.flatMap((g) => g.colors);

/** Flat list, kept for callers that only need the named inks. */
export const NAMED_COLORS = LEGO_COLORS;

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** Curated fallback used until (or unless) the full LEGO list loads. */
const CURATED_GROUPS: PaletteGroup[] = LEGO_PALETTE;

function Dot({ hex, className }: { hex: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block h-3.5 w-3.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,0.16)]", className)}
      style={{ background: hex }}
    />
  );
}

/**
 * Ink color control: a dropdown of LEGO colors (searchable, each row shows a
 * color dot before its name; QR mode hides light colors), a native custom
 * picker and a hex field. Values are `#rrggbb`.
 */
export function ColorField({
  label,
  value,
  onChange,
  defaultValue,
  palette = "lego",
  note,
}: {
  label: string;
  value: string;
  onChange: (hex: string, name?: string) => void;
  defaultValue?: string;
  palette?: "lego" | "qr";
  note?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [lastValue, setLastValue] = useState(value);
  // Keep the hex field in sync when the color changes elsewhere (preset, reset).
  if (value !== lastValue) {
    setLastValue(value);
    setDraft(value);
  }

  const [source, setSource] = useState<PaletteGroup[]>(() => getCachedLegoPalette() ?? CURATED_GROUPS);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    let active = true;
    fetchLegoPalette().then((groups) => {
      if (active && groups) setSource(groups);
    });
    return () => {
      active = false;
    };
  }, []);

  // Close on outside click; Escape closes and returns focus to the trigger.
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Curated common colors first; the live palette follows without repeats.
  const menuSource = useMemo<PaletteGroup[]>(() => {
    if (source === CURATED_GROUPS) return source;
    const common = new Set(LEGO_COLORS.map((c) => c.hex.toLowerCase()));
    const rest = source
      .map((g) => ({ ...g, colors: g.colors.filter((c) => !common.has(c.hex.toLowerCase())) }))
      .filter((g) => g.colors.length > 0);
    return [{ group: "Common", colors: LEGO_COLORS }, ...rest];
  }, [source]);

  const groups = useMemo(() => {
    const base = filterPalette(menuSource, query, palette === "qr");
    if (query.trim() || recent.length === 0) return base;
    const byHex = new Map(source.flatMap((g) => g.colors).map((c) => [c.hex.toLowerCase(), c] as const));
    const colors = recent
      .filter((h) => palette !== "qr" || isQrSafe(h))
      .map((h) => byHex.get(h) ?? { name: h.toUpperCase(), hex: h });
    return colors.length ? [...base, { group: "Recent", colors }] : base;
  }, [menuSource, query, palette, recent, source]);
  const total = useMemo(() => groups.reduce((n, g) => n + g.colors.length, 0), [groups]);
  const current = value.toLowerCase();
  const currentColor = useMemo(
    () => source.flatMap((g) => g.colors).find((c) => c.hex.toLowerCase() === current),
    [source, current],
  );
  const commit = (text: string) => {
    setDraft(text);
    if (HEX_RE.test(text)) {
      const hex = text.toLowerCase();
      onChange(hex, source.flatMap((g) => g.colors).find((c) => c.hex.toLowerCase() === hex)?.name);
    }
  };
  const pick = (hex: string) => {
    onChange(hex, source.flatMap((g) => g.colors).find((c) => c.hex.toLowerCase() === hex.toLowerCase())?.name);
    const next = pushRecent(recent, hex);
    setRecent(next);
    saveRecent(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  // Arrow keys, Home and End move between color options; the search box hands off to the list.
  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("[data-option]") ?? []);
    if (items.length === 0) return;
    const inInput = e.target instanceof HTMLInputElement;
    if (inInput && (e.key === "Home" || e.key === "End")) return;
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = idx < 0 ? 0 : Math.min(idx + 1, items.length - 1);
    else if (e.key === "ArrowUp") next = idx < 0 ? items.length - 1 : Math.max(idx - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next >= 0) {
      e.preventDefault();
      items[next].focus();
    }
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

      <div ref={rootRef} className="relative">
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={`${label} Color Menu`}
          onClick={() => setOpen((o) => !o)}
          className="flex h-8 w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 text-left text-[12px] text-zinc-800 transition hover:border-zinc-300 focus:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/10"
        >
          <Dot hex={value} />
          <span className="min-w-0 flex-1 truncate">
            {currentColor ? currentColor.name : "Custom color"}
          </span>
          <ChevronDown aria-hidden className={cn("h-3.5 w-3.5 shrink-0 text-zinc-400 transition", open && "rotate-180")} />
        </button>

        {open && (
          <div
            id={panelId}
            ref={panelRef}
            onKeyDown={onPanelKey}
            className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-zinc-200 bg-white p-2 shadow-lg"
          >
            <div className="relative">
              <Search aria-hidden className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="search"
                autoFocus
                aria-label={`${label} Search Colors`}
                placeholder={palette === "qr" ? "Search dark colors" : "Search colors"}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                spellCheck={false}
                className="h-7 w-full rounded-lg border border-zinc-200 bg-white pl-7 pr-2 text-[12px] text-zinc-800 outline-none transition placeholder:text-zinc-400 focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
              />
            </div>

            <div
              role="group"
              aria-label={`${label} Presets`}
              className="mt-2 max-h-64 space-y-2 overflow-y-auto overscroll-contain pr-1"
            >
              {total === 0 && (
                <p className="px-1 py-3 text-center text-[11px] text-zinc-500">No colors match “{query.trim()}”.</p>
              )}
              {groups.map((g) => (
                <div key={g.group}>
                  {(groups.length > 1 || g.group !== "All Colors") && (
                    <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">{g.group}</div>
                  )}
                  <div className="flex flex-col gap-0.5">
                    {g.colors.map((c) => {
                      const selected = current === c.hex.toLowerCase();
                      return (
                        <button
                          key={`${c.name}|${c.hex}`}
                          type="button"
                          data-option
                          aria-pressed={selected}
                          aria-label={`${c.name} ${c.hex}`}
                          title={`${c.name} ${c.hex}`}
                          onClick={() => pick(c.hex)}
                          className={cn(
                            "flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] text-zinc-700 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                            selected ? "bg-primary/10 font-medium" : "hover:bg-zinc-100",
                          )}
                        >
                          <Dot hex={c.hex} className={cn(selected && "ring-2 ring-primary ring-offset-1")} />
                          <span className="min-w-0 flex-1 truncate">{c.name}</span>
                          {selected ? (
                            <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-primary" strokeWidth={3} />
                          ) : (
                            <span aria-hidden className="font-mono text-[10px] uppercase text-zinc-400">
                              {c.hex.slice(1)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {note && <p className="text-[11px] leading-relaxed text-zinc-500">{note}</p>}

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
