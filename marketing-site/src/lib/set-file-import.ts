/**
 * Uploads a BrickLink XML, BrickStore BSX, or LEGO Pick-a-Brick CSV file to the
 * server, which resolves IDs to Rebrickable parts. The file is parsed in memory
 * and never stored. Rebrickable inventory CSVs are handled in the browser.
 */
import { SetInventoryError, type SetPartsResponse } from "@/lib/set-inventory";

export interface SetFileImportReport {
  format: string;
  rowCount: number;
  spareRowsSkipped: number;
  nonPartRowsSkipped: number;
  invalidRows: number;
  unmatchedCount: number;
  unmatchedIds: string[];
}

export interface SetFileImportResponse extends SetPartsResponse {
  report: SetFileImportReport;
}

export const SET_FILE_ACCEPT = ".csv,.xml,.bsx,text/csv,text/xml,application/xml";

export async function importSetFile(file: File, signal?: AbortSignal): Promise<SetFileImportResponse> {
  const body = new FormData();
  body.append("file", file, file.name);

  let res: Response;
  try {
    res = await fetch("/api/sets/import", {
      method: "POST",
      body,
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new SetInventoryError("Can’t reach the server. Check your connection and try again.", 0);
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : res.status === 413
          ? "That file is larger than 2 MB."
          : `Couldn’t import ${file.name} (${res.status}).`;
    throw new SetInventoryError(message, res.status);
  }

  const payload = data as Partial<SetFileImportResponse> | null;
  if (!payload || !payload.set || !Array.isArray(payload.parts) || !payload.report) {
    throw new SetInventoryError("The import response was not recognized.", res.status);
  }
  return payload as SetFileImportResponse;
}
