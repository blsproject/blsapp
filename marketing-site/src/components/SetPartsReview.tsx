import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { ensureDrawing, drawingAvailable } from "@/lib/artwork-catalog";
import { drawingPrims, type Settings } from "@/lib/label";
import { PrimsSvg } from "@/components/PrimsSvg";
import {
  fetchSetParts,
  normalizeSetNumber,
  swatchColor,
  type SetPart,
  type SetPartsResponse,
} from "@/lib/set-inventory";
import { parseRebrickableInventoryCsv } from "@/lib/inventory-csv";
import { importSetFile, SET_FILE_ACCEPT } from "@/lib/set-file-import";
import { fetchLegoColors, paletteDisplayName } from "@/lib/lego-colors";
import {
  colorEntries,
  indexPalette,
  initialSelection,
  legacyEntries,
  type PaletteIndex,
  type SetEntry,
  type SetPartsSelection,
} from "@/lib/set-part-colors";

export interface SetPartsReviewCatalogPart {
  id: string;
  name: string;
  drawingId?: string | null;
}

export interface SetPartsReviewProps {
  onClose: () => void;
  onAddItems: (items: SetPartsSelection[]) => void;
  partsById: ReadonlyMap<string, SetPartsReviewCatalogPart>;
  style?: Settings["style"];
  drawingColor?: string;
}

interface Selection {
  checked: boolean;
  /** Kept as typed text so the field can be edited freely; validated on add. */
  qty: string;
}

type LoadState =
  | { status: "idle" }
  | { status: "loading"; setNum: string }
  | { status: "error"; message: string }
  | { status: "ready"; data: SetPartsResponse };

const parseQty = (value: string): number | null => {
  if (!/^\d+$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Color mode uses one entry per imported color; otherwise one entry per part (legacy). */
const buildEntries = (parts: SetPart[], colorMode: boolean, palette: PaletteIndex | null | undefined, isMatched: (id: string) => boolean): SetEntry[] =>
  colorMode && palette ? colorEntries(parts, palette, isMatched) : legacyEntries(parts, isMatched);

export function SetPartsReview({ onClose, onAddItems, partsById, style = "shaded", drawingColor = "#333333" }: SetPartsReviewProps) {
  const [input, setInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>({ status: "idle" });
  const [selection, setSelection] = useState<Record<string, Selection>>({});
  const [importNote, setImportNote] = useState<string | null>(null);
  /** One-time per loaded set. Off by default; never persisted. */
  const [colorMode, setColorMode] = useState(false);
  /** undefined = loading, null = unavailable, otherwise the palette keyed by Rebrickable color id. */
  const [palette, setPalette] = useState<PaletteIndex | null | undefined>(undefined);
  /** Part ids whose color list is collapsed. Multicolor parts start expanded. */
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Cancel any in-flight request when the dialog unmounts.
  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (state.status === "idle") inputRef.current?.focus();
  }, [state.status]);

  // Palette (with Rebrickable ids) is cached per page load; a failure only disables color mode.
  useEffect(() => {
    let live = true;
    fetchLegoColors().then((colors) => {
      if (live) setPalette(colors ? indexPalette(colors.map((c) => ({ id: c.id, name: paletteDisplayName(c), hex: c.hex }))) : null);
    });
    return () => {
      live = false;
    };
  }, []);

  const [thumbVersion, setThumbVersion] = useState(0);
  const thumbIds = useMemo(
    () => (state.status === "ready" ? state.data.parts.map((part) => part.partId).filter((id) => partsById.has(id) && drawingAvailable(id)) : []),
    [state, partsById],
  );
  useEffect(() => {
    let live = true;
    if (thumbIds.length === 0) return () => { live = false; };
    Promise.allSettled(thumbIds.map((id) => ensureDrawing(id))).then(() => { if (live) setThumbVersion((version) => version + 1); });
    return () => { live = false; };
  }, [thumbIds]);

  const isMatched = (partId: string) => partsById.has(partId);

  const rows = useMemo(() => {
    if (state.status !== "ready") return [];
    return state.data.parts.map((part) => {
      const catalog = partsById.get(part.partId);
      return {
        partId: part.partId,
        name: catalog?.name ?? part.name,
        matched: !!catalog,
        quantity: part.quantity,
        colors: part.colors,
      };
    });
  }, [state, partsById]);

  const matchedRows = rows.filter((r) => r.matched);
  const unmatchedRows = rows.filter((r) => !r.matched);

  const entries = useMemo(
    () => (state.status === "ready" ? buildEntries(state.data.parts, colorMode, palette, (id) => partsById.has(id)) : []),
    [state, colorMode, palette, partsById],
  );
  const entriesByPart = useMemo(() => {
    const map = new Map<string, SetEntry[]>();
    for (const entry of entries) {
      const list = map.get(entry.partId);
      if (list) list.push(entry);
      else map.set(entry.partId, [entry]);
    }
    return map;
  }, [entries]);

  const selectableEntries = entries.filter((e) => !e.unavailable);
  const selectedEntries = selectableEntries.filter((e) => selection[e.key]?.checked);
  const invalidSelected = selectedEntries.filter((e) => parseQty(selection[e.key]?.qty ?? "") === null);
  const canAdd = selectedEntries.length > 0 && invalidSelected.length === 0;

  const seedFor = (parts: SetPart[], mode: boolean) => initialSelection(buildEntries(parts, mode, palette, isMatched));

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const setNum = normalizeSetNumber(input);
    if (!setNum) {
      setInputError("Enter a Rebrickable set number, such as 31120 or 31120-1.");
      return;
    }
    setInputError(null);
    setImportNote(null);
    setInput(setNum);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: "loading", setNum });
    try {
      const data = await fetchSetParts(setNum, controller.signal);
      if (controller.signal.aborted) return;
      setColorMode(false);
      setCollapsed(new Set());
      setSelection(seedFor(data.parts, false));
      setState({ status: "ready", data });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : "Something went wrong. Try again.";
      setState({ status: "error", message });
    }
  };

  const changeSet = () => {
    abortRef.current?.abort();
    setSelection({});
    setColorMode(false);
    setInputError(null);
    setImportNote(null);
    setState({ status: "idle" });
  };

  const applyLoaded = (data: SetPartsResponse, note: string | null) => {
    setColorMode(false);
    setCollapsed(new Set());
    setSelection(seedFor(data.parts, false));
    setImportNote(note);
    setState({ status: "ready", data });
  };

  const importFile = async (file: File) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setInputError(null);
    setImportNote(null);

    if (/\.csv$/i.test(file.name)) {
      const parsed = parseRebrickableInventoryCsv(await file.text());
      if (parsed) {
        const notes = [`${parsed.parts.length.toLocaleString()} unique parts from ${parsed.rowCount.toLocaleString()} rows`];
        if (parsed.spareRowsSkipped > 0) notes.push(`${parsed.spareRowsSkipped.toLocaleString()} spare rows skipped`);
        if (parsed.invalidRows.length > 0) notes.push(`${parsed.invalidRows.length.toLocaleString()} unreadable rows skipped`);
        applyLoaded(
          {
            source: "File import",
            set: {
              setNum: "File import",
              name: file.name,
              year: null,
              numParts: parsed.parts.reduce((sum, part) => sum + part.quantity, 0),
              imageUrl: null,
            },
            parts: parsed.parts,
          },
          notes.join(" · "),
        );
        return;
      }
    }

    setState({ status: "loading", setNum: file.name });
    try {
      const data = await importSetFile(file, controller.signal);
      if (controller.signal.aborted) return;
      const { report } = data;
      const notes = [`${data.parts.length.toLocaleString()} unique parts from ${report.rowCount.toLocaleString()} rows`];
      if (report.spareRowsSkipped > 0) notes.push(`${report.spareRowsSkipped.toLocaleString()} spare rows skipped`);
      if (report.nonPartRowsSkipped > 0) notes.push(`${report.nonPartRowsSkipped.toLocaleString()} non-part rows skipped`);
      if (report.invalidRows > 0) notes.push(`${report.invalidRows.toLocaleString()} unreadable rows skipped`);
      if (report.unmatchedCount > 0) {
        const sample = report.unmatchedIds.slice(0, 3).join(", ");
        notes.push(`${report.unmatchedCount.toLocaleString()} IDs not found in Rebrickable${sample ? ` (e.g. ${sample})` : ""}`);
      }
      applyLoaded(data, `${report.format} · ${notes.join(" · ")}`);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : "Something went wrong. Try again.";
      setState({ status: "error", message });
    }
  };

  const toggleColorMode = (on: boolean) => {
    if (state.status !== "ready") return;
    setColorMode(on);
    setCollapsed(new Set());
    setSelection(seedFor(state.data.parts, on));
  };

  const togglePart = (partId: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  };

  const updateRow = (key: string, patch: Partial<Selection>) => {
    setSelection((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? { checked: true, qty: "" }), ...patch },
    }));
  };

  const allSelectableChecked = selectableEntries.length > 0 && selectedEntries.length === selectableEntries.length;

  const setAllChecked = (checked: boolean) => {
    setSelection((prev) => {
      const next = { ...prev };
      for (const e of selectableEntries) {
        next[e.key] = { ...(prev[e.key] ?? { qty: "1" }), checked };
      }
      return next;
    });
  };

  const addSelected = () => {
    if (!canAdd) return;
    onAddItems(
      selectedEntries.map((e) => ({
        partId: e.partId,
        quantity: parseQty(selection[e.key].qty) as number,
        ...(e.partColor ? { partColor: e.partColor } : {}),
      })),
    );
  };

  const isLoading = state.status === "loading";
  const isReady = state.status === "ready";
  const loadedSet = isReady ? state.data.set : null;

  const colorModeDisabled = !isReady || palette === undefined || palette === null;
  const colorModeHint =
    palette === null
      ? "Color list unavailable right now."
      : palette === undefined
        ? "Loading color list…"
        : "Matches each imported color to the LEGO palette. Unmatched colors stay unselected.";

  const renderThumb = (partId: string, matched: boolean) => (
    <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-black/5 bg-zinc-50" aria-hidden="true">
      {matched && drawingAvailable(partId) ? (
        <PrimsSvg
          key={`${partId}-${thumbVersion}`}
          prims={drawingPrims(partId, { x: 5, y: 5, w: 90, h: 64 }, 1.15, style, drawingColor, true)}
          w={100}
          h={74}
          className="size-full"
        />
      ) : null}
    </span>
  );

  const renderQty = (key: string, sel: Selection | undefined, disabled: boolean) => {
    const qtyValid = parseQty(sel?.qty ?? "") !== null;
    return (
      <div className="flex flex-col items-end gap-1">
        <label htmlFor={`qty-${key}`} className="sr-only">
          Quantity for {key}
        </label>
        <input
          id={`qty-${key}`}
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          disabled={disabled || !sel?.checked}
          value={sel?.qty ?? ""}
          aria-invalid={sel?.checked && !qtyValid ? true : undefined}
          onChange={(e) => updateRow(key, { qty: e.target.value })}
          className={cn(
            "h-8 w-20 rounded-lg border bg-white px-2 text-right text-sm tabular-nums text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:bg-zinc-50 disabled:text-zinc-400",
            sel?.checked && !qtyValid ? "border-red-400" : "border-black/10",
          )}
        />
        {sel?.checked && !qtyValid && <span className="text-[11px] text-red-600">Whole number ≥ 1</span>}
      </div>
    );
  };

  /** Palette color chip (filled) or an unresolved marker (dashed, unfilled). Display only. */
  const renderColorChip = (entry: SetEntry | undefined) => (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-3 shrink-0 rounded-full ring-1",
        entry?.partColor ? "ring-black/10" : "border border-dashed border-amber-600 ring-0",
      )}
      style={entry?.partColor ? { backgroundColor: entry.partColor.hex } : undefined}
    />
  );

  const renderUnresolved = (reason: string) => (
    <span className="inline-flex items-center gap-1 font-medium text-amber-700">
      <AlertCircle className="size-3.5" aria-hidden="true" />
      {reason}
    </span>
  );

  return (
    <div className="mx-auto w-full max-w-3xl pb-28 pt-6 lg:pb-10">
      <div className="flex flex-col overflow-hidden rounded-2xl bg-card shadow-sm ring-1 ring-black/5">
        <div className="flex-1 px-6 py-5">
          {!isReady && (
            <>
              <p className="mb-4 text-sm leading-relaxed text-zinc-600">
                Enter a LEGO set number to view its full inventory and add the pieces you need straight to your label queue.
              </p>
            <form onSubmit={submit} noValidate className="space-y-2">
              <div className="flex gap-2">
                <input
                  ref={inputRef}
                  id="set-number-input"
                  aria-label="Set number"
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="31120 or 31120-1"
                  value={input}
                  disabled={isLoading}
                  aria-invalid={inputError ? true : undefined}
                  aria-describedby="set-number-help"
                  onChange={(e) => {
                    setInput(e.target.value);
                    if (inputError) setInputError(null);
                  }}
                  className={cn(
                    "h-10 min-w-0 flex-1 rounded-lg border bg-white px-3 text-sm tabular-nums text-foreground placeholder:text-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-60",
                    inputError ? "border-red-400" : "border-black/10",
                  )}
                />
                <button
                  type="submit"
                  disabled={isLoading || input.trim() === ""}
                  className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 disabled:opacity-50"
                >
                  {isLoading && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                  {isLoading ? "Loading…" : "Load set parts"}
                </button>
              </div>
              <p id="set-number-help" className={cn("text-xs", inputError ? "text-red-600" : "text-muted-foreground")}>
                {inputError ?? "Set numbers from rebrickable.com. A missing suffix defaults to -1."}
              </p>
              {state.status === "error" && (
                <div
                  role="alert"
                  className="mt-3 flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-700"
                >
                  <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span>{state.message}</span>
                </div>
              )}
              {isLoading && (
                <p role="status" className="pt-3 text-sm text-muted-foreground">
                  Fetching the inventory for {state.setNum}…
                </p>
              )}
            </form>
            </>
          )}

          {!isReady && (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-black/5 pt-4">
              <p className="text-sm leading-relaxed text-zinc-600">
                Got a list already?
                <br />
                Import your part file from{" "}
                <a className="font-semibold underline underline-offset-2" href="https://rebrickable.com/" target="_blank" rel="noreferrer">Rebrickable</a>{" "}
                (CSV), <a className="font-semibold underline underline-offset-2" href="https://www.bricklink.com/" target="_blank" rel="noreferrer">BrickLink</a>{" "}
                (XML), <a className="font-semibold underline underline-offset-2" href="https://brickstore.dev/" target="_blank" rel="noreferrer">BrickStore</a>{" "}
                (BSX), or{" "}
                <a className="font-semibold underline underline-offset-2" href="https://www.lego.com/en-us/pick-and-build/pick-a-brick" target="_blank" rel="noreferrer">LEGO® Pick-a-Brick</a>{" "}
                (CSV) to generate labels in seconds.
              </p>
              <input
                ref={fileRef}
                type="file"
                accept={SET_FILE_ACCEPT}
                aria-label="Import set or list file"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void importFile(file);
                }}
              />
              <button
                type="button"
                disabled={isLoading}
                onClick={() => fileRef.current?.click()}
                className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg border border-black/10 bg-white px-4 text-sm font-medium text-foreground transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:opacity-50"
              >
                Import File
              </button>
            </div>
          )}

          {isReady && loadedSet && (
            <div className="space-y-5">
              <section className="flex items-center gap-4 rounded-xl bg-background px-4 py-3.5">
                {loadedSet.imageUrl && (
                  <img
                    src={loadedSet.imageUrl}
                    alt={`Box image for ${loadedSet.name}`}
                    referrerPolicy="no-referrer"
                    onError={(event) => { event.currentTarget.style.display = "none"; }}
                    className="size-20 shrink-0 rounded-lg border border-black/5 bg-white object-contain p-1"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-foreground">{loadedSet.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                    {loadedSet.setNum}
                    {loadedSet.year ? ` · ${loadedSet.year}` : ""}
                    {` · ${loadedSet.numParts.toLocaleString()} pieces`}
                  </p>
                </div>
                <div className="flex shrink-0 items-start gap-4">
                  <button
                    type="button"
                    onClick={changeSet}
                    className="rounded-md text-xs font-medium text-[var(--primary)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
                  >
                    Different set
                  </button>
                </div>
              </section>

              <div className="flex items-start justify-between gap-4 rounded-xl border border-black/5 px-4 py-3">
                <div className="min-w-0">
                  <label className={cn("flex items-center gap-2.5 text-sm font-medium text-foreground", colorModeDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer")}>
                    <input
                      type="checkbox"
                      checked={colorMode}
                      disabled={colorModeDisabled}
                      onChange={(e) => toggleColorMode(e.target.checked)}
                      aria-describedby="color-mode-hint"
                      className="size-4 shrink-0 cursor-pointer rounded accent-[var(--primary)] disabled:cursor-not-allowed"
                    />
                    Include imported part colors
                  </label>
                  <p id="color-mode-hint" className="mt-1 pl-6 text-xs leading-relaxed text-muted-foreground">
                    {colorMode
                      ? "Each selected color prints as its own label, using its palette color."
                      : colorModeHint}
                  </p>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-muted-foreground">
                {colorMode
                  ? "Spare parts are excluded. Each selected color prints as its own label."
                  : "Spare parts are excluded. Labels are not color-specific, so colors below are for review only."}
              </p>
              {importNote && <p className="text-xs text-muted-foreground tabular-nums">{importNote}</p>}

              {unmatchedRows.length > 0 && (
                <section
                  aria-labelledby="unmatched-title"
                  className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900"
                >
                  <h3 id="unmatched-title" className="flex items-center gap-2 text-sm font-medium">
                    <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                    {plural(unmatchedRows.length, "part is", "parts are")} not in the catalog and cannot be added. These are usually things like sticker sheets.
                  </h3>
                  <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Unmatched part IDs">
                    {unmatchedRows.map((r) => (
                      <li
                        key={r.partId}
                        className="rounded-md bg-white/70 px-2 py-0.5 font-mono text-xs tabular-nums ring-1 ring-amber-200"
                      >
                        {r.partId}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section aria-labelledby="parts-title">
                <div className="mb-2 flex items-center justify-between gap-3">
                  <h3 id="parts-title" className="text-sm font-medium text-foreground">
                    {matchedRows.length} of {rows.length} part types matched
                  </h3>
                  {selectableEntries.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setAllChecked(!allSelectableChecked)}
                      className="rounded-md text-xs font-medium text-[var(--primary)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
                    >
                      {allSelectableChecked ? "Clear selection" : "Select all"}
                    </button>
                  )}
                </div>

                <ul className="divide-y divide-black/5 overflow-hidden rounded-xl border border-black/5">
                  {rows.map((r) => {
                    const partEntries = entriesByPart.get(r.partId) ?? [];
                    const multi = colorMode && partEntries.length > 1;

                    if (multi) {
                      const expanded = !collapsed.has(r.partId);
                      const selectedCount = partEntries.filter((e) => !e.unavailable && selection[e.key]?.checked).length;
                      const unresolvedCount = partEntries.filter((e) => e.unavailable).length;
                      const listId = `colors-${r.partId}`;
                      return (
                        <li key={r.partId} className="bg-white">
                          <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
                            <span className="size-4 shrink-0" aria-hidden="true" />
                            {renderThumb(r.partId, r.matched)}
                            <div className="min-w-0">
                              <span className="block truncate text-sm font-medium text-foreground">{r.name}</span>
                              <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                                <span className="font-mono tabular-nums">{r.partId}</span>
                                <span className="tabular-nums">
                                  {partEntries.length} colors · {selectedCount} selected
                                </span>
                                {unresolvedCount > 0 && renderUnresolved(`${unresolvedCount} not in palette`)}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => togglePart(r.partId)}
                              aria-expanded={expanded}
                              aria-controls={listId}
                              aria-label={`${expanded ? "Hide" : "Show"} colors for ${r.name}`}
                              className="inline-flex size-8 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-black/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
                            >
                              <ChevronDown className={cn("size-4 transition-transform duration-200", expanded && "rotate-180")} aria-hidden="true" />
                            </button>
                          </div>

                          {expanded && (
                            <ul id={listId} aria-label={`Colors for ${r.name}`} className="divide-y divide-black/5 border-t border-black/5 bg-zinc-50/60">
                              {partEntries.map((e) => {
                                const sel = selection[e.key];
                                const checkboxId = `part-${e.key}`;
                                return (
                                  <li
                                    key={e.key}
                                    className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3 py-2.5 pl-4 pr-4"
                                  >
                                    <input
                                      id={checkboxId}
                                      type="checkbox"
                                      disabled={!!e.unavailable}
                                      checked={!e.unavailable && !!sel?.checked}
                                      onChange={(ev) => updateRow(e.key, { checked: ev.target.checked })}
                                      aria-describedby={e.unavailable ? `${checkboxId}-status` : undefined}
                                      className="size-4 shrink-0 cursor-pointer rounded accent-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40"
                                    />
                                    <span className="flex size-10 shrink-0 items-center justify-center" aria-hidden="true">
                                      {renderColorChip(e)}
                                    </span>
                                    <label htmlFor={checkboxId} className={cn("min-w-0", e.unavailable ? "cursor-not-allowed" : "cursor-pointer")}>
                                      <span className={cn("block truncate text-sm font-medium", e.unavailable ? "text-zinc-500" : "text-foreground")}>
                                        {e.colorLabel}
                                      </span>
                                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                                        <span className="tabular-nums">×{e.setQuantity} in set</span>
                                        {e.unavailable && <span id={`${checkboxId}-status`}>{renderUnresolved(e.unavailable)}</span>}
                                      </span>
                                    </label>
                                    {e.unavailable ? (
                                      <span className="pr-1 text-sm tabular-nums text-zinc-500" aria-hidden="true">
                                        —
                                      </span>
                                    ) : (
                                      renderQty(e.key, sel, false)
                                    )}
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </li>
                      );
                    }

                    const entry = partEntries[0];
                    const sel = entry ? selection[entry.key] : undefined;
                    const key = entry?.key ?? r.partId;
                    const checkboxId = `part-${key}`;
                    const unavailable = !r.matched || !!entry?.unavailable;
                    return (
                      <li
                        key={r.partId}
                        className={cn(
                          "grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-3 px-4 py-3",
                          r.matched && !unavailable ? "bg-white" : "bg-zinc-50",
                        )}
                      >
                        <input
                          id={checkboxId}
                          type="checkbox"
                          disabled={unavailable}
                          checked={!unavailable && !!sel?.checked}
                          onChange={(e) => updateRow(key, { checked: e.target.checked })}
                          aria-describedby={unavailable ? `${checkboxId}-status` : undefined}
                          className="size-4 shrink-0 cursor-pointer rounded accent-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-40"
                        />

                        {renderThumb(r.partId, r.matched)}

                        <label htmlFor={checkboxId} className={cn("min-w-0", unavailable ? "cursor-not-allowed" : "cursor-pointer")}>
                          <span
                            className={cn(
                              "block truncate text-sm font-medium",
                              !unavailable ? "text-foreground" : "text-zinc-500",
                            )}
                          >
                            {r.name}
                          </span>
                          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                            <span className="font-mono tabular-nums">{r.partId}</span>
                            {!r.matched ? (
                              <span id={`${checkboxId}-status`}>{renderUnresolved("Not in catalog")}</span>
                            ) : colorMode ? (
                              entry && (
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                                  {entry.unavailable ? (
                                    <span id={`${checkboxId}-status`} className="inline-flex items-center gap-1">
                                      {renderColorChip(entry)}
                                      <span>{entry.colorLabel}</span>
                                      {renderUnresolved(entry.unavailable)}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1">
                                      {renderColorChip(entry)}
                                      <span>
                                        {entry.colorLabel} × {entry.setQuantity}
                                      </span>
                                    </span>
                                  )}
                                </span>
                              )
                            ) : (
                              r.colors.length > 0 && (
                                <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                                  {r.colors.map((c, i) => {
                                    const swatch = swatchColor(c.rgb);
                                    return (
                                      <span key={`${c.colorId ?? "none"}-${i}`} className="inline-flex items-center gap-1">
                                        {swatch && (
                                          <span
                                            aria-hidden="true"
                                            className="inline-block size-2.5 rounded-full ring-1 ring-black/10"
                                            style={{ backgroundColor: swatch }}
                                          />
                                        )}
                                        <span>
                                          {c.colorName} × {c.quantity}
                                        </span>
                                      </span>
                                    );
                                  })}
                                </span>
                              )
                            )}
                          </span>
                        </label>

                        {r.matched && !unavailable ? (
                          renderQty(key, sel, false)
                        ) : (
                          <span className="pr-1 text-sm tabular-nums text-zinc-500" aria-label={`Quantity ${r.quantity}`}>
                            ×{r.quantity}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>

              {state.status === "ready" && state.data.source === "Rebrickable" && (
                <p className="pt-1 text-xs text-muted-foreground">
                  Set and part data from{" "}
                  <a
                    href="https://rebrickable.com/"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-[var(--primary)] underline-offset-2 hover:underline"
                  >
                    Rebrickable
                  </a>
                  .
                </p>
              )}
            </div>
          )}
        </div>

        {isReady && (
          <footer className="flex items-center justify-between gap-3 border-t border-black/5 px-6 py-4">
            <p className="text-xs text-muted-foreground tabular-nums" role="status">
              {selectedEntries.length} selected
              {invalidSelected.length > 0 && <span className="text-red-600"> · fix quantities to continue</span>}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="h-9 rounded-lg px-4 text-sm font-medium text-foreground transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={addSelected}
                disabled={!canAdd}
                className="h-9 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 disabled:opacity-50"
              >
                Add {plural(selectedEntries.length, "part", "parts")} to queue
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}

export default SetPartsReview;
