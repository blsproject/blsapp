import { useEffect, useState } from "react";
import { BarChart3, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchExportStats, formatStatCount, type ExportStats, type StatsWindow } from "@/lib/stats";

/**
 * Running export tally + popular parts, shown at the top of the About page.
 * Data is client-reported usage (signed-in members, since tracking began) and
 * the endpoint is public — it exposes only aggregates, never emails or queues.
 */

const WINDOWS: { value: StatsWindow; label: string }[] = [
  { value: "week", label: "This Week" },
  { value: "month", label: "This Month" },
  { value: "year", label: "This Year" },
];

const RANGES: Record<StatsWindow, string> = {
  week: "past 7 days",
  month: "past 30 days",
  year: "past 12 months",
};

/** This Week / This Month / This Year selector shared by the banner and the dialog. */
function RangePicker({
  window,
  setWindow,
}: {
  window: StatsWindow;
  setWindow: (w: StatsWindow) => void;
}) {
  return (
    <div className="flex rounded-[10px] bg-zinc-200/70 p-0.5" role="radiogroup" aria-label="Stats time range">
      {WINDOWS.map((w) => (
        <button
          key={w.value}
          type="button"
          role="radio"
          aria-checked={w.value === window}
          onClick={() => setWindow(w.value)}
          className={cn(
            "rounded-[8px] px-2.5 py-1.5 text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-1",
            w.value === window
              ? "bg-primary text-primary-foreground shadow-sm"
              : "text-zinc-500 hover:bg-white/70 hover:text-zinc-800",
          )}
        >
          {w.label}
        </button>
      ))}
    </div>
  );
}

export default function StatsBanner({
  className,
  heading = true,
}: {
  className?: string;
  /** Standalone usage keeps its own "Labels Exported" heading; dialogs supply the title. */
  heading?: boolean;
}) {
  const [window, setWindow] = useState<StatsWindow>("week");
  const [stats, setStats] = useState<ExportStats | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let active = true;
    fetchExportStats(window).then(
      (data) => {
        if (active) {
          setStats(data);
          setState("ready");
        }
      },
      () => {
        if (active) setState("error");
      },
    );
    return () => {
      active = false;
    };
  }, [window]);

  const parts = stats && stats.window === window ? stats.popularParts : null;
  const maxQty = parts?.length ? Math.max(...parts.map((p) => p.qty)) : 0;

  return (
    <section
      aria-label="Export statistics"
      className={cn(
        "rounded-2xl bg-gradient-to-br from-sky-50 via-white to-white p-5 ring-1 ring-sky-100 sm:p-6",
        className,
      )}
    >
      {heading && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[18px] font-semibold tracking-tight text-zinc-900 sm:text-[20px]">
            <BarChart3 aria-hidden className="h-5 w-5 text-primary" />
            Labels Exported
          </h2>
          <RangePicker window={window} setWindow={setWindow} />
        </div>
      )}
      {!heading && <RangePicker window={window} setWindow={setWindow} />}

      <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-500">
        Labels downloaded by signed-in members {RANGES[window]}. Counts start when tracking launched, so totals grow
        from there.
      </p>

      {state === "loading" && (
        <p role="status" className="mt-5 flex items-center gap-2 text-[14px] text-zinc-500">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading usage…
        </p>
      )}

      {state === "error" && (
        <p role="status" className="mt-5 text-[14px] text-zinc-500">
          Usage stats are unavailable right now. They’ll be back shortly.
        </p>
      )}

      {state === "ready" && stats && (
        <div className="mt-4 grid gap-5 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)] sm:gap-7">
          <div className="flex gap-4 sm:flex-col sm:gap-3">
            <div className="flex-1 rounded-xl bg-white p-3.5 ring-1 ring-zinc-200/80 sm:flex-none">
              <p className="text-[12px] font-medium uppercase tracking-wide text-zinc-500">Labels Exported</p>
              <p className="mt-0.5 text-[26px] font-bold leading-tight tracking-tight text-primary tabular-nums">
                {formatStatCount(stats.labelsExported)}
              </p>
            </div>
            <div className="flex-1 rounded-xl bg-white p-3.5 ring-1 ring-zinc-200/80 sm:flex-none">
              <p className="text-[12px] font-medium uppercase tracking-wide text-zinc-500">Export Files</p>
              <p className="mt-0.5 text-[26px] font-bold leading-tight tracking-tight text-zinc-900 tabular-nums">
                {formatStatCount(stats.exports)}
              </p>
            </div>
            <div className="flex-1 rounded-xl bg-white p-3.5 ring-1 ring-zinc-200/80 sm:flex-none">
              <p className="text-[12px] font-medium uppercase tracking-wide text-zinc-500">Members</p>
              <p className="mt-0.5 text-[26px] font-bold leading-tight tracking-tight text-zinc-900 tabular-nums">
                {formatStatCount(stats.members)}
              </p>
            </div>
          </div>

          <div className="min-w-0">
            <p className="text-[12px] font-medium uppercase tracking-wide text-zinc-500">Most Popular Parts</p>
            {parts && parts.length > 0 ? (
              <ol className="mt-2 space-y-1.5">
                {parts.map((p, i) => (
                  <li key={p.partId} className="flex items-center gap-2.5 text-[13.5px]">
                    <span
                      aria-hidden
                      className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary"
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-zinc-700">
                      <span className="font-medium text-zinc-900">{p.name}</span>{" "}
                      <span className="text-zinc-400">· {p.partId}</span>
                    </span>
                    <span className="relative hidden h-2 w-20 shrink-0 overflow-hidden rounded-full bg-zinc-100 sm:block" aria-hidden>
                      <span
                        className="absolute inset-y-0 left-0 rounded-full bg-primary/50"
                        style={{ width: `${maxQty ? Math.max(6, Math.round((p.qty / maxQty) * 100)) : 0}%` }}
                      />
                    </span>
                    <span className="shrink-0 text-zinc-600 tabular-nums">{formatStatCount(p.qty)}</span>
                    <span className="sr-only">labels</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-2 text-[13.5px] text-zinc-500">
                {parts === null
                  ? "Loading popular parts…"
                  : "No part-level numbers for this period yet. They build up as members export labels."}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}