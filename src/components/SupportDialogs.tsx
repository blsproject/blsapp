import { useEffect, useRef } from "react";
import { Heart, X } from "lucide-react";
import { DONATE_URL } from "@/lib/support";

/** Placeholder donation link styled as a primary call to action. */
export function DonateButton({ label, className = "" }: { label: string; className?: string }) {
  return (
    <a
      href={DONATE_URL}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-[14px] font-semibold text-white shadow-sm transition hover:bg-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 ${className}`}
    >
      <Heart className="h-4 w-4 fill-current" /> {label}
    </a>
  );
}

/** Tip jar card shown in the account dialog. */
export function TipJar() {
  return (
    <section aria-label="Tip Jar" className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5">
      <p className="text-[13px] leading-relaxed text-zinc-700">
        Brick Label Studio is free to use—if it helped organize your collection, consider tossing a stud in the tip jar!
      </p>
      <DonateButton label="Tip Jar" className="mt-3 h-9 w-full text-[13px]" />
    </section>
  );
}

/** Shown after a successful export. */
export function ThanksDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center print:hidden sm:items-center">
      <div className="absolute inset-0 bg-zinc-950/45 backdrop-blur-sm animate-in fade-in duration-150" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="thanks-title"
        aria-describedby="thanks-body"
        className="relative w-full max-w-sm rounded-t-2xl bg-white p-6 text-center shadow-2xl ring-1 ring-black/10 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:rounded-2xl sm:zoom-in-95"
      >
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 transition hover:bg-zinc-200 hover:text-zinc-800"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-50 text-2xl" aria-hidden>
          ☕
        </div>
        <h2 id="thanks-title" className="mt-3 text-[17px] font-semibold tracking-tight text-zinc-900">
          Your labels are ready!
        </h2>
        <p id="thanks-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">
          Brick Label Studio is a free, independent tool. If it saved you time today, consider buying me a cocoa to support hosting and new features.
        </p>
        <div className="mt-5 flex flex-col gap-2">
          <DonateButton label="Buy Me a Cocoa" />
          <button
            type="button"
            onClick={onClose}
            className="h-10 rounded-xl text-[14px] font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800"
          >
            Maybe Later
          </button>
        </div>
      </div>
    </div>
  );
}
