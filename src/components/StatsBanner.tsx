import { useEffect, useState, type FormEvent } from "react";
import { BarChart3, Loader2, Pencil, RotateCcw, Save, Trash2, X } from "lucide-react";
import { clearStatsOverride, resetExportStats, saveExportStats } from "@/lib/admin";
import { cn } from "@/lib/utils";
import { fetchExportStats, formatStatCount, type ExportStats, type StatsWindow } from "@/lib/stats";

/**
 * Running export tally + popular parts, shown on About and in the Stats dialog.
 * Admin controls are deliberately opt-in: only the dialog passes admin=true.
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

function RangePicker({ window, setWindow }: { window: StatsWindow; setWindow: (w: StatsWindow) => void }) {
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

function CountInput({ id, label, value, onChange, className }: {
  id?: string;
  label: string;
  value: number;
  onChange: (value: number) => void;
  className?: string;
}) {
  return (
    <input
      id={id}
      aria-label={label}
      type="number"
      inputMode="numeric"
      min={0}
      max={2_147_483_647}
      step={1}
      required
      value={value}
      onChange={(event) => onChange(Number(event.target.value || 0))}
      className={cn("h-9 w-full rounded-lg border border-zinc-300 bg-white px-2 text-right text-[14px] tabular-nums outline-none focus:border-primary focus:ring-2 focus:ring-primary/20", className)}
    />
  );
}

export default function StatsBanner({
  className,
  heading = true,
  admin = false,
}: {
  className?: string;
  /** Standalone usage keeps its own "Labels Exported" heading; dialogs supply the title. */
  heading?: boolean;
  /** Admin controls are enabled only in the authenticated Stats dialog. */
  admin?: boolean;
}) {
  const [statsWindow, setWindow] = useState<StatsWindow>("week");
  const [stats, setStats] = useState<ExportStats | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ExportStats | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState("");

  useEffect(() => {
    let active = true;
    fetchExportStats(statsWindow).then(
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
  }, [statsWindow, refreshVersion]);

  const parts = stats && stats.window === statsWindow ? stats.popularParts : null;
  const maxQty = parts?.length ? Math.max(...parts.map((p) => p.qty)) : 0;
  const chooseWindow = (next: StatsWindow) => {
    if (next === statsWindow) return;
    setEditing(false);
    setDraft(null);
    setActionMessage("");
    setState("loading");
    setWindow(next);
  };
  const setCount = (field: "labelsExported" | "exports" | "members", value: number) => {
    setDraft((current) => current ? { ...current, [field]: value } : current);
  };
  const setPartCount = (partId: string, value: number) => {
    setDraft((current) => current ? {
      ...current,
      popularParts: current.popularParts.map((part) => part.partId === partId ? { ...part, qty: value } : part),
    } : current);
  };
  const setPartExports = (partId: string, value: number) => {
    setDraft((current) => current ? {
      ...current,
      popularParts: current.popularParts.map((part) => part.partId === partId ? { ...part, exports: value } : part),
    } : current);
  };
  const startEditing = () => {
    if (!stats) return;
    setDraft({ ...stats, popularParts: stats.popularParts.map((part) => ({ ...part })) });
    setActionMessage("");
    setEditing(true);
  };
  const finishRefresh = () => {
    setState("loading");
    setRefreshVersion((value) => value + 1);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    setActionMessage("");
    try {
      await saveExportStats({
        window: statsWindow,
        labelsExported: draft.labelsExported,
        exports: draft.exports,
        members: draft.members,
        popularParts: draft.popularParts.map(({ partId, qty, exports }) => ({ partId, qty, exports })),
      });
      setEditing(false);
      setDraft(null);
      setActionMessage("Stats updated.");
      finishRefresh();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Could not save stats.");
    } finally {
      setBusy(false);
    }
  };
  const resetAll = async () => {
    if (busy || !globalThis.confirm("This permanently deletes all recorded export and part-usage telemetry and clears manual stats edits for every time range. Continue?")) return;
    setBusy(true);
    setActionMessage("");
    try {
      await resetExportStats();
      setEditing(false);
      setDraft(null);
      setActionMessage("All tracked stats were reset.");
      finishRefresh();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Could not reset stats.");
    } finally {
      setBusy(false);
    }
  };
  const restoreLive = async () => {
    if (busy || !globalThis.confirm(`Discard the manual ${statsWindow} values and show recorded telemetry again?`)) return;
    setBusy(true);
    setActionMessage("");
    try {
      await clearStatsOverride(statsWindow);
      setEditing(false);
      setDraft(null);
      setActionMessage("Live stats restored for this range.");
      finishRefresh();
    } catch (error) {
      setActionMessage(error instanceof Error ? error.message : "Could not restore live stats.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Export statistics"
      className={cn("rounded-2xl bg-gradient-to-br from-sky-50 via-white to-white p-5 ring-1 ring-sky-100 sm:p-6", className)}
    >
      {heading && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-[18px] font-semibold tracking-tight text-zinc-900 sm:text-[20px]">
            <BarChart3 aria-hidden className="h-5 w-5 text-primary" />
            Labels Exported
          </h2>
          <RangePicker window={statsWindow} setWindow={chooseWindow} />
        </div>
      )}
      {!heading && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <RangePicker window={statsWindow} setWindow={chooseWindow} />
          {admin && (
            <div className="flex flex-wrap items-center gap-2">
              {!editing && state === "ready" && stats?.window === statsWindow && (
                <button type="button" onClick={startEditing} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold text-zinc-700 ring-1 ring-zinc-300 transition hover:bg-white">
                  <Pencil aria-hidden className="h-3.5 w-3.5" /> Edit numbers
                </button>
              )}
              <button type="button" disabled={busy} onClick={resetAll} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-50 disabled:opacity-50">
                {busy ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden className="h-3.5 w-3.5" />}
                Reset all stats
              </button>
              {stats?.edited && !editing && (
                <button type="button" disabled={busy} onClick={restoreLive} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-zinc-600 ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-50">
                  <RotateCcw aria-hidden className="h-3.5 w-3.5" /> Use live values
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <p className="mt-1 text-[12.5px] leading-relaxed text-zinc-500">
        Labels downloaded by signed-in members {RANGES[statsWindow]}. Counts start when tracking launched, so totals grow from there.
      </p>
      {actionMessage && <p role="status" className="mt-2 text-[12.5px] text-zinc-600">{actionMessage}</p>}

      {state === "loading" && (
        <p role="status" className="mt-5 flex items-center gap-2 text-[14px] text-zinc-500">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading usage…
        </p>
      )}
      {state === "error" && <p role="status" className="mt-5 text-[14px] text-zinc-500">Usage stats are unavailable right now. They’ll be back shortly.</p>}

      {state === "ready" && stats && (
        <form onSubmit={save} className="mt-4">
          <div className="grid gap-5 sm:grid-cols-[minmax(0,280px)_minmax(0,1fr)] sm:gap-7">
            <div className="flex gap-4 sm:flex-col sm:gap-3">
              {([
                ["labelsExported", "Labels Exported", "text-primary"],
                ["exports", "Export Files", "text-zinc-900"],
                ["members", "Members", "text-zinc-900"],
              ] as const).map(([field, label, color]) => (
                <div key={field} className="min-w-0 flex-1 rounded-xl bg-white p-3.5 ring-1 ring-zinc-200/80 sm:flex-none">
                  <label htmlFor={`stats-${field}`} className="block text-[12px] font-medium uppercase tracking-wide text-zinc-500">{label}</label>
                  {editing && draft ? (
                    <CountInput id={`stats-${field}`} label={`${label} (${statsWindow})`} value={draft[field]} onChange={(value) => setCount(field, value)} className="mt-1" />
                  ) : (
                    <p className={cn("mt-0.5 text-[26px] font-bold leading-tight tracking-tight tabular-nums", color)}>{formatStatCount(stats[field])}</p>
                  )}
                </div>
              ))}
            </div>

            <div className="min-w-0">
              <p className="text-[12px] font-medium uppercase tracking-wide text-zinc-500">Most Popular Parts</p>
              {parts && parts.length > 0 ? (
                <ol className="mt-2 space-y-1.5">
                  {parts.map((part, index) => {
                    const draftPart = draft?.popularParts.find((item) => item.partId === part.partId) ?? part;
                    return (
                      <li key={part.partId} className="flex items-center gap-2.5 text-[13.5px]">
                        <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-zinc-700">
                          <span className="font-medium text-zinc-900">{part.name}</span>{" "}
                          <span className="text-zinc-400">· {part.partId}</span>
                        </span>
                        <span className="relative hidden h-2 w-16 shrink-0 overflow-hidden rounded-full bg-zinc-100 sm:block" aria-hidden>
                          <span className="absolute inset-y-0 left-0 rounded-full bg-primary/50" style={{ width: `${maxQty ? Math.max(6, Math.round((part.qty / maxQty) * 100)) : 0}%` }} />
                        </span>
                        {editing && draft ? (
                          <CountInput label={`${part.name} ${part.partId} labels`} value={draftPart.qty} onChange={(value) => setPartCount(part.partId, value)} className="w-[88px]" />
                        ) : (
                          <span className="shrink-0 text-zinc-600 tabular-nums">{formatStatCount(part.qty)} labels</span>
                        )}
                        <span className="shrink-0 text-[11px] text-zinc-500 tabular-nums">
                          {editing && draft ? (
                            <CountInput label={`${part.name} ${part.partId} exports`} value={draftPart.exports} onChange={(value) => setPartExports(part.partId, value)} className="w-[78px]" />
                          ) : `${formatStatCount(part.exports)} exports`}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="mt-2 text-[13.5px] text-zinc-500">{parts === null ? "Loading popular parts…" : "No part-level numbers for this period yet. They build up as members export labels."}</p>
              )}
            </div>
          </div>
          {editing && draft && (
            <div className="mt-4 flex flex-wrap justify-end gap-2 border-t border-zinc-200/70 pt-3">
              <button type="button" disabled={busy} onClick={() => { setEditing(false); setDraft(null); }} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-zinc-600 ring-1 ring-zinc-200 hover:bg-white disabled:opacity-50">
                <X aria-hidden className="h-3.5 w-3.5" /> Cancel
              </button>
              <button type="submit" disabled={busy} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-[13px] font-semibold text-primary-foreground hover:brightness-110 disabled:opacity-50">
                {busy ? <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" /> : <Save aria-hidden className="h-3.5 w-3.5" />}
                Save numbers
              </button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
