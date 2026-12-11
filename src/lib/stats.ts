/**
 * Public export-statistics client: /api/stats/exports aggregates are
 * client-reported by signed-in members and expose no personal data.
 */

export type StatsWindow = "week" | "month" | "year";

export interface PopularPart {
  partId: string;
  name: string;
  cat: string;
  qty: number;
  exports: number;
}

export interface ExportStats {
  window: StatsWindow;
  labelsExported: number;
  exports: number;
  members: number;
  popularParts: PopularPart[];
  /** True when admins have set display-only values for this range. */
  edited?: boolean;
  available?: boolean;
}

const intFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });

/** Compact notation once numbers get wide (100k+), plain grouping below that. */
export function formatStatCount(value: number): string {
  return value >= 100_000 ? compactFormat.format(value) : intFormat.format(value);
}

/** Fetch one window of export stats. Non-2xx becomes an error for the banner's error state. */
export async function fetchExportStats(window: StatsWindow): Promise<ExportStats> {
  const res = await fetch(`/api/stats/exports?window=${encodeURIComponent(window)}`, {
    credentials: "same-origin",
  });
  if (!res.ok) throw new Error(`Stats unavailable (${res.status})`);
  return (await res.json()) as ExportStats;
}
