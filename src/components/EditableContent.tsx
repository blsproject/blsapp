import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Pencil, RotateCcw, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  loadPageContent,
  resetContent,
  setContentImage,
  setContentText,
  validateContentImage,
} from "@/lib/pageContent";

/**
 * Admin-only inline editing for whitelisted page text and images.
 * Renders identically for everyone; a small pencil appears only for admins
 * (images bottom-right) and opens a shared editor dialog.
 */

interface PageEditing {
  admin: boolean;
  /** Public override values for this page (already loaded). */
  values: Record<string, string>;
  /** Replace one override in-place after a successful save. */
  update: (key: string, value: string | undefined) => void;
}

const EditingContext = createContext<PageEditing | null>(null);

/** Loads overrides (public endpoint) for a page and exposes the editing context. */
export function PageContentProvider({
  page,
  admin,
  children,
}: {
  page: string;
  admin: boolean;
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

  const update = useCallback((key: string, value: string | undefined) => {
    setValues((prev) => {
      const next = { ...prev };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }, []);

  return (
    <EditingContext.Provider value={{ admin, values, update }}>{children}</EditingContext.Provider>
  );
}


function useEditing(): PageEditing {
  const ctx = useContext(EditingContext);
  if (!ctx) throw new Error("Editable components require PageContentProvider");
  return ctx;
}

/** Read-only access to the current inline editor status, when inside a provider. */
export function usePageContentAdmin(): boolean {
  return useContext(EditingContext)?.admin ?? false;
}

/** Small round pencil button shared by text and image editors. */
function PencilButton({ label, onClick, className }: { label: string; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={(e) => {
        // The header-logo pencil sits inside the Home link; a click must open
        // the editor, not follow that link.
        e.preventDefault();
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "inline-flex h-6 w-6 items-center justify-center rounded-full bg-white/95 text-zinc-600 shadow-sm ring-1 ring-zinc-300 transition hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
        className,
      )}
    >
      <Pencil aria-hidden className="h-3.5 w-3.5" />
    </button>
  );
}

/** Plain text with an admin pencil; renders the override or the built-in default. */
export function EditableText({
  page,
  k,
  className,
  fallback,
  boldPrefix,
  children,
}: {
  page: string;
  k: string;
  className?: string;
  /** Original string used to seed the editor; defaults render when no override exists. */
  fallback?: string;
  /** Preserve a bold lead-in even when this text has a plain-text admin override. */
  boldPrefix?: string;
  /** Built-in markup (rich text). Replaced by the plain-text override once one is saved. */
  children?: ReactNode;
}) {
  const { admin, values, update } = useEditing();
  const [open, setOpen] = useState(false);
  const value = values[k];
  return (
    <>
      {value !== undefined && value !== "" ? (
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
      ) : children}
      {admin && (
        <PencilButton label={`Edit ${k} text`} onClick={() => setOpen(true)} className="ml-1.5 inline-flex h-5 w-5 align-middle" />
      )}
      {open && (
        <TextEditor
          page={page}
          k={k}
          initial={value ?? fallback ?? ""}
          onClose={() => setOpen(false)}
          onSaved={(v) => update(k, v)}
        />
      )}
    </>
  );
}

/** Image with the pencil in its bottom-right corner; override URL or built-in src. */
export function EditableImage({
  page,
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
  const { admin, values } = useEditing();
  const [open, setOpen] = useState(false);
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
      {admin && <PencilButton label={`Edit image: ${k}`} onClick={() => setOpen(true)} className="absolute bottom-2 right-2" />}
      {open && <ImageEditor page={page} k={k} url={url ?? ""} src={src} onClose={() => setOpen(false)} />}
    </span>
  );
}

/* -- editors ---------------------------------------------------------------- */

function EditorDialog({
  title,
  onClose,
  children,
  busy,
  error,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  busy: boolean;
  error: string | null;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="absolute inset-0 bg-zinc-950/45 backdrop-blur-sm" onClick={onClose} aria-hidden />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="content-editor-title"
        className="relative w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-6 text-left shadow-2xl ring-1 ring-black/10 sm:rounded-2xl"
      >
        <h2 id="content-editor-title" className="text-[20px] font-bold tracking-tight text-zinc-900">{title}</h2>
        {children}
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-[13px] text-red-700 ring-1 ring-red-200/70">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="mt-5 inline-flex h-10 items-center justify-center rounded-lg bg-zinc-100 px-4 text-[14px] font-semibold text-zinc-700 transition hover:bg-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50"
        >
          Done
        </button>
      </div>
    </div>,
    document.body,
  );
}

function TextEditor({
  page,
  k,
  initial,
  onClose,
  onSaved,
}: {
  page: string;
  k: string;
  initial: string;
  onClose: () => void;
  onSaved: (value: string | undefined) => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const { update } = useEditing();

  const save = async () => {
    setBusy(true);
    setLocal(null);
    try {
      await setContentText(page, k, value);
      onSaved(value);
      onClose();
    } catch (e) {
      setLocal(e instanceof Error ? e.message : "Could not save the text.");
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setLocal(null);
    try {
      await resetContent(page, k);
      update(k, undefined);
      onClose();
    } catch (e) {
      setLocal(e instanceof Error ? e.message : "Could not restore the original text.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <EditorDialog title={`Edit “${k}”`} onClose={onClose} busy={busy} error={local}>
      <label className="mt-4 block text-[13px] font-medium text-zinc-700" htmlFor={`content-text-${k}`}>
        Text — plain text only, rendered exactly as typed.
      </label>
      <textarea
        id={`content-text-${k}`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={5}
        maxLength={2000}
        className="mt-1.5 w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[14px] leading-relaxed outline-none transition focus:border-primary focus:ring-4 focus:ring-primary/15"
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={save}
          disabled={busy || !value.trim()}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-[14px] font-semibold text-primary-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
        >
          Save
        </button>
        {initial && (
          <button
            type="button"
            onClick={restore}
            disabled={busy}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-white px-4 text-[14px] font-semibold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
          >
            <RotateCcw aria-hidden className="h-4 w-4" /> Restore original
          </button>
        )}
      </div>
    </EditorDialog>
  );
}

function ImageEditor({
  page,
  k,
  url,
  src,
  onClose,
}: {
  page: string;
  k: string;
  url: string;
  /** Built-in artwork so the preview shows the original when no override exists. */
  src: string;
  onClose: () => void;
}) {
  const { update } = useEditing();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState<File | null>(null);

  const pick = (file: File | undefined) => {
    if (!file) return;
    const problem = validateContentImage(file);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setPending(file);
    setPreview(URL.createObjectURL(file));
  };

  const save = async () => {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      await setContentImage(page, k, pending);
      update(k, `/api/page-content/${page}/${k}?v=${Date.now()}`);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not upload the image.");
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    setBusy(true);
    setError(null);
    try {
      await resetContent(page, k);
      update(k, undefined);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not restore the original image.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <EditorDialog title={`Replace “${k}” image`} onClose={onClose} busy={busy} error={error}>
      <div className="mt-4 flex items-start gap-4">
        <img
          src={preview ?? (url.startsWith("/") ? url : src)}
          alt=""
          className="h-20 w-20 rounded-lg object-contain ring-1 ring-zinc-200"
        />
        <label className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-lg bg-white px-4 text-[14px] font-semibold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">
          <Upload aria-hidden className="h-4 w-4" /> Choose image
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={(e) => pick(e.target.files?.[0])}
          />
        </label>
      </div>
      <p className="mt-2 text-[12.5px] text-zinc-500">PNG, JPEG or WebP, up to 5 MB.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={save}
          disabled={busy || !pending}
          className="inline-flex h-10 items-center justify-center rounded-lg bg-primary px-4 text-[14px] font-semibold text-primary-foreground transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
        >
          Upload
        </button>
        {url && (
          <button
            type="button"
            onClick={restore}
            disabled={busy}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-white px-4 text-[14px] font-semibold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-40"
          >
            <RotateCcw aria-hidden className="h-4 w-4" /> Restore original
          </button>
        )}
      </div>
    </EditorDialog>
  );
}

export type { ContentItem } from "@/lib/pageContent";