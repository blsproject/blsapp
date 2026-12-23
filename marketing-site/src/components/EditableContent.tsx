import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { loadPageContent } from "@/lib/pageContent";

/**
 * Read-only page content for the marketing site. Overrides saved in the app
 * are applied on load; there is no editing UI and no admin API access here.
 * The `admin` prop is accepted for call-site compatibility and ignored.
 */

interface PageContentValues {
  /** Public override values for this page (already loaded). */
  values: Record<string, string>;
}

const PageContentContext = createContext<PageContentValues | null>(null);

/** Loads public overrides for a page and exposes them to the editable components. */
export function PageContentProvider({
  page,
  children,
}: {
  page: string;
  /** Ignored on the marketing site: editing is never enabled here. */
  admin?: boolean;
  children: ReactNode;
}) {
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    loadPageContent(page).then(
      (map) => {
        if (active) setValues(map);
      },
      () => {
        /* defaults already render */
      },
    );
    return () => {
      active = false;
    };
  }, [page]);

  return <PageContentContext.Provider value={{ values }}>{children}</PageContentContext.Provider>;
}

function usePageContentValues(): Record<string, string> {
  return useContext(PageContentContext)?.values ?? {};
}

/** Always false on the marketing site. */
export function usePageContentAdmin(): boolean {
  return false;
}

/** Plain text; renders the saved override or the built-in default (children / fallback). */
export function EditableText({
  k,
  className,
  fallback,
  boldPrefix,
  children,
}: {
  page: string;
  k: string;
  className?: string;
  /** Built-in string used when no children are supplied. */
  fallback?: string;
  /** Preserve a bold lead-in even when this text has a plain-text override. */
  boldPrefix?: string;
  /** Built-in markup (rich text). Replaced by the plain-text override once one is saved. */
  children?: ReactNode;
}) {
  const values = usePageContentValues();
  const value = values[k];
  if (value !== undefined && value !== "") {
    return (
      <span className={className}>
        {boldPrefix && value.startsWith(boldPrefix) ? (
          <>
            <strong className="font-semibold text-zinc-900">{boldPrefix}</strong>
            {value.slice(boldPrefix.length)}
          </>
        ) : (
          value
        )}
      </span>
    );
  }
  return <>{children ?? fallback}</>;
}

/** Image; renders the saved override URL or the built-in src. */
export function EditableImage({
  k,
  src,
  alt,
  width,
  height,
  className,
  wrapperClassName,
  onError,
}: {
  page: string;
  k: string;
  src: string;
  alt: string;
  width: number;
  height: number;
  className?: string;
  wrapperClassName?: string;
  onError?: () => void;
}) {
  const values = usePageContentValues();
  const url = values[k];
  return (
    <span className={cn("relative inline-block", wrapperClassName)}>
      <img
        src={url || src}
        alt={alt}
        width={width}
        height={height}
        decoding="async"
        onError={onError}
        className={className}
      />
    </span>
  );
}

export type { ContentItem } from "@/lib/pageContent";
