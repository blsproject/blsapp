import { useEffect, useRef, type ReactNode } from "react";
import { Coffee, Info, X } from "lucide-react";
import { ACCESS_SCALE_LABELS, DONATE_URL, SUPPORT_EMAIL, type AccessScale, type UiInk } from "@/lib/support";

/** "Large T, little t" text-size glyph, drawn in lucide style (lucide has none). */
export function TextSizeIcon({ className = "" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <path d="M2.5 5h11" />
      <path d="M8 5v14" />
      <path d="M17.5 9v8a2 2 0 0 0 2 2h1" />
      <path d="M15 12.5h5" />
    </svg>
  );
}

const INK_OPTIONS: { value: UiInk; label: string; swatch: [string, string] }[] = [
  { value: "default", label: "Default", swatch: ["#27272a", "#71717a"] },
  { value: "black", label: "Black", swatch: ["#000", "#000"] },
];

/** Medium azure call to action that opens Buy Me a Coffee in a new tab. */
export function DonateButton({ label, className = "" }: { label: string; className?: string }) {
  return (
    <a
      href={DONATE_URL}
      target="_blank"
      rel="noreferrer"
      className={`inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#1f8fff] px-4 text-[18px] font-semibold text-white shadow-sm transition hover:bg-[#0b7ae6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f8fff] focus-visible:ring-offset-2 ${className}`}
    >
      <Coffee className="h-5 w-5" /> {label}
    </a>
  );
}

/** Tip jar card shown in the account dialog. */
export function TipJar() {
  return (
    <section aria-label="Tip Jar" className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
      <p className="text-[13px] leading-relaxed text-zinc-700">
        Brick Label Studio is free to use—if it helped organize your collection, consider tossing a stud in the tip jar!
      </p>
      <DonateButton label="Tip Jar" className="mt-3 h-10 w-full text-[16px]!" />
    </section>
  );
}

/** Shared centred modal: Escape / backdrop / close button dismiss, focus starts on close. */
function Modal({
  open,
  onClose,
  id,
  icon,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  id: string;
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const restore = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      restore?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center print:hidden sm:items-center">
      <div className="absolute inset-0 bg-zinc-950/45 backdrop-blur-sm animate-in fade-in duration-150" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        className="relative max-h-[100dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-6 text-center shadow-2xl ring-1 ring-black/10 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:rounded-2xl sm:zoom-in-95"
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
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-[#1f8fff]" aria-hidden>
          {icon}
        </div>
        <h2 id={`${id}-title`} className="mt-3 text-[22px] font-bold tracking-tight text-zinc-900">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

const PITCH =
  "Brick Label Studio is a free, independent tool built for builders, collectors, and sorters. If it saved you time organizing your collection today, consider buying me a coffee to help cover hosting costs and fund new features!";

function DonateActions({ onClose }: { onClose: () => void }) {
  return (
    <div className="mt-5 flex flex-col gap-2">
      <DonateButton label="Buy Me a Coffee" />
      <button
        type="button"
        onClick={onClose}
        className="h-10 rounded-xl text-[15px] font-medium text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800"
      >
        Maybe Later
      </button>
    </div>
  );
}

/** Shown after a successful export. */
export function ThanksDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} id="thanks" icon={<Coffee className="h-6 w-6" />} title="Your labels are ready!">
      <p id="thanks-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">{PITCH}</p>
      <DonateActions onClose={onClose} />
    </Modal>
  );
}

/** Opened from the header Donate button. */
export function DonateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} id="donate" icon={<Coffee className="h-6 w-6" />} title="Support Brick Label Studio">
      <p id="donate-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">{PITCH}</p>
      <DonateActions onClose={onClose} />
    </Modal>
  );
}

export function AboutDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} id="about" icon={<Info className="h-6 w-6" />} title="About Brick Label Studio">
      <p id="about-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">
        Brick Label Studio is a free, independent tool built for builders, collectors, and sorters. I'm open to feedback and suggestions which you can send to{" "}
        <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium text-[#0b7ae6] underline-offset-2 hover:underline">
          {SUPPORT_EMAIL}
        </a>
        . If this free tool saved you time organizing your collection today, consider buying me a coffee to help cover hosting costs and fund new features!
      </p>
      <DonateActions onClose={onClose} />
    </Modal>
  );
}

/** Accessibility: scales the app interface only, never label output. */
export function TextSizeDialog({
  open,
  onClose,
  value,
  onChange,
  ink,
  onInkChange,
}: {
  open: boolean;
  onClose: () => void;
  value: AccessScale;
  onChange: (v: AccessScale) => void;
  ink: UiInk;
  onInkChange: (v: UiInk) => void;
}) {
  const option = (checked: boolean) =>
    `flex h-14 flex-col items-center justify-center rounded-xl border font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
      checked ? "border-primary bg-primary text-primary-foreground shadow-sm" : "border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50"
    }`;
  return (
    <Modal open={open} onClose={onClose} id="text-size" icon={<TextSizeIcon className="h-6 w-6" />} title="Interface Text Size">
      <p id="text-size-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">
        Changes the size and color of this app's text. Printed label text is unchanged — set it under Label Elements.
      </p>
      <h3 className="mt-5 text-left text-[13px] font-semibold text-zinc-700">Size</h3>
      <div role="radiogroup" aria-label="Interface Text Size" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {ACCESS_SCALE_LABELS.map((label, i) => {
          const checked = value === i;
          return (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={checked}
              onClick={() => onChange(i as AccessScale)}
              className={option(checked)}
            >
              <span aria-hidden style={{ fontSize: `${13 + i * 2}px` }} className="leading-none">Aa</span>
              <span className="mt-1 text-[11px] font-medium">{label}</span>
            </button>
          );
        })}
      </div>
      <h3 className="mt-5 text-left text-[13px] font-semibold text-zinc-700">Color</h3>
      <div role="radiogroup" aria-label="Interface Text Color" className="mt-2 grid grid-cols-2 gap-2">
        {INK_OPTIONS.map(({ value: v, label, swatch }) => {
          const checked = ink === v;
          return (
            <button key={v} type="button" role="radio" aria-checked={checked} onClick={() => onInkChange(v)} className={option(checked)}>
              <span aria-hidden className="flex items-baseline gap-1 rounded-md bg-white px-2 py-0.5 leading-none">
                <span style={{ color: swatch[0] }} className="text-[15px] font-bold">Aa</span>
                <span style={{ color: swatch[1] }} className="text-[12px] font-medium">Aa</span>
              </span>
              <span className="mt-1 text-[11px] font-medium">{label}</span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        onClick={onClose}
        className="mt-5 h-10 w-full rounded-xl bg-zinc-100 text-[14px] font-semibold text-zinc-700 transition hover:bg-zinc-200"
      >
        Done
      </button>
    </Modal>
  );
}
