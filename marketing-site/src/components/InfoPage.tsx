import { useEffect, type ReactNode } from "react";
import { ArrowLeft, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { APP_URL, SITE_URL } from "@/lib/siteUrls";
import {
  DONATE_URL,
  HOME_URL,
  SUPPORT_EMAIL,
  applyAccessScale,
  applyUiInk,
  loadAccessScale,
  loadUiInk,
} from "@/lib/support";

/**
 * Shared chrome for the standalone informational pages (About, Privacy).
 * Owns the skip link, header (logo + Back to Label Studio), main article
 * wrapper and footer; re-applies the persisted accessibility preferences on
 * mount, exactly like the main app does.
 */
export function InfoPage({
  title,
  h1,
  children,
  embedded = false,
}: {
  title: string;
  h1: string;
  children: ReactNode;
  embedded?: boolean;
}) {
  useEffect(() => {
    if (embedded) return;
    applyAccessScale(loadAccessScale());
    applyUiInk(loadUiInk());
    document.title = title;
  }, [title, embedded]);

  if (embedded) {
    return (
      <article aria-label={h1} className="mx-auto w-full max-w-3xl pb-28 pt-6 lg:pb-10">
        {children}
      </article>
    );
  }

  return (
    <div className="min-h-screen bg-white text-zinc-900">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-[14px] focus:font-semibold focus:text-primary focus:ring-2 focus:ring-primary/60"
      >
        Skip to content
      </a>

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-200/80 bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-5xl items-center gap-3 px-4 sm:h-20 sm:px-6">
          <a
            href={HOME_URL}
            title="Brick Label Studio Home"
            className="block min-w-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <img
              src="/bls-header-logo-b-transparent.png"
              alt="Brick Label Studio"
              width={600}
              height={150}
              className="h-auto max-h-9 w-auto max-w-[210px] object-contain object-left sm:max-h-11 sm:max-w-[280px]"
            />
          </a>
          <a
            href={APP_URL}
            aria-label="Back to Label Studio"
            title="Back to Label Studio"
            className={cn(HEADER_BTN, "ml-auto shrink-0")}
          >
            <ArrowLeft aria-hidden className="h-4 w-4" />
            <span className="hidden sm:inline">Back to Label Studio</span>
          </a>
        </div>
      </header>

      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-3xl scroll-mt-16 px-5 pb-8 pt-10 focus-visible:outline-none sm:scroll-mt-20 sm:px-8 sm:pt-16"
      >
        <h1 className="sr-only">{h1}</h1>
        {children}
      </main>

      {/* Footer */}
      <footer className="border-t border-zinc-200/80 bg-white">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="text-[13px] text-zinc-500">© 2026 Brick Label Studio</p>
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href={SITE_URL} className={FOOTER_LINK}>
              Brick Label Studio
            </a>
            <a href={HOME_URL} className={FOOTER_LINK}>
              Home
            </a>
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={FOOTER_LINK}
            >
              Donate
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <a href="/privacy" className={FOOTER_LINK}>
              Privacy Policy
            </a>
            <a href={`mailto:${SUPPORT_EMAIL}`} className={FOOTER_LINK}>
              Contact
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}

const HEADER_BTN =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 sm:px-3 sm:text-[14px]";

const FOOTER_LINK =
  "rounded text-[13px] font-medium text-zinc-600 transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2";

/** Inline body link: azure ink, quiet underline that firms up on hover. */
export function A({
  href,
  children,
  external = false,
  className,
}: {
  href: string;
  children: ReactNode;
  external?: boolean;
  className?: string;
}) {
  return (
    <a
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      className={cn(
        "font-medium text-primary underline decoration-primary/30 decoration-1 underline-offset-2 transition hover:decoration-primary focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        className,
      )}
    >
      {children}
      {external && (
        <>
          <ExternalLink aria-hidden className="ml-1 inline-block h-3.5 w-3.5 align-[-2px] opacity-70" />
          <span className="sr-only"> (opens in a new tab)</span>
        </>
      )}
    </a>
  );
}

export function H2({ children }: { children: ReactNode }) {
  return (
    <h2 className="mt-12 text-[20px] font-semibold tracking-tight text-zinc-900 sm:mt-14 sm:text-[23px]">
      {children}
    </h2>
  );
}

export const P = "mt-4 text-[16px] leading-[1.75] text-zinc-700 sm:text-[17px]";

export function Bullets({ items, className }: { items: ReactNode[]; className?: string }) {
  return (
    <ul className={cn("mt-4 space-y-3", className)}>
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-[16px] leading-[1.65] text-zinc-700 sm:text-[17px]">
          <span aria-hidden className="mt-[10px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/60" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** Section heading for text-first informational pages (About/Privacy). */
export function InfoH2({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="mt-10 text-[18px] font-semibold tracking-tight text-zinc-900 sm:mt-12 sm:text-[21px]">
      {children}
    </h2>
  );
}

/** Bold lead-in for a bullet, e.g. "Saved Label Lists: …". */
export function Lead({ children }: { children: ReactNode }) {
  return <strong className="font-semibold text-zinc-900">{children}</strong>;
}
