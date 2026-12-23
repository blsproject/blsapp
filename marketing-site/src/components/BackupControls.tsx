import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import { MAX_BACKUP_BYTES, parseBackup, serializeBackup, type LabelBackup } from "@/lib/backup";
import { listCustomArt } from "@/lib/custom-artwork";
import { getDefault, putDefault } from "@/lib/account";
import { DEFAULT_SETTINGS, type QueueItem, type Settings } from "@/lib/label";

export function BackupControls({ settings, queue, member, onRestore, onApplyDefaults }: {
  settings: Settings;
  queue: QueueItem[];
  member: boolean;
  onRestore: (backup: LabelBackup) => void;
  /** Load the member's saved default (or built-ins) into the current settings. Queue is kept. */
  onApplyDefaults: (settings: Settings) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const buttonClass = "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] text-zinc-600 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40";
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
  const saveDefault = async () => {
    setError("");
    setStatus("");
    setBusy(true);
    try {
      await putDefault(settings);
      setStatus("Saved these print settings as your default.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save default settings."); }
    finally { setBusy(false); }
  };
  const loadDefault = async () => {
    setError("");
    setStatus("");
    setBusy(true);
    try {
      const saved = await getDefault();
      if (!saved.settings) throw new Error("No saved default yet. Use Save as Default first.");
      if (!window.confirm("Replace your current print settings with your saved default? Your labels in the queue are kept.")) return;
      onApplyDefaults({ ...DEFAULT_SETTINGS, ...saved.settings } as Settings);
      setStatus("Loaded your saved default settings.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not load default settings."); }
    finally { setBusy(false); }
  };
  const resetToBuiltIn = () => {
    setError("");
    setStatus("");
    if (!window.confirm("Reset print settings to the built-in defaults? Your labels in the queue are kept. Your saved default is not changed.")) return;
    onApplyDefaults(DEFAULT_SETTINGS);
    setStatus("Print settings reset to the built-in defaults.");
  };
  return (
    <div role="group" aria-label="Label backup" className="mb-3">
      {member && (
        <section role="group" aria-label="Default label settings" className="mb-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3">
          <h2 className="mb-1.5 text-[12px] font-semibold text-zinc-700">Settings</h2>
          <p className="mb-2.5 text-[11px] leading-relaxed text-zinc-500">Save your current print options to your account, load them on this device, or restore the built-in settings. Your label queue is kept.</p>
          <div className="flex flex-wrap justify-center gap-1.5">
            <button type="button" onClick={saveDefault} disabled={busy} className={buttonClass}>Save as Default</button>
            <button type="button" onClick={loadDefault} disabled={busy} className={buttonClass}>Load Default</button>
            <button type="button" onClick={resetToBuiltIn} disabled={busy} className={buttonClass}>Reset to Built-in</button>
          </div>
        </section>
      )}
      <h2 className="mb-1.5 text-[12px] font-semibold text-zinc-700">Tools</h2>
      <div className="flex flex-wrap justify-center gap-1.5">
        <button type="button" onClick={download} disabled={reading} className={buttonClass}><Download aria-hidden className="h-3 w-3" />Download Backup</button>
        <button type="button" onClick={() => input.current?.click()} disabled={reading} className={buttonClass}><Upload aria-hidden className="h-3 w-3" />{reading ? "Reading Backup…" : "Import Backup"}</button>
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
