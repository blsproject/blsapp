import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileSearch, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { PrimsSvg } from "@/components/PrimsSvg";
import { PRINT_PROFILES } from "@/components/PrintProfileThumb";
import {
  STOCKS,
  buildPages,
  expand,
  labelLength,
  settingsForOutput,
  stockOf,
  wantsBrandLabel,
  type Output,
  type Page,
  type QueueItem,
  type Settings,
  type StockId,
} from "@/lib/label";
import { ensureDrawing } from "@/lib/artwork-catalog";

const SHEET_SIZES: Record<"a4" | "letter", { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 },
};

const mm = (v: number) => `${Number(v.toFixed(1))} mm`;

/** Die-cut outlines for every cell of a precut sheet, empty cells included. */
function stockOutlines(output: Output) {
  if (!(output in STOCKS)) return null;
  const stock = STOCKS[output as StockId];
  if (stock.roll) return null;
  const cols = stock.cols ?? 1;
  const rows = stock.rows ?? 1;
  const cells: { x: number; y: number; w: number; h: number }[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cells.push({
        x: (stock.x0 ?? 0) + c * (stock.dx ?? stock.w),
        y: (stock.y0 ?? 0) + r * (stock.dy ?? stock.h),
        w: stock.w,
        h: stock.h,
      });
    }
  }
  return { cells, per: cols * rows };
}

/** Labels actually placed on a page, mirroring the grid maths in buildPages. */
function labelsOnPage(index: number, settings: Settings, queue: QueueItem[], total: number) {
  const s = settingsForOutput(settings);
  if (s.output === "tape") return s.tapeLayout === "continuous" ? total : 1;
  if (STOCKS[s.output as StockId]?.roll) return 1;
  const outlines = stockOutlines(s.output);
  if (outlines) return Math.max(0, Math.min(outlines.per, total - outlines.per * index));
  // A4/Letter: 10 mm margin, 3 mm gap, one shared label length for the sheet.
  const sheet = SHEET_SIZES[s.output as "a4" | "letter"];
  const labels = expand(queue);
  const len = Math.min(
    sheet.w - 20,
    labels.reduce((m, r) => Math.max(m, labelLength(r, settings)), 14),
  );
  const cols = Math.max(1, Math.floor((sheet.w - 20 + 3) / (len + 3)));
  const rows = Math.max(1, Math.floor((sheet.h - 20 + 3) / (s.tape + 3)));
  const per = cols * rows;
  return Math.max(0, Math.min(per, total - per * index));
}

export function PrintPreviewModal(props: {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  queue: QueueItem[];
  totalLabels: number;
}) {
  // Mounted only while open, so every opening starts from a clean loading state.
  return props.open ? <PreviewDialog {...props} /> : null;
}

function PreviewDialog({
  onClose,
  settings,
  queue,
  totalLabels,
}: {
  open: boolean;
  onClose: () => void;
  settings: Settings;
  queue: QueueItem[];
  totalLabels: number;
}) {
  const [pages, setPages] = useState<Page[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  const profile =
    PRINT_PROFILES.find((p) => p.id === settings.output) ??
    PRINT_PROFILES.find((p) => p.aliases?.includes(settings.output));
  const outlines = useMemo(() => stockOutlines(settings.output), [settings.output]);

  // Build the real export pages, exactly like Export does (drawings first).
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        if (settings.showDrawing) {
          await Promise.all([...new Set(queue.map((q) => q.partId))].map(ensureDrawing));
        }
        const built = buildPages(queue, settings);
        if (!live) return;
        setPages(built);
        setStatus("ready");
      } catch (err) {
        if (!live) return;
        setError(err instanceof Error ? err.message : "Could not build the print preview. Please retry.");
        setStatus("error");
      }
    })();
    return () => {
      live = false;
    };
  }, [queue, settings]);

  // Focus handling: move focus in, restore it on close, trap Tab inside.
  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    const node = dialogRef.current;
    node?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && node) {
        const focusable = node.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      restoreRef.current?.focus?.();
    };
  }, [onClose]);

  const pageCount = pages.length;
  const page = pages[Math.min(index, Math.max(0, pageCount - 1))];
  const go = useCallback(
    (delta: number) => setIndex((i) => Math.max(0, Math.min(pageCount - 1, i + delta))),
    [pageCount],
  );

  useEffect(() => {
    const onArrow = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") go(-1);
      if (e.key === "ArrowRight") go(1);
    };
    document.addEventListener("keydown", onArrow);
    return () => document.removeEventListener("keydown", onArrow);
  }, [go]);

  // The brand label occupies one extra slot after the last label.
  const placed = totalLabels + (wantsBrandLabel(settings, totalLabels) ? 1 : 0);
  const onPage = page ? labelsOnPage(index, settings, queue, placed) : 0;
  const mediaLabel = stockOf(settings.output)?.name ?? (profile ? `${profile.name} · ${profile.spec}` : settings.output);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div
        className="absolute inset-0 bg-zinc-950/45 backdrop-blur-sm animate-in fade-in duration-150"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="print-preview-title"
        aria-describedby="print-preview-media"
        tabIndex={-1}
        className="relative flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl outline-none ring-1 ring-black/10 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:max-h-[88dvh] sm:rounded-2xl sm:zoom-in-95"
      >
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-zinc-200/80 px-4 py-3 sm:px-5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <FileSearch className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="print-preview-title" className="text-[15px] font-semibold leading-tight text-zinc-900">
              Print Preview
            </h2>
            <p id="print-preview-media" className="mt-0.5 truncate text-[12px] text-zinc-500">
              {mediaLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Print Preview"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto bg-zinc-100/70 px-4 py-4 sm:px-5">
          {status === "loading" && (
            <div className="flex h-56 flex-col items-center justify-center gap-2 text-[13px] text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              Preparing Artwork…
            </div>
          )}

          {status === "error" && (
            <div className="mx-auto max-w-md rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-700">
              <p className="font-medium">Preview Unavailable</p>
              <p className="mt-1 leading-relaxed">{error}</p>
            </div>
          )}

          {status === "ready" && page && (
            <div className="mx-auto w-full" style={{ maxWidth: `min(560px, calc(58dvh * ${page.w / page.h}))` }}>
              <div className="relative overflow-hidden rounded-[3px] bg-white shadow-[0_8px_28px_rgba(0,0,0,0.18)] ring-1 ring-black/10">
                <PrimsSvg
                  prims={page.prims}
                  w={page.w}
                  h={page.h}
                  className="block h-auto w-full"
                  title={`Print preview page ${index + 1} of ${pageCount}`}
                />
                {outlines && (
                  <svg
                    viewBox={`0 0 ${page.w} ${page.h}`}
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    aria-hidden="true"
                  >
                    {outlines.cells.map((c, i) => (
                      <rect
                        key={i}
                        x={c.x}
                        y={c.y}
                        width={c.w}
                        height={c.h}
                        rx={0.6}
                        fill="none"
                        stroke="#b4b4bb"
                        strokeWidth={0.22}
                        strokeDasharray="0.9 0.7"
                      />
                    ))}
                  </svg>
                )}
              </div>
            </div>
          )}

          {status === "ready" && !page && (
            <p className="py-16 text-center text-[13px] text-zinc-500">Nothing to preview yet — add labels first.</p>
          )}
        </div>

        {/* Footer: page navigation + facts */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-200/80 bg-white px-4 py-3 sm:px-5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => go(-1)}
              disabled={index <= 0 || status !== "ready"}
              aria-label="Previous Page"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition hover:bg-zinc-50 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="min-w-[92px] text-center text-[12.5px] font-medium tabular-nums text-zinc-700" aria-live="polite">
              {pageCount ? `Page ${index + 1} of ${pageCount}` : "No Pages"}
            </span>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={index >= pageCount - 1 || status !== "ready"}
              aria-label="Next Page"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 text-zinc-600 transition hover:bg-zinc-50 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-zinc-500">
            {page && (
              <div className="flex items-center gap-1.5">
                <dt className="text-zinc-400">Page Size</dt>
                <dd className="font-medium tabular-nums text-zinc-700">
                  {mm(page.w)} × {mm(page.h)}
                </dd>
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <dt className="text-zinc-400">Labels on Page</dt>
              <dd className="font-medium tabular-nums text-zinc-700">{onPage}</dd>
            </div>
            <div className="flex items-center gap-1.5">
              <dt className="text-zinc-400">Total</dt>
              <dd className="font-medium tabular-nums text-zinc-700">{placed}</dd>
            </div>
          </dl>

          <button
            type="button"
            onClick={onClose}
            className={cn(
              "ml-auto inline-flex h-9 items-center justify-center rounded-xl bg-primary px-4 text-[13px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2",
            )}
          >
            Done
          </button>
        </div>

        {outlines && (
          <p className="border-t border-zinc-100 bg-zinc-50 px-4 py-2 text-[11px] leading-relaxed text-zinc-500 sm:px-5">
            Dashed outlines show the die-cut label positions on the sheet, including empty cells. They are preview only and
            are not printed.
          </p>
        )}
      </div>
    </div>
  );
}
