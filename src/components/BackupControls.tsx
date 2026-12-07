import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { MAX_BACKUP_BYTES, parseBackup, serializeBackup, type LabelBackup } from "@/lib/backup";
import { listCustomArt } from "@/lib/custom-artwork";
import type { QueueItem, Settings } from "@/lib/label";

export function BackupControls({ settings, queue, member, onRestore }: {
  settings: Settings;
  queue: QueueItem[];
  member: boolean;
  onRestore: (backup: LabelBackup) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reading, setReading] = useState(false);
  const buttonClass = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-3 text-[12px] text-zinc-600 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40";
  const download = () => {
    setError("");
    setStatus("");
    try {
      const json = serializeBackup(settings, queue, listCustomArt());
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `brick-label-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus("Backup downloaded.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create backup."); }
  };
  const importFile = async (file: File) => {
    setReading(true);
    setError("");
    setStatus("");
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error("Backup files must be 20 MB or smaller.");
      const backup = parseBackup(await file.text());
      if (backup.artwork.length && !member) throw new Error("Sign in before importing a backup containing your own artwork.");
      const count = backup.queue.reduce((sum, item) => sum + item.qty, 0);
      if (!window.confirm(`Import ${count} labels from ${backup.queue.length} entries and replace your current labels and print settings? Download a backup first if you want to keep the current list. Saved account lists are not changed.`)) return;
      onRestore(backup);
      setStatus(`Imported ${count} labels and print settings.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not import backup."); }
    finally { setReading(false); }
  };
  return (
    <div role="group" aria-label="Label backup" className="mb-3">
      <h2 className="mb-2 text-[12px] font-medium text-zinc-500">Download Backup</h2>
      <div className="flex flex-wrap justify-center gap-2">
        <button type="button" onClick={download} disabled={reading} className={buttonClass}><Download aria-hidden className="h-3.5 w-3.5" />Download Backup</button>
        <button type="button" onClick={() => input.current?.click()} disabled={reading} className={buttonClass}><Upload aria-hidden className="h-3.5 w-3.5" />{reading ? "Reading Backup…" : "Import Backup"}</button>
      </div>
      <input ref={input} type="file" accept=".json,application/json" aria-label="Import JSON backup" className="hidden" onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void importFile(file);
      }} />
      <p className="mt-1.5 text-center text-[11px] leading-relaxed text-zinc-500">JSON backup of these labels, print settings and their custom artwork.</p>
      {error && <p role="alert" className="mt-2 text-center text-[12px] text-red-700">{error}</p>}
      {status && <p role="status" className="mt-2 text-center text-[12px] text-zinc-600">{status}</p>}
    </div>
  );
}
