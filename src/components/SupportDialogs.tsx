import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { BarChart3, HandCoins, Heart, Info, Settings as SettingsIcon, X } from "lucide-react";
import { ACCESS_SCALE_LABELS, DONATE_URL, SUPPORT_EMAIL, type AccessScale, type UiInk } from "@/lib/support";
import StatsBanner from "@/components/StatsBanner";
import { EditableText } from "@/components/EditableContent";

const INK_OPTIONS: { value: UiInk; label: string; swatch: [string, string] }[] = [
  { value: "light", label: "Light", swatch: ["#27272a", "#71717a"] },
  { value: "dark", label: "Dark", swatch: ["#000", "#000"] },
];

/** Tip jar card shown in the account dialog. */
export function TipJar() {
  return (
    <section aria-label="Tip Jar" className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
      <p className="text-[13px] leading-relaxed text-zinc-700">
        Brick Label Studio is free to use for the time being—if it helped organize your collection, please tell a friend, and consider tossing a few bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue improving development!
      </p>
      <TipJarButton className="mt-3 w-full" />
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
  widthClass = "max-w-md",
  iconWrapClass = "mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-[#1f8fff]",
}: {
  open: boolean;
  onClose: () => void;
  id: string;
  icon?: ReactNode;
  title: string;
  children: ReactNode;
  widthClass?: string;
  iconWrapClass?: string;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const restore = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs[dialogs.length - 1] !== closeRef.current?.closest('[role="dialog"]')) return;
      if (e.key === "Tab") {
        const dialog = closeRef.current?.closest('[role="dialog"]');
        const focusable = dialog?.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]');
        const first = focusable?.[0];
        const last = focusable?.[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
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
        className={`relative max-h-[100dvh] w-full ${widthClass} overflow-y-auto rounded-t-2xl bg-white p-6 text-center shadow-2xl ring-1 ring-black/10 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:rounded-2xl sm:zoom-in-95`}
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
        {icon && (
          <div className={iconWrapClass} aria-hidden>
            {icon}
          </div>
        )}
        <h2 id={`${id}-title`} className={`${icon ? "mt-3" : "mx-8"} text-[22px] font-bold tracking-tight text-zinc-900`}>
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}

/** Tip jar call to action shared by the About page and the Donate dialog. */
export function TipJarButton({ className = "" }: { className?: string }) {
  return (
    <a
      href={DONATE_URL}
      target="_blank"
      rel="noopener noreferrer"
      className={`inline-flex h-12 items-center justify-center gap-2.5 rounded-xl bg-primary px-6 text-[16px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2 ${className}`}
    >
      <HandCoins aria-hidden className="h-5 w-5" />
      Studio Tip Jar
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

/** Shared support actions; the wall is a placeholder, not a public donor directory yet. */
export function SupportActions({ className = "" }: { className?: string }) {
  const [wallOpen, setWallOpen] = useState(false);
  return (
    <>
      <div className={`flex flex-wrap items-center gap-3 ${className}`}>
        <TipJarButton />
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setWallOpen(true)}
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-primary/25 bg-white px-5 text-primary transition hover:bg-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2"
        >
          <Heart aria-hidden className="h-5 w-5" />
          Supporter Wall
        </button>
      </div>
      {wallOpen && createPortal(
        <Modal open={wallOpen} onClose={() => setWallOpen(false)} id="supporter-wall" title="Supporter Wall" widthClass="max-w-2xl">
          <div id="supporter-wall-body" className="mt-6 flow-root text-left">
            <img
              src="/bls-thank-you-supporters.png"
              alt="Thank you to Brick Label Studio supporters"
              width={372}
              height={413}
              className="float-right mb-4 ml-4 h-auto w-28 object-contain sm:ml-7 sm:w-[210px]"
            />
            <p className="text-[18px] font-semibold text-zinc-900">Coming soon</p>
            <p className="mt-3 text-[16px] leading-relaxed text-zinc-700">
              A place to celebrate the generous people helping keep Brick Label Studio running. Our first supporters will be featured here soon!
            </p>
            <p className="mt-5 text-[16px] leading-relaxed text-zinc-700">
              Make a contribution to see your name and city here.
            </p>
            <TipJarButton className="mt-5" />
          </div>
        </Modal>,
        document.body,
      )}
    </>
  );
}

/** The two "Help Support Brick Label Studio" paragraphs, shared so they never drift apart. */
const SUPPORT_P1 =
  "I’d love to keep Brick Label Studio completely free—and for now, it is. That said, web hosting and database servers cost money, and as the site grows, I can see those costs adding up very quickly.";
const SUPPORT_P2 =
  "If this tool saves you time organizing your collection, please tell a friend, and consider tossing a few bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue improving development!";

/** `editable` is opt-in: only the About page sits inside a PageContentProvider. */
export function SupportCopy({ paragraphClassName, editable = false }: { paragraphClassName: string; editable?: boolean }) {
  return (
    <>
      <p className={paragraphClassName}>
        {editable ? (
          <EditableText page="about" k="supportP1" fallback={SUPPORT_P1}>
            I’d love to keep Brick Label Studio completely free—and for now, it is. That said, web hosting and database
            servers cost money, and as the site grows, I can see those costs adding up{" "}
            <em className="font-semibold italic text-zinc-900">very quickly</em>.
          </EditableText>
        ) : (
          <>
            I’d love to keep Brick Label Studio completely free—and for now, it is. That said, web hosting and database
            servers cost money, and as the site grows, I can see those costs adding up{" "}
            <em className="font-semibold italic text-zinc-900">very quickly</em>.
          </>
        )}
      </p>
      <p className={paragraphClassName}>
        {editable ? (
          <EditableText page="about" k="supportP2" fallback={SUPPORT_P2}>
            If this tool saves you time organizing your collection, please tell a friend, and consider tossing a few
            bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue
            improving development!
          </EditableText>
        ) : (
          <>
            If this tool saves you time organizing your collection, please tell a friend, and consider tossing a few
            bucks in the tip jar to help keep the servers running, cover hosting costs, fund new features, and continue
            improving development!
          </>
        )}
      </p>
    </>
  );
}

/**
 * Donation illustration shared by the About page and the Donate dialog. Place it first inside a `flow-root`
 * container: on phones it floats right (text wraps around it); on sm+ it takes the right grid column.
 */
export function SupportArt({ desktopMax = "sm:max-w-[180px]" }: { desktopMax?: string }) {
  return (
    <img
      src="/bls-donate-joe-transparent.png"
      alt="Illustration supporting the Studio Tip Jar"
      width={448}
      height={600}
      loading="lazy"
      className={`float-right mb-2 ml-4 mt-1 h-auto w-24 object-contain sm:col-start-2 sm:row-start-1 sm:float-none sm:m-0 sm:w-full sm:justify-self-center ${desktopMax}`}
    />
  );
}

const PITCH =
  "Brick Label Studio is a free, independent tool built for builders, collectors, and sorters. If it saved you time organizing your collection today, consider buying me a coffee to help cover hosting costs, fund new features, and continue improving development!";

function DonateActions() {
  return (
    <div className="mt-5 flex flex-col">
      <TipJarButton />
    </div>
  );
}

/** Shown after a successful export. */
export function ThanksDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      id="thanks"
      icon={<img src="/bls-animated-logo.gif" alt="" width={422} height={355} decoding="async" className="h-auto w-full object-contain" />}
      iconWrapClass="mx-auto w-56"
      title="Your labels are ready!"
    >
      <p id="thanks-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">{PITCH}</p>
      <DonateActions />
    </Modal>
  );
}

/** Opened from the header Donate button. Mirrors the "Help Support Brick Label Studio" section of the About page. */
export function DonateDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      id="donate"
      title="Help Support Brick Label Studio"
      widthClass="max-w-xl"
    >
      <div id="donate-body" className="mt-4 flow-root text-left sm:grid sm:grid-cols-[1fr_150px] sm:items-center sm:gap-6">
        <SupportArt desktopMax="sm:max-w-[150px]" />
        <div className="sm:col-start-1 sm:row-start-1">
          <SupportCopy paragraphClassName="mt-3 text-[15px] leading-[1.65] text-zinc-700 first:mt-0" />
          <SupportActions className="mt-5" />
        </div>
      </div>
    </Modal>
  );
}

/** Usage stats popup — the export tally + popular parts, window-switchable. */
export function StatsDialog({ open, onClose, admin = false }: { open: boolean; onClose: () => void; admin?: boolean }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      id="stats"
      widthClass="max-w-2xl"
      icon={<BarChart3 className="h-6 w-6" />}
      title="Labels Exported"
    >
      <p id="stats-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">
        How much the community has printed, updated as members export label sheets.
      </p>
      <div className="mt-4 text-left">
        <StatsBanner heading={false} admin={admin} />
      </div>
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
        . If this free tool saved you time organizing your collection today, consider buying me a coffee to help cover hosting costs, fund new features, and continue improving development!
      </p>
      <DonateActions />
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
    <Modal open={open} onClose={onClose} id="text-size" icon={<SettingsIcon className="h-6 w-6" />} title="Interface & Accessibility Settings">
      <p id="text-size-body" className="mt-2 text-[14px] leading-relaxed text-zinc-600">
        Changes the size and color of this app's text. Printed label text is unchanged — set it under Label Elements.
      </p>
      <h3 className="mt-5 text-left text-[13px] font-semibold text-zinc-700">Text Size</h3>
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
      <h3 className="mt-5 text-left text-[13px] font-semibold text-zinc-700">Text Color</h3>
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
