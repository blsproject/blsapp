import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, lazy, Suspense, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import {
  BarChart3,
  Check,
  ChevronDown,
  Download,
  FileSearch,
  CircleUserRound,
  HandCoins,
  Shield,
  ShieldUser,
  House,
  Menu,
  Info,
  Settings as SettingsIcon,
  ShoppingBag,
  Layers,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PartCard } from "@/components/PartCard";
import { BUILT_IN_PART_IDS, STARTER_CATEGORY, resolveStarterIds } from "@/lib/starter";
import { expandSearchToken } from "@/lib/search-synonyms";
import type { Part } from "@/lib/artwork-catalog";
import { PARTS, PART_MAP, loadFullCatalog, loadStarterCatalog, catalogCategories, ensureDrawing, hasDrawing, drawingAvailable, type Category } from "@/lib/artwork-catalog";
import {
  DEFAULT_SETTINGS,
  TAPES,
  STOCKS,
  settingsForOutput,
  effectiveLabelSize,
  labelLength,
  isThermalOutput,
  type Output,
  buildPages,
  drawingPrims,
  labelPrims,
  labelBarcode,
  resolve,
  type QueueItem,
  type Resolved,
  type Settings,
  type PartColorSpec,
  type TapeWidth,
  type ElementSize,
  type ElementSizes,
  elementSizesOf,
  barcodeTextScale,
} from "@/lib/label";
import { pagesToPdf } from "@/lib/pdf";
import { pagesToLbx } from "@/lib/lbx";
import { PrimsSvg } from "@/components/PrimsSvg";
import { PRINT_PROFILES, OTHER_PROFILE_GROUPS, PrintProfileThumb, isTileProfile } from "@/components/PrintProfileThumb";
import { ColorField } from "@/components/ColorField";
import { PrintPreviewModal } from "@/components/PrintPreviewModal";
import { AccountAvatar } from "@/components/AccountAvatar";
const AccountPage = lazy(() => import("@/components/AccountDialog").then((m) => ({ default: m.AccountPage })));
const AdminPanel = lazy(() => import("@/components/AdminPanel").then((m) => ({ default: m.AdminPanel })));
import { useAccountSync } from "@/lib/useAccountSync";
import { useParts } from "@/lib/useParts";
import { HOME_URL, applyAccessScale, applyUiInk, clearLocalData, loadAccessScale, loadUiInk, pageReload, type AccessScale, type UiInk } from "@/lib/support";
import {
  ARTWORK_ACCEPT,
  addCustomArt,
  getCustomArt,
  isCustomId,
  listCustomArt,
  processArtworkFile,
  removeCustomArt,
  restoreCustomArtwork,
} from "@/lib/custom-artwork";
import { artworkSyncText, haltArtworkSync, queueArtworkSync, SyncHalted, type SyncResult } from "@/lib/artwork-sync";
import { BackupControls } from "@/components/BackupControls";
const AboutPage = lazy(() => import("@/components/AboutPage"));
const ShopPage = lazy(() => import("@/components/ShopPage"));
import { EditableImage, PageContentProvider } from "@/components/EditableContent";
import { DonateDialog, StatsDialog, TextSizeDialog, ThanksDialog } from "@/components/SupportDialogs";
import { SUBMISSION_IMAGE_MAX_BYTES, SUBMISSION_IMAGE_TYPES, createSubmission, initials, signOut as endSession, recordLabelExport, putSupporterPreferences } from "@/lib/account";
import { loadQueue, loadSettings, QUEUE_KEY, SETTINGS_KEY } from "@/lib/workspace-storage";
import { matchSetItem, mergeSetItems, toPartColorSpec, type SetPartsSelection } from "@/lib/set-part-colors";
const SetPartsReview = lazy(() => import("@/components/SetPartsReview"));

/** Shared look for the secondary header buttons (same size and type as Sign In). */
const HEADER_BTN =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5 text-base font-normal text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 sm:px-3";
const MENU_ITEM =
  "flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-base font-normal text-zinc-700 hover:bg-zinc-50";

// Dev server only: browser tests that count exact labels set this key so a guest's
// brandLabel:false is honoured. `import.meta.env.DEV` is false in production builds,
// so the whole expression (and the key) is compiled out of the published app.
const DEV_NO_BRAND = import.meta.env.DEV && (() => {
  try {
    return localStorage.getItem("brick-label-studio.test.no-brand") === "1";
  } catch {
    return false;
  }
})();

let uidCounter = 0;
const newUid = () => `${Date.now().toString(36)}-${(uidCounter++).toString(36)}`;

const norm = (s: string) => s.toLowerCase().replace(/×/g, "x").replace(/°/g, "");

type BorderStyle = Settings["borderStyle"];
type BorderCorners = Settings["borderCorners"];
type BorderWidth = Settings["borderWidth"];
type BorderPadding = Settings["borderPadding"];
type QrPlacement = "left" | "center" | "right";
type Emphasis = Settings["emphasis"];
type TypePlacement = Settings["typePlacement"];
type InkSettings = Settings;
type LabelExtras = {
  borderStyle: BorderStyle;
  borderCorners: BorderCorners;
  borderWidth: BorderWidth;
  borderPadding: BorderPadding;
  pluralType: boolean;
  showQr: boolean;
  qrPlacement: QrPlacement;
  customTextColor: boolean;
};

const SHADE_DEFAULT = DEFAULT_SETTINGS.shadeColor ?? "#ffffff";
const LINE_DEFAULT = "#000000";
const BORDER_DEFAULT = "#000000";

// ---------------- small UI primitives ----------------

function Seg<T extends string | number>({
  value,
  options,
  onChange,
  className,
  ariaLabel,
  disabled,
}: {
  value: T;
  options: { value: T; label: ReactNode; ariaLabel?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <div
      className={cn("flex rounded-[10px] bg-zinc-200/70 p-0.5", disabled && "opacity-40", className)}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
    >
      {options.map((o) => {
        const isDisabled = disabled || o.disabled;
        return (
          <button
            key={String(o.value)}
            type="button"
            role="radio"
            aria-checked={o.value === value}
            aria-label={o.ariaLabel}
            aria-disabled={isDisabled || undefined}
            title={o.ariaLabel}
            disabled={isDisabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "flex-1 rounded-[8px] px-2 py-1.5 text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-1",
              o.value === value && !isDisabled
                ? "bg-primary text-primary-foreground shadow-sm"
                : "text-zinc-500 hover:bg-white/70 hover:text-zinc-800",
              isDisabled && "cursor-not-allowed bg-transparent text-zinc-400 shadow-none hover:bg-transparent hover:text-zinc-400",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Toggle({ checked, onChange, label, disabled = false, compact = false }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      onClick={() => onChange(!checked)}
      className={cn("group flex w-full items-center gap-3 rounded-lg py-1.5 text-left text-[13px] text-zinc-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:cursor-not-allowed disabled:opacity-40", compact ? "justify-start" : "justify-between")}
    >
      <span className={compact ? "text-[12px]" : undefined}>{label}</span>
      <span
        className={cn(
          "relative h-[22px] w-[38px] shrink-0 rounded-full transition-colors",
          compact && "-order-1",
          checked ? "bg-primary" : "bg-zinc-300 group-hover:bg-zinc-400/80",
        )}
      >
        <span
          className={cn(
            "absolute top-[2px] h-[18px] w-[18px] rounded-full bg-white shadow transition-all",
            checked ? "left-[18px]" : "left-[2px]",
          )}
        />
      </span>
    </button>
  );
}

const SIZE_OPTIONS: { value: ElementSize; label: string; ariaLabel: string }[] = [
  { value: "small", label: "S", ariaLabel: "Small" },
  { value: "medium", label: "M", ariaLabel: "Medium" },
  { value: "large", label: "L", ariaLabel: "Large" },
];

function ElementRow({
  label,
  checked,
  onToggle,
  size,
  onSize,
}: {
  label: string;
  checked: boolean;
  onToggle: (v: boolean) => void;
  size: ElementSize;
  onSize: (v: ElementSize) => void;
}) {
  return (
    <div className="flex items-center gap-3 border-b border-zinc-200/70 last:border-b-0">
      <div className="min-w-0 flex-1">
        <Toggle label={label} checked={checked} onChange={onToggle} />
      </div>
      <Seg<ElementSize>
        ariaLabel={`${label} Size`}
        className="w-[104px] shrink-0"
        value={size}
        onChange={onSize}
        options={SIZE_OPTIONS}
        disabled={!checked}
      />
    </div>
  );
}

function Field({ label, children, aside }: { label: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[14px] font-medium text-zinc-500">
        <span>{label}</span>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** Secondary action that always sits immediately before an Export button. */
function PreviewButton({
  onClick,
  disabled,
  className,
  compact,
  hideLabel,
}: {
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
  hideLabel?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-haspopup="dialog"
      aria-label="Print Preview"
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-white font-semibold text-zinc-700 shadow-sm transition hover:border-zinc-300 hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 disabled:opacity-40",
        compact ? "h-9 px-3 text-[13px]" : "h-10 px-4 text-[14px]",
        className,
      )}
    >
      <FileSearch className="h-4 w-4 shrink-0" />
      <span className={hideLabel ? "hidden sm:inline" : undefined}>Print Preview</span>
    </button>
  );
}

// ---------------- drawings & labels ----------------

function useDrawing(id: string) {
  const [status, setStatus] = useState(() => hasDrawing(id) ? 'ready' : 'loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    ensureDrawing(id).then(() => { if (live) setStatus('ready'); }).catch(() => { if (live) setStatus('error'); });
    return () => { live = false; };
  }, [id, attempt]);
  return { status, retry: () => { setStatus('loading'); setAttempt((n) => n + 1); } };
}

function PartThumb({ id, style, color = DEFAULT_SETTINGS.drawingColor }: { id: string; style: Settings["style"]; color?: string }) {
  const { status, retry } = useDrawing(id);
  const prims = useMemo(() => status === 'ready' ? drawingPrims(id, { x: 6, y: 6, w: 88, h: 62 }, 1.15, style, color, true) : [], [id, style, color, status]);
  if (!drawingAvailable(id)) return <span className="flex h-full flex-col items-center justify-center gap-1 text-center text-xs text-zinc-400"><span>No Artwork</span><span className="text-[10px]">Text-Only Label Available</span></span>;
  if (status !== 'ready') return <span className="flex h-full items-center justify-center text-xs text-zinc-400" onClick={status === 'error' ? (event) => { event.stopPropagation(); retry(); } : undefined}>{status === 'error' ? 'Artwork Unavailable · Tap to Retry' : 'Loading Artwork…'}</span>;
  return <PrimsSvg prims={prims} w={100} h={74} className="h-full w-full" title={PART_MAP.get(id)?.name} />;
}

/** Items per "Add First N" click; the catalog itself is unbounded (windowed). */
const ADD_BATCH = 20;

/** Column count per Tailwind breakpoints: 2 / sm:3 / xl:4 / 2xl:5 (lg matches sm). */
function catalogColumns(width: number): number {
  if (width >= 1536) return 5;
  if (width >= 1280) return 4;
  if (width >= 640) return 3;
  return 2;
}

function useCatalogColumns(): number {
  const [cols, setCols] = useState(() => (typeof window === "undefined" ? 3 : catalogColumns(window.innerWidth)));
  useEffect(() => {
    const onResize = () => setCols(catalogColumns(window.innerWidth));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return cols;
}

/**
 * Continuous, row-windowed grid for the catalog. Only rows near the viewport are
 * mounted; each row is measured so variable card heights stay correct.
 */
function CatalogVirtualGrid({ items, renderItem }: { items: Part[]; renderItem: (p: Part) => ReactNode }) {
  const cols = useCatalogColumns();
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const rowCount = Math.ceil(items.length / cols);

  // The grid sits below the sticky search area and any sections above it, so its document
  // offset is the scroll margin. Re-measure whenever the page's height changes above it.
  useLayoutEffect(() => {
    const measure = () => {
      if (!listRef.current) return;
      // Scroll margins are pixel offsets. Rounding prevents sub-pixel ResizeObserver
      // jitter (including body-height changes caused by row measurement) from
      // repeatedly changing the virtual range and remounting measured rows.
      const next = Math.round(listRef.current.getBoundingClientRect().top + window.scrollY);
      setScrollMargin((current) => current === next ? current : next);
    };
    let frame = 0;
    const scheduleMeasure = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    const observer = new ResizeObserver(scheduleMeasure);
    // Watch only content before this grid in the layout tree. Observing body also
    // observes the virtualized grid itself; row measurements then feed back into
    // scrollMargin and can trigger repeated row remounts.
    let node: HTMLElement | null = listRef.current;
    while (node?.parentElement) {
      for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        observer.observe(sibling);
      }
      node = node.parentElement;
    }
    window.addEventListener("resize", scheduleMeasure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [items.length, cols]);

  const virtualizer = useWindowVirtualizer({
    count: rowCount,
    estimateSize: () => 280,
    overscan: 4,
    scrollMargin,
    // Defer row ResizeObserver measurements outside the observer delivery phase.
    // This virtualized grid changes row geometry as items mount/unmount; synchronous
    // measurements can otherwise produce undelivered-notification loop warnings.
    useAnimationFrameWithResizeObserver: true,
  });

  return (
    <div ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() + 112 }} data-testid="catalog-grid" data-cols={cols}>
      {virtualizer.getVirtualItems().map((row) => {
        const slice = items.slice(row.index * cols, row.index * cols + cols);
        return (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute left-0 top-0 w-full pb-3"
            style={{ transform: `translateY(${row.start - scrollMargin}px)` }}
          >
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
              {slice.map((p) => renderItem(p))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * `nested` marks a LabelSvg rendered inside another interactive element (the queue
 * row's preview button). Status messages then use phrasing-only, non-interactive
 * markup, since <button>/<p> may not appear inside a <button>.
 */
function LabelSvg({ r, settings: savedSettings, className, nested = false }: { r: Resolved; settings: Settings; className?: string; nested?: boolean }) {
  const { partId, name, number, partColor } = r;
  const partColorKey = partColor ? JSON.stringify(partColor) : "";
  const settings = useMemo(() => savedSettings.barcodeOnly && labelBarcode({ partId, name, number }, savedSettings) ? { ...savedSettings, showDrawing: false } : savedSettings, [savedSettings, partId, name, number]);

  const { status, retry } = useDrawing(partId);
  const { len, height, prims } = useMemo(() => {
    const res: Resolved = { partId, name, number, partColor: partColorKey ? JSON.parse(partColorKey) as PartColorSpec : undefined };
    const localSettings = settingsForOutput(settings);
    const size = settings.output === 'a4' || settings.output === 'letter'
      ? { w: labelLength(res, settings), h: settings.tape }
      : effectiveLabelSize(settings, res);
    const useArtworkPlaceholder = settings.showDrawing && !drawingAvailable(partId);
    return { len: size.w, height: size.h, prims: status === 'ready' || !settings.showDrawing || useArtworkPlaceholder ? labelPrims(res, localSettings, size.w, 0, 0, useArtworkPlaceholder) : [] };
  }, [partId, name, number, partColorKey, settings, status]);
  if (settings.showDrawing && !drawingAvailable(partId)) return (
    <PrimsSvg prims={prims} w={len} h={height} className={cn("block", className)} title={`${r.name} ${r.number}`} />
  );
  if (nested && settings.showDrawing && status !== 'ready') return <span className="flex h-11 items-center justify-center px-2 text-[11px] text-zinc-500">{status === 'error' ? 'Drawing Unavailable · Open to Retry' : 'Loading Artwork…'}</span>;

  if (settings.showDrawing && status !== 'ready') return <button type="button" onClick={retry} className="p-4 text-xs text-zinc-500">{status === 'error' ? 'Drawing Unavailable — Retry' : 'Loading Artwork…'}</button>;
  // Simulate the chosen background in preview, while leaving transparent stock unfilled.
  const labelSurfaceClass = settings.labelColor === "transparent" ? "bg-transparent" : "bg-white";
  return (
    <PrimsSvg
      prims={prims}
      w={len}
      h={height}
      className={cn("block", !settings.showDrawing && labelSurfaceClass, className)}
      title={`${r.name} ${r.number}`}
    />
  );
}

// ---------------- App ----------------

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [queue, setQueue] = useState<QueueItem[]>(loadQueue);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<Category | "All">("All");
  const [catalogVersion, setCatalogVersion] = useState(0);
  const [catalogStatus, setCatalogStatus] = useState('loading');
  const [catalogSource, setCatalogSource] = useState('');
  const [drawingCount, setDrawingCount] = useState(0);
  const [vectorOnly, setVectorOnly] = useState(true);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const notify = (msg: string) => {
    setFlash(msg);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 1800);
  };
  const [showAccount, setShowAccount] = useState(false);
  const accountHeadingRef = useRef<HTMLHeadingElement>(null);
  /** Swap in labels and preferences from the member's account or a saved set. */
  const applySaved = (s: Settings, q: QueueItem[]) => {
    setSettings(s);
    setQueue(q);
    setEditing(null);
    setPreviewUid(null);
  };
  const account = useAccountSync({ settings, queue, apply: applySaved, notify });
  const parts = useParts(account.member);
  // Both tiers load the authoritative catalog so admin takedowns apply to guests.
  // The server sends only starter parts to guests and the full catalog to members.
  const memberCatalogQuery = account.probed && account.member ? 1 : 0;
  const [fullCatalogReady, setFullCatalogReady] = useState(false);
  // Which membership mode the current catalog status was loaded for; a stale guest 'ready' must not trigger a member full load.
  const [catalogLoadedFor, setCatalogLoadedFor] = useState<number | null>(null);
  const hadMemberCatalog = useRef(false);
  useEffect(() => {
    if (memberCatalogQuery) hadMemberCatalog.current = true;
    else if (hadMemberCatalog.current) {
      // Drop the mutable catalog and downloaded member artwork on sign-out.
      // Labels/preferences are already persisted locally and are not removed.
      window.location.reload();
    }
  }, [memberCatalogQuery]);
  useEffect(() => {
    if (!account.probed) return;
    let live = true;
    // Members start on the free-tier parts; the full catalog loads when a search, a category or a set needs it.
    const load = memberCatalogQuery ? loadStarterCatalog() : loadFullCatalog();
    load.then((data) => {
      if (!live) return;
      setCatalogSource(data.source);
      setDrawingCount(data.drawingCount ?? 0);
      setCatalogStatus('ready');
      setCatalogLoadedFor(memberCatalogQuery);
      setCatalogVersion((v) => v + 1);
      setCat(memberCatalogQuery ? STARTER_CATEGORY : 'All');
    }).catch(() => { if (live) setCatalogStatus('error'); });
    return () => { live = false; };
  }, [catalogAttempt, memberCatalogQuery, account.probed]);
  const [previewUid, setPreviewUid] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [mobileTab, setMobileTab] = useState<"catalog" | "labels">("catalog");
  const [showHelp, setShowHelp] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [showOtherProfiles, setShowOtherProfiles] = useState(false);
  const [showThanks, setShowThanks] = useState(false);
  const closeThanks = useCallback(() => setShowThanks(false), []);
  const [accessScale, setAccessScale] = useState<AccessScale>(loadAccessScale);
  useEffect(() => applyAccessScale(accessScale), [accessScale]);
  const [uiInk, setUiInk] = useState<UiInk>(loadUiInk);
  useEffect(() => applyUiInk(uiInk), [uiInk]);
  const [showDonate, setShowDonate] = useState(false);
  const [showTextSize, setShowTextSize] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showShop, setShowShop] = useState(false);
  const [showSets, setShowSets] = useState(false);
  const setsHeadingRef = useRef<HTMLHeadingElement>(null);
  const openSets = () => {
    setShowMenu(false);
    setShowAbout(false);
    setShowShop(false);
    setShowFavorites(false);
    setShowAccount(false);
    setAdminPart(null);
    setMobileTab("catalog");
    setShowSets(true);
    requestAnimationFrame(() => setsHeadingRef.current?.focus());
  };
  const closeSets = () => {
    setShowSets(false);
    requestAnimationFrame(() => catalogAreaRef.current?.focus());
  };
  const [showFavorites, setShowFavorites] = useState(false);
  const [favQuery, setFavQuery] = useState("");
  const [adminPart, setAdminPart] = useState<string | null>(null);
  const openAdmin = (partId = "") => { setShowAbout(false); setShowShop(false); setShowSets(false); setShowFavorites(false); setShowAccount(false); setShowMenu(false); setMobileTab("catalog"); setAdminPart(partId); };
  const catalogAreaRef = useRef<HTMLDivElement>(null);
  const aboutHeadingRef = useRef<HTMLHeadingElement>(null);
  const shopHeadingRef = useRef<HTMLHeadingElement>(null);
  const favoritesHeadingRef = useRef<HTMLHeadingElement>(null);
  const openAbout = () => {
    setShowMenu(false);
    setShowFavorites(false);
    setShowSets(false);
    setShowShop(false);
    setShowAccount(false);
    setMobileTab("catalog");
    setShowAbout(true);
    requestAnimationFrame(() => aboutHeadingRef.current?.focus());
  };
  const closeAbout = () => {
    setShowAbout(false);
    requestAnimationFrame(() => catalogAreaRef.current?.focus());
  };
  const openShop = () => {
    setShowMenu(false);
    setShowAbout(false);
    setShowFavorites(false);
    setShowSets(false);
    setShowAccount(false);
    setAdminPart(null);
    setMobileTab("catalog");
    setShowShop(true);
    requestAnimationFrame(() => shopHeadingRef.current?.focus());
  };
  const closeShop = () => {
    setShowShop(false);
    requestAnimationFrame(() => catalogAreaRef.current?.focus());
  };
  const openFavorites = () => {
    setFavQuery("");
    setShowMenu(false);
    setShowAbout(false);
    setShowShop(false);
    setShowSets(false);
    setShowAccount(false);
    setAdminPart(null);
    setMobileTab("catalog");
    setShowFavorites(true);
    requestAnimationFrame(() => favoritesHeadingRef.current?.focus());
  };
  const closeFavorites = () => {
    setShowFavorites(false);
    requestAnimationFrame(() => catalogAreaRef.current?.focus());
  };
  const openAccount = () => {
    setShowMenu(false);
    setShowAbout(false);
    setShowShop(false);
    setShowSets(false);
    setShowFavorites(false);
    setAdminPart(null);
    setMobileTab("catalog");
    setShowAccount(true);
    requestAnimationFrame(() => accountHeadingRef.current?.focus());
  };
  const closeAccount = () => {
    setShowAccount(false);
    requestAnimationFrame(() => catalogAreaRef.current?.focus());
  };
  const closeDonate = useCallback(() => setShowDonate(false), []);
  const closeTextSize = useCallback(() => setShowTextSize(false), []);
  const closeStats = useCallback(() => setShowStats(false), []);
  // Uploaded artwork lives in a module-level library; bump to re-read it.
  const [artVersion, setArtVersion] = useState(0);
  const customArt = listCustomArt();
  // Account copy of uploaded artwork: null until the first sync for this member finishes.
  const [artSync, setArtSync] = useState<SyncResult | "error" | null>(null);
  const memberId = account.member?.id ?? null;
  const lastArtSync = useRef(0);
  const syncArtwork = useCallback(() => {
    if (!memberId) return;
    lastArtSync.current = Date.now();
    queueArtworkSync(memberId).then((result) => {
      if (result.changed) setArtVersion((v) => v + 1);
      if (result.removed.length) {
        const gone = new Set(result.removed);
        setQueue((q) => q.filter((i) => !gone.has(i.partId)));
      }
      setArtSync(result);
    }).catch((error) => {
      if (!(error instanceof SyncHalted)) setArtSync("error"); // a reset is reloading the page
    });
  }, [memberId]);
  useEffect(() => {
    // Sign-out reloads the page, so artSync starts at null for every member.
    if (!memberId) return;
    syncArtwork();
    // Pick up changes made on another device when this tab comes back into view.
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastArtSync.current > 30_000) syncArtwork();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [memberId, syncArtwork]);
  const uploadRef = useRef<HTMLInputElement>(null);
  const ownUploadRef = useRef<HTMLInputElement>(null);
  /** Catalog part the next picked image is for, and one waiting on sign-in. */
  const ownUploadTarget = useRef<string | null>(null);
  const ownUploadPending = useRef<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const downloadRef = useRef<HTMLAnchorElement>(null);
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);

  useEffect(() => {
    document.title = "Brick Label Studio — LEGO Part Labels";
  }, []);
  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  }, [queue]);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings((s) => ({ ...s, [k]: v }));
  /** Ink fields live on Settings; write them through one narrow helper. */
  const setInk = (
    k: "drawingColor" | "shadeColor" | "lineColor" | "borderColor" | "textColor" | "qrColor" | "partColor",
    v: string,
  ) => setSettings((s) => ({ ...s, [k]: v }) as Settings);
  const sizes = elementSizesOf(settings);
  const setSize = (k: keyof ElementSizes, v: ElementSize) =>
    setSettings((s) => ({ ...s, elementSizes: { ...elementSizesOf(s), [k]: v } }));

  // Members browse the starter set until something needs the rest: a search, a non-starter category,
  // the set importer, or a queued/favourite part the starter set does not include.
  const missingPartIds = useMemo(() => {
    void catalogVersion;
    return queue.some((item) => !isCustomId(item.partId) && !PART_MAP.has(item.partId))
      || parts.favorites.some((id) => !isCustomId(id) && !PART_MAP.has(id));
  }, [queue, parts.favorites, catalogVersion]);
  const needsFullCatalog = memberCatalogQuery === 1 && catalogStatus === 'ready' && catalogLoadedFor === 1 && !fullCatalogReady
    && (query.trim() !== '' || cat !== STARTER_CATEGORY || showSets || missingPartIds);
  useEffect(() => {
    if (!needsFullCatalog) return;
    let live = true;
    loadFullCatalog().then(() => {
      if (!live) return;
      setFullCatalogReady(true);
      setCatalogVersion((v) => v + 1);
    }).catch(() => { if (live) setCatalogStatus('error'); });
    return () => { live = false; };
  }, [needsFullCatalog]);

  const counts = useMemo(() => {
    // The mutable catalog has just been replaced when this revision changes.
    void catalogVersion;
    // The server lists every category a member can browse, even before the full catalog is loaded.
    const server = catalogCategories();
    if (server) return new Map(server.map((c) => [c.name, c.count] as const));
    const m = new Map<string, number>();
    for (const p of PARTS) m.set(p.cat, (m.get(p.cat) ?? 0) + 1);
    return m;
  }, [catalogVersion]);
  const catalogTotal = useMemo(() => [...counts.values()].reduce((a, b) => a + b, 0), [counts]);

  const starterIds = useMemo(() => {
    void catalogVersion;
    const catalogIds = new Set(PARTS.map((part) => part.id));
    return resolveStarterIds(BUILT_IN_PART_IDS, (id) => catalogIds.has(id));
  }, [catalogVersion]);
  const starterParts = useMemo(
    () => PARTS.filter((part) => starterIds.has(part.id)),
    [starterIds],
  );

  // Normalized haystacks are built once per catalog load, not per keystroke.
  const searchIndex = useMemo(() => {
    void catalogVersion;
    return PARTS.map((p) => ({ part: p, hay: norm(`${p.name} ${p.id} ${p.cat}`) }));
  }, [catalogVersion]);
  const deferredQuery = useDeferredValue(query);

  const filtered = useMemo(() => {
    const tokens = norm(deferredQuery).split(/\s+/).filter(Boolean);
    const alternatives = tokens.map((t) => expandSearchToken(t).map((alt) => norm(alt)));
    const out: Part[] = [];
    for (const { part: p, hay } of searchIndex) {
      if (cat === STARTER_CATEGORY) {
        if (!starterIds.has(p.id)) continue;
      } else if (cat !== "All" && p.cat !== cat) continue;
      if (vectorOnly && !drawingAvailable(p.id)) continue;
      if (alternatives.length && !alternatives.every((alts) => alts.some((alt) => hay.includes(alt)))) continue;
      out.push(p);
    }
    return out;
  }, [deferredQuery, cat, vectorOnly, starterIds, searchIndex]);
  const addBatch = filtered.slice(0, ADD_BATCH);
  const categories = [...counts.keys()].sort();

  const qtyById = useMemo(() => {
    const m = new Map<string, number>();
    for (const q of queue) m.set(q.partId, (m.get(q.partId) ?? 0) + q.qty);
    return m;
  }, [queue]);

  const totalLabels = queue.reduce((a, q) => a + q.qty, 0);

  const addPart = (id: string) => {
    const existing = queue.find((q) => q.partId === id && q.name === undefined && q.number === undefined);
    if (existing) {
      setQueue((q) => q.map((i) => (i.uid === existing.uid ? { ...i, qty: i.qty + 1 } : i)));
      setPreviewUid(existing.uid);
    } else {
      const uid = newUid();
      setQueue((q) => [...q, { uid, partId: id, qty: 1 }]);
      setPreviewUid(uid);
    }
    notify(`Added ${(isCustomId(id) ? getCustomArt(id)?.name : PART_MAP.get(id)?.name) ?? id}`);
    parts.recordRecent(id);
  };

  const uploadArtwork = async (file: File | undefined) => {
    if (!file || uploading || !account.member) return;
    setUploading(true);
    try {
      const art = await processArtworkFile(file);
      addCustomArt(art);
      setArtVersion((v) => v + 1);
      addPart(art.id);
      syncArtwork();
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not upload that artwork.");
    } finally {
      setUploading(false);
      if (uploadRef.current) uploadRef.current.value = "";
    }
  };

  const deleteArtwork = (id: string) => {
    const name = getCustomArt(id)?.name ?? "artwork";
    if (queue.some((q) => q.partId === id) && !window.confirm(`Remove “${name}” and its labels from your list?`)) return;
    removeCustomArt(id);
    setQueue((q) => q.filter((i) => i.partId !== id));
    setArtVersion((v) => v + 1);
    syncArtwork();
    notify(`Removed ${name}`);
  };

  /** Upload-your-own on a text-only card: members only; guests sign in first. */
  const startOwnUpload = (partId: string) => {
    if (!account.member) {
      ownUploadPending.current = partId;
      openAccount();
      notify("Sign in to upload your own artwork.");
      return;
    }
    ownUploadTarget.current = partId;
    ownUploadRef.current?.click();
  };

  // Browsers only open a file picker from a user gesture, so after sign-in we ask the member to click again.
  useEffect(() => {
    if (account.member && ownUploadPending.current) {
      ownUploadPending.current = null;
      closeAccount();
      notify("Signed in. Choose Upload Your Own again to add your image.");
    }
  }, [account.member]);

  /** Adds the image to the member's labels at once and sends it to admins for review. */
  const ownUploadPicked = async (file: File | undefined) => {
    const partId = ownUploadTarget.current;
    ownUploadTarget.current = null;
    if (ownUploadRef.current) ownUploadRef.current.value = "";
    if (!file || !partId || uploading || !account.member) return;
    if (!(SUBMISSION_IMAGE_TYPES as readonly string[]).includes(file.type)) {
      notify("Use a PNG, JPEG or WebP image.");
      return;
    }
    if (file.size > SUBMISSION_IMAGE_MAX_BYTES) {
      notify("Images must be 5 MB or smaller.");
      return;
    }
    setUploading(true);
    try {
      const art = await processArtworkFile(file);
      // Submit first: if review intake refuses (pending or daily limit), nothing is added to the labels.
      await createSubmission({
        name: PART_MAP.get(partId)?.name ?? partId,
        size: "Unknown",
        partNumber: partId,
        alternateNumbers: "",
        image: file,
      });
      addCustomArt({ ...art, targetPartId: partId });
      setArtVersion((v) => v + 1);
      addPart(partId);
      syncArtwork();
      notify("Added to this part's card and your labels; sent to admins for review.");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Could not send that artwork.");
    } finally {
      setUploading(false);
    }
  };

  /** Start over as a first-time visitor: sign out, clear stored data and reload. */
  const resetEverything = async () => {
    if (!window.confirm("Reset Brick Label Studio to its defaults? This signs you out and clears your labels, settings and uploaded artwork on this device. Labels saved to your account stay in your account.")) return;
    haltArtworkSync(); // an in-flight sync must not write or delete anything while we clear and reload
    clearLocalData();
    if (account.member) await endSession().catch(() => undefined);
    clearLocalData();
    pageReload();
  };

  const addMany = (ids: string[]) => {
    setQueue((q) => {
      const have = new Set(q.map((i) => i.partId));
      return [...q, ...ids.filter((id) => !have.has(id)).map((id) => ({ uid: newUid(), partId: id, qty: 1 }))];
    });
    notify(`Added ${ids.length} parts`);
  };

  const addSetParts = (items: SetPartsSelection[]) => {
    if (!items.length) return;
    const incoming: QueueItem[] = items.map(({ partId, quantity, partColor }) => ({
      uid: newUid(),
      partId,
      qty: quantity,
      ...(partColor ? { partColor: toPartColorSpec(partColor) } : {}),
    }));
    setQueue((current) => mergeSetItems(current, incoming));
    for (const item of incoming) parts.recordRecent(item.partId);
    const lastIncoming = incoming[incoming.length - 1];
    const lastExisting = matchSetItem(queue, lastIncoming);
    setPreviewUid(lastExisting?.uid ?? lastIncoming.uid);
    const labelCount = incoming.reduce((sum, item) => sum + item.qty, 0);
    closeSets();
    setMobileTab("labels");
    notify(`Added ${labelCount.toLocaleString()} labels from set`);
  };

  const updateItem = (uid: string, patch: Partial<QueueItem>) =>
    setQueue((q) => q.map((i) => (i.uid === uid ? { ...i, ...patch } : i)));
  const DEFAULT_PART_COLOR: PartColorSpec = { color: "#ffffff", name: "", customName: "", swatch: false, swatchShape: "square", bold: false, underline: false };
  /** Patch the selected label's Part Color; other labels are untouched. */
  const setLabelPartColor = (uid: string, patch: Partial<PartColorSpec> | null) =>
    setQueue((q) => q.map((i) => (i.uid === uid ? { ...i, partColor: patch === null ? undefined : { ...(i.partColor ?? DEFAULT_PART_COLOR), ...patch } } : i)));
  /** Copy the selected label's Part Color to every label in the queue. */
  const applyPartColorToAll = (pc: PartColorSpec | undefined) =>
    setQueue((q) => q.map((i) => ({ ...i, partColor: pc ? { ...pc } : undefined })));
  const removeItem = (uid: string) => setQueue((q) => q.filter((i) => i.uid !== uid));

  /** Favorites in the order they were starred; ids not in the catalog yet are skipped. */
  const favoriteParts = useMemo(() => {
    void catalogVersion;
    return parts.favorites.map((id) => PART_MAP.get(id)).filter((p): p is (typeof PARTS)[number] => Boolean(p));
  }, [parts.favorites, catalogVersion]);
  // While searching, the grid and "Add" act on the matches only, so nothing is queued unseen.
  const shownFavorites = useMemo(() => {
    const q = favQuery.trim().toLowerCase();
    if (!q) return favoriteParts;
    return favoriteParts.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q));
  }, [favoriteParts, favQuery]);


  const previewItem: QueueItem =
    queue.find((q) => q.uid === previewUid) ?? queue[queue.length - 1] ?? { uid: "sample", partId: "3001", qty: 1 };
  const previewResolved = resolve(previewItem);
  const previewSize = settings.output === 'a4' || settings.output === 'letter'
    ? { w: labelLength(previewResolved, settings), h: settings.tape }
    : effectiveLabelSize(settings, previewResolved);
  const previewLen = previewSize.w;
  const stock = settings.output in STOCKS ? STOCKS[settings.output as keyof typeof STOCKS] : undefined;
  const isThermal = isThermalOutput(settings.output);
  // Direct-thermal/P-touch output is single-ink: Color falls back to Line Art for display
  // without changing the stored preference, so returning to a sheet profile restores it.
  const displaySettings = useMemo<Settings>(
    () => (isThermal && settings.style === "color" ? { ...settings, style: "shaded" } : settings),
    [settings, isThermal],
  );
  // The supporter tier is granted administratively. Its separate preferences are
  // read from account state and never trusted from local settings or imports.
  const supporter = account.member?.tier === "supporter";
  const supporterHideBrand = supporter && !!account.member?.supporterHideBrandLabel;
  const hideBrandLabel = supporterHideBrand;
  const exportSettings = useMemo<Settings>(
    () => hideBrandLabel || DEV_NO_BRAND ? { ...settings, brandLabel: false } : { ...settings, brandLabel: true },
    [settings, hideBrandLabel],
  );
  const setExtra = (patch: Partial<LabelExtras>) => setSettings((s) => ({ ...s, ...patch }) as Settings);
  const hideThanks = account.member?.tier === "supporter" && !!account.member.supporterHideThanks;

  const { borderStyle, borderCorners, showQr, qrPlacement, customTextColor } = settings;
  const barcodeOnlyActive = !!(settings.showBarcode && settings.barcodeOnly && !settings.centerArtwork);
  const borderWidth = settings.borderWidth ?? "regular";
  const borderPadding = settings.borderPadding ?? "normal";
  const pluralType = settings.pluralType ?? false;

  // Ink colors: each artwork style owns its own color, so switching styles
  // never silently discards a choice. Thermal output hides all of them.
  const ink = settings as InkSettings;
  const artworkColorKey: "drawingColor" | "shadeColor" | "lineColor" =
    displaySettings.style === "color" ? "drawingColor" : displaySettings.style === "line" ? "lineColor" : "shadeColor";
  const artworkColorDefault =
    artworkColorKey === "drawingColor" ? DEFAULT_SETTINGS.drawingColor : artworkColorKey === "lineColor" ? LINE_DEFAULT : SHADE_DEFAULT;
  const artworkColor = ink[artworkColorKey] ?? artworkColorDefault;
  const borderColor = ink.borderColor ?? BORDER_DEFAULT;
  const qrColor = ink.qrColor ?? BORDER_DEFAULT;
  const textColor = ink.textColor ?? BORDER_DEFAULT;

  // "Start With" only makes sense for elements that are actually shown; the control
  // keeps a real selection by falling back to the first element that is visible.
  const emphasisOptions = [
    { value: "name" as Emphasis, enabled: settings.showName },
    { value: "size" as Emphasis, enabled: settings.showSize },
    { value: "number" as Emphasis, enabled: settings.showNumber },
  ];
  const emphasisRaw: Emphasis = ink.emphasis ?? "name";
  const effectiveEmphasis: Emphasis =
    emphasisOptions.find((o) => o.value === emphasisRaw && o.enabled)?.value ??
    emphasisOptions.find((o) => o.enabled)?.value ??
    emphasisRaw;
  const typePlacement: TypePlacement = ink.typePlacement ?? "left";
  const placementLocked = !settings.showName || !settings.showSize;
  /** The type/size line order only needs a control when the part number leads. */
  const placementVisible = effectiveEmphasis === "number";

  const chooseEmphasis = (v: Emphasis) =>
    setSettings((s) => {
      const patch: Record<string, unknown> = { emphasis: v };
      // Starting with the size puts the type after it; starting with the type puts it first.
      if (v === "size") patch.typePlacement = "right";
      else if (v === "name") patch.typePlacement = "left";
      return { ...s, ...patch } as unknown as Settings;
    });
  const chooseTypePlacement = (v: TypePlacement) =>
    setSettings((s) => {
      const cur = s as InkSettings;
      const patch: Record<string, unknown> = { typePlacement: v };
      // Legacy settings may still lead with the size; move them onto the type line.
      if (cur.emphasis !== "number") patch.emphasis = v === "left" ? "name" : "size";
      return { ...s, ...patch } as unknown as Settings;
    });
  /** Single-ink profiles can't print Color, so they fall back to Shaded; Line Art stays as chosen. */
  const chooseOutput = (v: Output) => {
    setSettings((s) =>
      s.output === v ? s : isThermalOutput(v) && s.style === "color" ? { ...s, output: v, style: "shaded" } : { ...s, output: v },
    );
  };
  /** A tile choice puts the profile list back behind "More…". */
  const chooseTile = (v: Output) => {
    chooseOutput(v);
    setShowOtherProfiles(false);
  };

  const exportFormat = settings.output === "tape" ? "LBX" : "PDF";

  const prepareDrawings = async () => {
    if (queue.some((item) => isCustomId(item.partId) && !getCustomArt(item.partId))) {
      throw new Error('Some uploaded artwork is not on this device. Upload it again or remove those labels.');
    }
    if (queue.some((item) => !isCustomId(item.partId) && !PART_MAP.has(item.partId))) {
      throw new Error(account.member ? 'Wait for the full catalog to load before exporting these labels.' : 'Sign in to restore full-catalog parts before exporting these labels.');
    }
    if (settings.showDrawing) await Promise.all([...new Set(queue.filter((q) => !(barcodeOnlyActive && labelBarcode(resolve(q), settings))).map((q) => q.partId))].map(ensureDrawing));
  };

  const exportPdf = async () => {
    if (!queue.length || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
    await prepareDrawings();
    const exportPages = buildPages(queue, exportSettings);
    const blob = settings.output === "tape" ? await pagesToLbx(exportPages) : pagesToPdf(exportPages);
    const url = URL.createObjectURL(blob);
    const fileName =
      settings.output === "tape" ? `lego-labels-${settings.tape}mm.lbx` : `lego-labels-${settings.output}-sheet.pdf`;
    flushSync(() => setDownload({ url, name: fileName }));
    downloadRef.current?.click();
    if (account.member) {
      // Popularity breakdown: one line per catalog part; uploaded custom artwork stays out.
      const partLines = [...queue.reduce((m, q) => {
        if (!isCustomId(q.partId)) m.set(q.partId, (m.get(q.partId) ?? 0) + Math.max(1, Math.round(q.qty || 1)));
        return m;
      }, new Map<string, number>())].map(([partId, qty]) => ({ partId, qty }));
      void recordLabelExport(totalLabels, exportFormat, partLines).catch(() => { /* Usage must not interrupt downloads. */ });
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    notify(`${exportFormat} ready · ${totalLabels} label${totalLabels === 1 ? "" : "s"}`);
    setShowThanks(!hideThanks);
    } catch (error) { notify(error instanceof Error ? error.message : 'Could not export labels. Please retry.'); }
    finally { busyRef.current = false; setBusy(false); }
  };

  const tapeInfo = TAPES.find((t) => t.w === settings.tape)!;

  // ---------- panels ----------

  const catalog = (
    <section className="min-w-0 flex-1">
      <div className="sticky top-[88px] z-20 -mx-4 bg-background/85 px-4 pb-3 pt-4 backdrop-blur-xl sm:top-[128px] sm:-mx-6 sm:px-6">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            value={query}
            onChange={(e) => { setQuery(e.target.value); }}
            placeholder="Search by name or part number — e.g. “2x4”, “slope”, “3001”"
            className="h-11 w-full rounded-xl border border-zinc-200 bg-white pl-10 pr-10 text-[15px] shadow-sm outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10"
            aria-label="Search Parts"
          />
          {query && (
            <button
              type="button"
              onClick={() => { setQuery(''); }}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
              aria-label="Clear Search"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <select aria-label="Part Category" value={cat} onChange={(e) => { setCat(e.target.value); }} className="min-w-0 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700">
            {account.member && <option value={STARTER_CATEGORY}>Essential Parts ({starterParts.length})</option>}
            <option value="All">All Categories ({catalogTotal.toLocaleString()})</option>
            {categories.map((category) => <option key={category} value={category}>{category} ({counts.get(category)})</option>)}
          </select>
          <span role="status" className="min-w-0 flex-1 text-xs text-zinc-500">{!account.probed || (account.member && catalogLoadedFor !== 1) ? 'Loading Catalog…' : !account.member ? null : catalogStatus === 'loading' ? 'Loading Full Catalog…' : catalogStatus === 'ready' ? (fullCatalogReady ? <span className="sr-only">Rebrickable + LDraw</span> : needsFullCatalog ? 'Loading Full Catalog…' : null) : null}{account.member && catalogStatus === 'error' && <button className="ml-2 underline" onClick={() => { setCatalogStatus('loading'); setCatalogAttempt((n) => n + 1); }}>Retry Full Catalog</button>}</span>
          <button
            type="button"
            onClick={() => {
              if (!account.member) { openAccount(); return; }
              if (catalogStatus !== "ready") { notify("Wait for the full catalog to finish loading, then try again."); return; }
              openSets();
            }}
            aria-label={account.member ? "Import a set or list" : "Sign in to import a set or list"}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/[0.06] px-3 text-[13px] font-semibold text-primary transition hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          >
            <Layers className="h-4 w-4" /> <span className="hidden sm:inline">Import a Set or List</span><span className="sm:hidden">Import</span>
          </button>
        </div>
        {account.probed && !account.member && account.enabled && (
          <p className="mt-2 text-[12px] leading-snug text-zinc-500">
            <button type="button" onClick={openAccount} className="font-semibold text-primary underline-offset-2 hover:underline">Sign in</button> for a larger catalog of over 70,000 parts with images, the ability to upload your own artwork, create a list of favorite parts, and more.
          </p>
        )}
        {catalogStatus === 'ready' && <div className="mt-2 space-y-2 text-[11px] text-zinc-500"><p>{catalogSource}. {drawingCount.toLocaleString()} entries have matching artwork; others support text-only labels. <a className="underline" href="https://rebrickable.com/downloads/" target="_blank" rel="noreferrer">Rebrickable Data</a> · <a className="underline" href="https://www.ldraw.org/" target="_blank" rel="noreferrer">LDraw Geometry</a> · <a className="underline" href="/api/license" target="_blank" rel="noreferrer">Attribution &amp; Licenses</a>.</p><label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-600"><input type="checkbox" checked={vectorOnly} onChange={(e) => { setVectorOnly(e.target.checked); }} />Only Show Parts with Artwork</label></div>}
      </div>

      {account.member && (
      <section aria-labelledby="your-artwork-title" className="mb-4 mt-1 rounded-2xl border border-zinc-200/80 bg-white p-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="your-artwork-title" className="text-[14px] font-semibold text-zinc-900">Upload Your Own Artwork</h2>
            <p className="text-[12px] leading-snug text-zinc-500">Upload an image or SVG vector to make a custom label. <span role="status" data-testid="artwork-sync-status">{artworkSyncText(artSync)}</span></p>
          </div>
          <input
            ref={uploadRef}
            type="file"
            accept={ARTWORK_ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => uploadArtwork(e.target.files?.[0])}
            data-testid="artwork-upload-input"
          />
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            disabled={uploading}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 disabled:opacity-50"
          >
            <Upload className="h-4 w-4" /> {uploading ? "Uploading…" : "Upload"}
          </button>
        </div>
        {customArt.length > 0 && (
          <ul className="mt-3 flex gap-2 overflow-x-auto pb-1">
            {customArt.map((art) => {
              const q = qtyById.get(art.id) ?? 0;
              return (
                <li key={art.id} className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => addPart(art.id)}
                    aria-label={`Add ${art.name} (uploaded artwork) to labels`}
                    title={art.fileName}
                    className={cn(
                      "flex w-28 flex-col overflow-hidden rounded-xl border bg-white text-left transition hover:shadow-md",
                      q ? "border-primary/50 ring-2 ring-primary/15" : "border-zinc-200",
                    )}
                  >
                    <span className="flex aspect-[100/74] w-full items-center justify-center bg-zinc-50 p-2">
                      <img src={art.src} alt="" className="max-h-full max-w-full object-contain" />
                    </span>
                    <span className="truncate border-t border-zinc-100 px-2 py-1.5 text-[12px] font-medium text-zinc-800">{art.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteArtwork(art.id)}
                    aria-label={`Delete uploaded artwork ${art.name}`}
                    className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 text-zinc-500 shadow ring-1 ring-zinc-200 transition hover:text-red-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      )}

      <div className="mb-3 mt-1 flex items-center justify-between gap-3">
        <p className="text-[13px] text-zinc-500">
          <span className="font-semibold text-zinc-800">{filtered.length}</span> part{filtered.length === 1 ? "" : "s"}
          {cat !== "All" && <> in {cat === STARTER_CATEGORY ? "Essential Parts" : cat}</>}
        </p>
        {filtered.length > 0 && filtered.length <= ADD_BATCH && (
          <button
            type="button"
            onClick={() => addMany(addBatch.map((p) => p.id))}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium text-primary transition hover:bg-primary/10"
          >
            <Layers className="h-3.5 w-3.5" /> Add All ({filtered.length})
          </button>
        )}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/60 p-10 text-center">
          <p className="font-medium text-zinc-800">No parts match “{query}”.</p>
          <p className="mt-1 text-sm text-zinc-500">Try a part number like 3001 or a size like 1x2.</p>
          {cat !== "All" && (
            <button type="button" onClick={() => { setCat("All"); }} className="mt-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-medium text-primary hover:bg-zinc-50">
              Search All Categories
            </button>
          )}
        </div>
      ) : (
        <CatalogVirtualGrid
          items={filtered}
          renderItem={(p) => (
            <PartCard
              key={p.id}
              id={p.id}
              name={p.name}
              qty={qtyById.get(p.id) ?? 0}
              hasDrawing={drawingAvailable(p.id)}
              member={!!account.member}
              admin={!!account.member?.admin}
              starred={parts.isFavorite(p.id)}
              thumb={<PartThumb key={`${p.id}-${catalogVersion}-${artVersion}`} id={p.id} style={displaySettings.style} color={artworkColor} />}
              onAdd={addPart}
              onEdit={openAdmin}
              onToggleStar={parts.toggleStar}
              onUploadOwn={startOwnUpload}
            />
          )}
        />
      )}
    </section>
  );

  const settingsPanel = (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[15px] font-semibold">Select a Print Profile</h2>
          <span className="text-[12px] text-zinc-400">{exportFormat}</span>
        </div>
        <div role="group" aria-label="Print Profile Thumbnails" className="grid grid-cols-3 gap-1.5">
          {PRINT_PROFILES.map((p) => {
            const active = p.id === settings.output || Boolean(p.aliases?.includes(settings.output));
            const label = active && p.id !== settings.output ? STOCKS[settings.output as keyof typeof STOCKS].name.split(" · ")[0] : p.name;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                aria-label={`${label} ${p.spec}`}
                onClick={() => chooseTile(p.id)}
                className={cn(
                  "flex flex-col items-center gap-1 rounded-xl border px-1.5 py-2 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                  active
                    ? "border-primary/60 bg-primary/[0.07] ring-1 ring-primary/25"
                    : "border-zinc-300 bg-white hover:border-zinc-400 hover:bg-zinc-50",
                )}
              >
                <PrintProfileThumb id={p.id} />
                <span className={cn("text-[11px] font-medium leading-tight", active ? "text-primary" : "text-zinc-700")}>
                  {label}
                </span>{" "}
                <span className="text-[10px] leading-tight text-zinc-500">{p.spec}</span>
              </button>
            );
          })}
          {/* More… holds every remaining stock: the dropdown only appears once it is chosen. */}
          <button
            type="button"
            aria-pressed={!isTileProfile(settings.output)}
            aria-expanded={showOtherProfiles}
            aria-controls="other-print-profiles"
            aria-label="More… Print Profiles"
            onClick={() => setShowOtherProfiles(true)}
            className={cn(
              "flex flex-col items-center gap-1 rounded-xl border px-1.5 py-2 text-center transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
              !isTileProfile(settings.output)
                ? "border-primary/60 bg-primary/[0.07] ring-1 ring-primary/25"
                : "border-zinc-300 bg-white hover:border-zinc-400 hover:bg-zinc-50",
            )}
          >
            <svg viewBox="0 0 44 32" className="h-8 w-11" aria-hidden="true" focusable="false">
              <rect x="6" y="2" width="32" height="28" rx="1" strokeWidth={0.45} className="fill-white stroke-zinc-500" />
              <rect x="9" y="7" width="26" height="4" rx="0.5" strokeWidth={0.25} className="fill-zinc-100 stroke-zinc-400" />
              <rect x="9" y="14" width="26" height="4" rx="0.5" strokeWidth={0.25} className="fill-zinc-100 stroke-zinc-400" />
              <rect x="9" y="21" width="26" height="4" rx="0.5" strokeWidth={0.25} className="fill-zinc-100 stroke-zinc-400" />
            </svg>
            <span className={cn("text-[11px] font-medium leading-tight", !isTileProfile(settings.output) ? "text-primary" : "text-zinc-700")}>
              More…
            </span>{" "}
            <span className="text-[10px] leading-tight text-zinc-500">Print Profiles</span>
          </button>
        </div>
        {(!isTileProfile(settings.output) || showOtherProfiles) && (
          <select
            id="other-print-profiles"
            aria-label="Select a Print Profile"
            value={settings.output}
            onChange={(e) => {
              const v = e.target.value as Output;
              chooseOutput(v);
              // Picking a profile that has its own tile returns the list to "More…".
              if (PRINT_PROFILES.some((p) => p.id === v)) setShowOtherProfiles(false);
            }}
            className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-800 shadow-sm outline-none transition focus:border-primary/50 focus:ring-4 focus:ring-primary/10"
          >
            {OTHER_PROFILE_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.text}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
      </div>
      {/* Tape width/length only apply to P-touch tape; sheets and Avery stocks have fixed layouts. */}
      {settings.output === "tape" && <>
      <Field label="Tape Width" aside={<span className="text-zinc-400">{tapeInfo.hint}</span>}>
        <Seg<TapeWidth>
          value={settings.tape}
          onChange={(v) => set("tape", v)}
          className="[&>button]:whitespace-nowrap [&>button]:px-1 [&>button]:text-[12px]"
          options={TAPES.map((t) => ({ value: t.w, label: `${t.w}mm`, ariaLabel: `${t.w} mm` }))}
        />
      </Field>
      <div className="rounded-xl border border-zinc-200 bg-white">
        <button
          type="button"
          onClick={() => setShowHelp((v) => !v)}
          className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] font-medium text-zinc-700"
          aria-expanded={showHelp}
        >
          <Info className="h-4 w-4 text-sky-500" />
          Printing on a Brother P-touch
          <ChevronDown className={cn("ml-auto h-4 w-4 text-zinc-400 transition", showHelp && "rotate-180")} />
        </button>
        {showHelp && (
          <ol className="list-decimal space-y-1.5 border-t border-zinc-100 py-3 pl-8 pr-3 text-[12.5px] leading-relaxed text-zinc-600">
            <li>
              Pick the tape loaded in your printer ({settings.tape} mm TZe/HGe). Content is kept inside the{" "}
              {tapeInfo.printable} mm printable band.
            </li>
            <li>
              Choose <b>Brother P-touch</b> and <b>Export LBX</b>. Open the .lbx document in Brother P-touch Editor. Select Separate Tabs or Single Tape Line to place all copies in one strip.
            </li>
            <li>
              In P-touch Editor, select your actual printer and {settings.tape} mm tape. Check label length, margins and cutter settings before printing. The document uses a PT-P710BT preset; change it for other printers or tape wider than 24 mm.
            </li>
            <li>Names and part numbers remain editable. Artwork and borders are embedded as monochrome images. A4/Letter exports remain PDF. Native Editor compatibility and physical output still need checking with your printer.</li>
          </ol>
        )}
      </div>
      <Field label="Tape Print Layout"><Seg value={settings.tapeLayout} onChange={(v) => set('tapeLayout', v)} options={[{ value: 'separate', label: 'Separate Tabs' }, { value: 'continuous', label: 'Single Tape Line' }]} /><p className="text-[11px] text-zinc-500">{settings.tapeLayout === 'continuous' ? 'All label copies in one continuous strip with 3 mm gaps. Maximum 1000 mm; cut between labels manually.' : 'One tab per label copy in P-touch Editor.'}</p></Field>
      <Field
        label="Label Length"
        aside={
          <span className="tabular-nums text-zinc-700">
            {settings.lengthMode === "auto" ? `Auto · ${previewLen} mm` : `${settings.length} mm`}
          </span>
        }
      >
        <div className="flex items-center gap-3">
          <Seg
            className="w-[150px] shrink-0"
            value={settings.lengthMode}
            onChange={(v) => set("lengthMode", v)}
            options={[
              { value: "fixed", label: "Fixed" },
              { value: "auto", label: "Auto" },
            ]}
          />
          <input
            type="range"
            min={20}
            max={120}
            step={1}
            value={settings.length}
            disabled={settings.lengthMode === "auto"}
            onChange={(e) => set("length", Number(e.target.value))}
            className="w-full disabled:opacity-40"
            aria-label="Label Length in Millimetres"
          />
        </div>
      </Field>
      </>}

      {stock && <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600"><b>{stock.name}</b><p className="mt-1">{stock.w} × {stock.h} mm · {settings.output === 'avery4150' ? 'one die-cut label per PDF page' : `${stock.cols! * stock.rows!} labels per US Letter sheet`}</p></div>}
      {stock && <p className="text-xs leading-relaxed text-zinc-500">{settings.output === 'avery4150' ? 'Use a compatible direct-thermal roll printer with Avery 4150 / 1⅛ × 3½ in media selected. Print at Actual size / 100%, without fit-to-page. These are not P-touch TZe tape.' : 'Use US Letter Avery stock. Generic and store-brand label sheets are supported when they match the selected Avery sheet number and layout. Print at Actual size / 100%, disable fit-to-page and headers/footers. Test alignment on plain paper first; no cut guides are printed.'}</p>}
      <h2 className="pt-1 text-[15px] font-semibold">Customize Your Labels</h2>
      <fieldset disabled={barcodeOnlyActive} aria-label="Standard Label Settings" className="m-0 min-w-0 space-y-4 border-0 p-0 disabled:opacity-40">
      {!isThermal && (
        <Field label="Label Color">
          <Seg
            ariaLabel="Label Color Mode"
            value={settings.labelColor ?? "white"}
            onChange={(v) => set("labelColor", v)}
            options={[
              { value: "white", label: "White", ariaLabel: "White Label" },
              { value: "partColor", label: "Part Color", ariaLabel: "Part Color Label" },
              { value: "transparent", label: "Transparent", ariaLabel: "Transparent Label" },
            ]}
          />
          {settings.labelColor === "transparent" && (
            <p className="text-[11px] leading-relaxed text-zinc-500">Leaves the label background unprinted for use on colored label stock or paper.</p>
          )}
          {settings.labelColor === "white" && (
            <p className="text-[11px] leading-relaxed text-zinc-500">Default setting for clarity on most label stock.</p>
          )}
          {settings.labelColor === "partColor" && (
            <>
              <p className="text-[11px] leading-relaxed text-zinc-500">Changes the label background color for use on white stock or paper.</p>
              <ColorField
                label="Label Color"
                value={settings.labelBackgroundColor ?? "#ffffff"}
                onChange={(hex) => set("labelBackgroundColor", hex)}
              />
            </>
          )}
        </Field>
      )}
      <Field label="Artwork">
        <Seg
          value={displaySettings.style}
          onChange={(v) => set("style", v)}
          options={[
            { value: "line", label: "Line Art", ariaLabel: "Line Art" },
            { value: "shaded", label: "Shaded", ariaLabel: "Shaded" },
            {
              value: "color",
              label: "Color",
              ariaLabel: "Color",
              disabled: isThermal,
            },
          ]}
        />
        <div className="mt-3 space-y-1.5">
          <span className="block text-[12px] font-medium text-zinc-600">Align Artwork</span>
          <Seg
            value={settings.artworkAlign ?? "left"}
            onChange={(v) => set("artworkAlign", v)}
            options={[
              { value: "left", label: "Left", ariaLabel: "Align artwork left", disabled: settings.centerArtwork },
              { value: "right", label: "Right", ariaLabel: "Align artwork right", disabled: settings.centerArtwork },
            ]}
          />
        </div>
      </Field>
      {isThermal && (
        <p className="-mt-2 text-[11px] text-zinc-500">
          {settings.output === "tape" ? "Brother P-touch labels" : "Direct-thermal labels"} print in one ink color, so Color is unavailable — Shaded and Line Art both print in that ink.
        </p>
      )}
      {!isThermal && (
        <>
          <ColorField
            label="Artwork Color"
            value={artworkColor}
            onChange={(hex) => setInk(artworkColorKey, hex)}
            defaultValue={artworkColorDefault}
          />
        </>
      )}
      <Field label="Label Elements" aside={<span className="text-zinc-400">Size · Fits Label Automatically</span>}>
        <div className="rounded-xl bg-zinc-50 px-3 py-0.5">
          <ElementRow label="Artwork" checked={settings.showDrawing} onToggle={(v) => set("showDrawing", v)} size={sizes.drawing} onSize={(v) => setSize("drawing", v)} />
          {!settings.centerArtwork && <>
          <ElementRow label="Part Type" checked={settings.showName} onToggle={(v) => set("showName", v)} size={sizes.name} onSize={(v) => setSize("name", v)} />
          <ElementRow label="Size" checked={settings.showSize} onToggle={(v) => set("showSize", v)} size={sizes.size} onSize={(v) => setSize("size", v)} />
          <ElementRow label="Part Number" checked={settings.showNumber} onToggle={(v) => set("showNumber", v)} size={sizes.number} onSize={(v) => setSize("number", v)} />
          {settings.showNumber && (
            <div role="group" aria-label="Part Number Options" className="mb-2 border-l-2 border-zinc-200 pl-3">
              <div className="grid grid-cols-2 gap-x-4">
                <Toggle compact label="Bold" checked={settings.numberBold ?? false} onChange={(v) => set("numberBold", v)} />
                <Toggle compact label="Underline" checked={settings.numberUnderline ?? false} onChange={(v) => set("numberUnderline", v)} />
                <Toggle compact label="Add Prefix" checked={settings.showNumberPrefix ?? false} onChange={(v) => set("showNumberPrefix", v)} />
              </div>
              {settings.showNumberPrefix && (
                <div className="space-y-2 pb-2.5">
                  <label className="block space-y-1.5 text-[12px] font-medium text-zinc-600">
                    <span>Prefix Text</span>
                    <input
                      type="text"
                      value={settings.numberPrefix ?? "Part #"}
                      onChange={(e) => set("numberPrefix", e.target.value)}
                      maxLength={40}
                      placeholder="Part # or ID:"
                      className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[12px] text-zinc-800 outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
                    />
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="mr-1 text-[11px] text-zinc-500">Suggestions</span>
                    {["Part #", "ID:"].map((prefix) => (
                      <button key={prefix} type="button" onClick={() => set("numberPrefix", prefix)} className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-600 transition hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">{prefix}</button>
                    ))}
                  </div>
                  <p className="text-[11px] leading-relaxed text-zinc-500">Shown before the part number at the same text size, in regular weight.</p>
                </div>
              )}
            </div>
          )}
          </>}
        </div>
      </Field>
      {!settings.centerArtwork && <>
      <Field label="Start With">
        <Seg<Emphasis>
          ariaLabel="Start With"
          value={effectiveEmphasis}
          onChange={chooseEmphasis}
          options={[
            { value: "name", label: "Part Type", disabled: !settings.showName },
            { value: "size", label: "Part Size", disabled: !settings.showSize },
            { value: "number", label: "Part #", disabled: !settings.showNumber },
          ]}
        />
        {(!settings.showName || !settings.showSize || !settings.showNumber) && (
          <p className="text-[11px] leading-relaxed text-zinc-500">
            {!settings.showName && !settings.showSize && !settings.showNumber
              ? "Turn on Part Type, Size or Part Number in Label Elements to choose what comes first."
              : (() => {
                  const shown = [
                    settings.showName && "Part Type",
                    settings.showSize && "Part Size",
                    settings.showNumber && "Part Number",
                  ].filter(Boolean) as string[];
                  return `Only ${shown.join(" and ")} ${shown.length > 1 ? "are" : "is"} shown, so ${shown.length > 1 ? "they always come" : "it always comes"} first.`;
                })()}
          </p>
        )}
      </Field>
      {placementVisible && (
        <Field
          label="Part Type Placement"
          aside={<span className="text-zinc-400">{typePlacement === "left" ? "Before Size" : "After Size"}</span>}
        >
          <Seg<TypePlacement>
            ariaLabel="Part Type Placement"
            value={typePlacement}
            onChange={chooseTypePlacement}
            disabled={placementLocked}
            options={[
              { value: "left", label: "First", ariaLabel: "Part type before size" },
              { value: "right", label: "Last", ariaLabel: "Part type after size" },
            ]}
          />
          <p className="text-[11px] leading-relaxed text-zinc-500">
            {placementLocked
              ? "Turn on Type and Size in Label Elements to place the type before or after the size."
              : typePlacement === "left"
                ? "Part type leads, e.g. “Brick 2 x 4”."
                : "Size leads, e.g. “2 x 4 Brick”."}
          </p>
        </Field>
      )}
      </>}
      </fieldset>
      <div className="pt-3">
      <Field label="Additional Options">
        <div className="rounded-xl bg-zinc-50 px-3 py-0.5">
          <div className="py-0.5">
            <Toggle label="Artwork Only" disabled={barcodeOnlyActive} checked={settings.centerArtwork ?? false} onChange={(v) => setSettings((s) => ({ ...s, centerArtwork: v, ...(v ? { barcodeOnly: false } : {}) }))} />
            {settings.centerArtwork && (
              <p className="pb-2.5 text-[11px] leading-relaxed text-zinc-500">
                {settings.showDrawing
                  ? "Artwork is centered across the label. Text and QR codes are disabled. Turn this off to restore your previous settings."
                  : "Turn on Artwork in Label Elements to show the centered artwork. Text is hidden while this is on."}
              </p>
            )}
          </div>
          {!settings.centerArtwork && <>
          <div className="border-t border-zinc-200/70 py-0.5">
            <Toggle label="Use Plural for Parts" disabled={barcodeOnlyActive} checked={pluralType} onChange={(v) => setExtra({ pluralType: v })} />
            {pluralType && (
              <p className="pb-2.5 text-[11px] leading-relaxed text-zinc-500">
                Part types read as plurals for bins and drawers, e.g. “Plate” becomes “Plates” and “Technic Pin with Friction” becomes “Technic Pins with Friction”.
              </p>
            )}
          </div>
          <div className="border-t border-zinc-200/70 py-0.5">
            <Toggle label="Change Text Color" checked={customTextColor} onChange={(v) => setExtra({ customTextColor: v })} />
            {customTextColor && (
              <div className="space-y-1.5 pb-2.5">
                {isThermal ? (
                  <p className="text-[11px] leading-relaxed text-zinc-500">
                    {settings.output === "tape" ? "Brother P-touch labels" : "Direct-thermal labels"} print in one ink color, so custom text color is unavailable.
                  </p>
                ) : (
                  <ColorField
                    label="Text Color"
                    value={textColor}
                    onChange={(hex) => setInk("textColor", hex)}
                    defaultValue={BORDER_DEFAULT}
                  />
                )}
              </div>
            )}
          </div>
          <div className="border-t border-zinc-200/70 py-0.5">
            {(() => {
              const pc = previewItem.partColor;
              const on = !!pc;
              const current: PartColorSpec = pc ?? DEFAULT_PART_COLOR;
              const hasHex = /^#[0-9a-fA-F]{6}$/.test(current.color);
              return (
              <>
            <Toggle label="Add Part Color" disabled={barcodeOnlyActive} checked={on} onChange={(v) => setLabelPartColor(previewItem.uid, v ? DEFAULT_PART_COLOR : null)} />
            {on && (
              <div className="border-l-2 border-zinc-200 pl-3">
                <p className="pb-2 text-[11px] leading-relaxed text-zinc-500">Applies to the selected label only.</p>
                <ColorField
                  label="Part Color"
                  value={current.color || "#ffffff"}
                  onChange={(hex, name) => setLabelPartColor(previewItem.uid, { color: hex, name: name ?? "Custom Color" })}
                />
                {hasHex && (
                  <>
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1"><Toggle compact label="Color Swatch" disabled={isThermal} checked={current.swatch} onChange={(v) => setLabelPartColor(previewItem.uid, { swatch: v })} /></div>
                      <Seg
                        value={current.swatchShape}
                        disabled={isThermal || !current.swatch}
                        onChange={(v) => setLabelPartColor(previewItem.uid, { swatchShape: v })}
                        ariaLabel="Color swatch shape"
                        className="w-[156px] shrink-0"
                        options={[
                          { value: "square", label: <span aria-hidden="true" className="mx-auto block h-3.5 w-3.5 rounded-[2px] border border-current" />, ariaLabel: "Square" },
                          { value: "circle", label: <span aria-hidden="true" className="mx-auto block h-3.5 w-3.5 rounded-full border border-current" />, ariaLabel: "Circle" },
                          { value: "rectangle", label: <span aria-hidden="true" className="mx-auto block h-2.5 w-5 rounded-[2px] border border-current" />, ariaLabel: "Rectangle" },
                        ]}
                      />
                    </div>
                    {isThermal && <p className="pb-2 text-[11px] leading-relaxed text-zinc-500">Color swatches are unavailable on monochrome label profiles.</p>}
                    <div className="grid grid-cols-2 gap-x-4">
                      <Toggle compact label="Bold" disabled={current.swatch || isThermal} checked={current.bold} onChange={(v) => setLabelPartColor(previewItem.uid, { bold: v })} />
                      <Toggle compact label="Underline" disabled={current.swatch || isThermal} checked={current.underline} onChange={(v) => setLabelPartColor(previewItem.uid, { underline: v })} />
                    </div>
                    <label className="block space-y-1.5 pb-2.5 text-[12px] font-medium text-zinc-600">
                      <span>Tweak Color Text</span>
                      <input
                        type="text"
                        value={current.customName}
                        onChange={(e) => setLabelPartColor(previewItem.uid, { customName: e.target.value })}
                        maxLength={80}
                        disabled={current.swatch || isThermal}
                        placeholder={current.name || "Color name or abbreviation"}
                        className="w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[12px] text-zinc-800 outline-none placeholder:text-zinc-400 focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
                      />
                      <span className="block text-[11px] font-normal leading-relaxed text-zinc-500">Leave blank to use the selected color name above.</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => applyPartColorToAll(pc)}
                      disabled={queue.length < 2}
                      className="mb-2.5 inline-flex min-h-9 items-center justify-center rounded-lg border border-zinc-200 bg-white px-3 text-[12px] text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-40"
                    >
                      Apply to all labels
                    </button>
                  </>
                )}
              </div>
            )}
              </>
              );
            })()}
          </div>

          </>}
          <div className="border-t border-zinc-200/70">
            <Toggle label="Add A Border" checked={settings.border} onChange={(v) => set("border", v)} />
          </div>
          {settings.border && (
            <div className="space-y-2 border-t border-zinc-200/70 py-2.5">
              <div className="text-[12px] font-medium text-zinc-500">Border Style</div>
              <Seg<BorderStyle>
                ariaLabel="Border Style"
                value={borderStyle}
                onChange={(v) => setExtra({ borderStyle: v })}
                options={[
                  { value: "solid", label: "Solid" },
                  { value: "dotted", label: "Dotted" },
                  { value: "dashed", label: "Dashed" },
                  { value: "double", label: "Double" },
                ]}
              />
              <div className="text-[12px] font-medium text-zinc-500">Thickness</div>
              <Seg<BorderWidth>
                ariaLabel="Border Thickness"
                value={borderWidth}
                onChange={(v) => setExtra({ borderWidth: v })}
                options={[
                  { value: "thin", label: "Thin" },
                  { value: "regular", label: "Regular" },
                  { value: "thick", label: "Thick" },
                ]}
              />
              <div className="text-[12px] font-medium text-zinc-500">Padding</div>
              <Seg<BorderPadding>
                ariaLabel="Border Padding"
                value={borderPadding}
                onChange={(v) => setExtra({ borderPadding: v })}
                options={[
                  { value: "tight", label: "Tight" },
                  { value: "normal", label: "Normal" },
                  { value: "roomy", label: "Roomy" },
                ]}
              />
              <p className="-mt-0.5 text-[11px] leading-relaxed text-zinc-500">
                Roomy adds space between the border and the artwork and text when they run together.
              </p>
              <div className="text-[12px] font-medium text-zinc-500">Corners</div>
              <Seg<BorderCorners>
                ariaLabel="Border Corners"
                value={borderCorners}
                onChange={(v) => setExtra({ borderCorners: v })}
                options={[
                  { value: "square", label: "Square" },
                  { value: "rounded", label: "Rounded" },
                ]}
              />
              {!isThermal && (
                <ColorField
                  label="Border Color"
                  value={borderColor}
                  onChange={(hex) => setInk("borderColor", hex)}
                  defaultValue={BORDER_DEFAULT}
                />
              )}
            </div>
          )}
          {supporter && (
            <div className="border-t border-zinc-200/70 py-0.5">
              <Toggle label="Brick Label Studio Label" checked={!supporterHideBrand} onChange={(v) => {
                const oldHide = !!account.member?.supporterHideBrandLabel;
                const hideBrandLabel = !v;
                account.updateMember({ supporterHideBrandLabel: hideBrandLabel });
                void putSupporterPreferences({ hideBrandLabel, hideThanks: !!account.member?.supporterHideThanks }).catch(() => {
                  account.updateMember({ supporterHideBrandLabel: oldHide });
                  notify("Could not save supporter preference. Please try again.");
                });
              }} />
              <p className="pb-2.5 text-[11px] leading-relaxed text-zinc-500">{supporterHideBrand ? "No brand label is added to your exports." : "Adds one small “Printed at BrickLabelStudio.com” label with our logo after your last label. Supporters can turn it off in Account settings."}</p>
            </div>
          )}
        </div>
      </Field>
      <div className="mt-4">
      <Field label="Advanced Options">
        <div role="group" aria-label="Advanced Options" className="rounded-xl bg-zinc-50 px-3 py-0.5">
          <div className="py-0.5">
            <Toggle label="BrickLink QR Code" checked={showQr && !settings.centerArtwork} disabled={!!settings.centerArtwork || barcodeOnlyActive} onChange={(v) => setExtra({ showQr: v })} />
            {showQr && !settings.centerArtwork && !barcodeOnlyActive && (
              <div className="space-y-1.5 pb-2.5">
                <Seg<QrPlacement>
                  ariaLabel="QR Code Placement"
                  value={qrPlacement}
                  onChange={(v) => setExtra({ qrPlacement: v })}
                  options={[
                    { value: "left", label: "Left" },
                    { value: "center", label: "Center" },
                    { value: "right", label: "Right" },
                  ]}
                />
                {!isThermal && (
                  <ColorField
                    label="QR Code Color"
                    palette="qr"
                    value={qrColor}
                    onChange={(hex) => setInk("qrColor", hex)}
                    defaultValue={BORDER_DEFAULT}
                    note="Modules keep a white background. Light colors are hidden here because scanners need dark modules; stick to dark inks for reliable scans."
                  />
                )}
                <p className="text-[11px] leading-relaxed text-zinc-500">
                  Tiny or short labels may not scan reliably. Use 18 mm tape or wider, increase label length if needed, and test-scan an actual-size print.
                </p>
              </div>
            )}
          </div>
          <div className="border-t border-zinc-200/70 py-0.5">
            <Toggle label="Add Barcode" checked={(settings.showBarcode ?? false) && !settings.centerArtwork} disabled={settings.centerArtwork ?? false} onChange={(v) => set("showBarcode", v)} />
            {settings.showBarcode && !settings.centerArtwork && (
              <div role="group" aria-label="Barcode Options" className="mb-2 border-l-2 border-zinc-200 pl-3">
                <Toggle compact label="Barcode Only" checked={settings.barcodeOnly ?? false} onChange={(v) => set("barcodeOnly", v)} />
                {barcodeOnlyActive && (
                  <div className="space-y-2 pb-2">
                    <div className="grid grid-cols-2 gap-x-4">
                      <Toggle compact label="Include Part Name" checked={settings.barcodeShowTitle ?? true} onChange={(v) => set("barcodeShowTitle", v)} />
                      <Toggle compact label="Include Part Number" checked={settings.barcodeShowNumber ?? true} onChange={(v) => set("barcodeShowNumber", v)} />
                    </div>
                    <Field label="Text Placement">
                      <Seg ariaLabel="Barcode Text Placement" value={settings.barcodeTextPlacement ?? "below"} onChange={(v) => set("barcodeTextPlacement", v)} disabled={settings.barcodeShowTitle === false && settings.barcodeShowNumber === false} options={[{ value: "above", label: "Above Barcode" }, { value: "below", label: "Below Barcode" }]} />
                    </Field>
                    <Field label="Text Size">
                      <div className="flex items-center gap-3">
                        <input type="range" min={50} max={250} step={5} value={Math.round(barcodeTextScale(settings) * 100)} onChange={(e) => set("barcodeTextScale", Number(e.target.value) / 100)} disabled={settings.barcodeShowTitle === false && settings.barcodeShowNumber === false} aria-label="Barcode Text Size" aria-valuetext={`${Math.round(barcodeTextScale(settings) * 100)}%`} className="min-w-0 flex-1 accent-primary disabled:opacity-40" />
                        <span className="w-12 text-right text-xs tabular-nums text-zinc-600" aria-hidden="true">{Math.round(barcodeTextScale(settings) * 100)}%</span>
                      </div>
                    </Field>
                    <p className="text-[11px] leading-relaxed text-zinc-500">Part name and number share one line; artwork and QR codes are omitted. Standard label controls are disabled until Barcode Only is off.</p>
                  </div>
                )}
                <p className="pb-2.5 text-[11px] leading-relaxed text-zinc-500">Code 128 encodes each catalog part number, including letters and suffixes. Use longer labels and 18 mm tape or wider; test-scan an actual-size print. Uploaded artwork is unchanged.</p>
              </div>
            )}
          </div>
        </div>
      </Field>
      </div>
      </div>
      <div>
        <BackupControls settings={settings} queue={queue} member={!!account.member} onApplyDefaults={(s) => {
          setSettings(s);
          setEditing(null);
          setPreviewUid(null);
        }} onRestore={(backup) => {
          const ids = restoreCustomArtwork(backup.artwork);
          applySaved(backup.settings, backup.queue.map((item) => ({ ...item, partId: ids.get(item.partId) ?? item.partId })));
          setArtVersion((v) => v + 1);
          syncArtwork();
        }} />
        <div className="border-t border-zinc-200 pt-4">
        <button
          type="button"
          onClick={resetEverything}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-red-800 px-4 text-[14px] font-semibold text-white shadow-sm transition hover:bg-red-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2"
        >
          <RotateCcw className="h-4 w-4" /> Reset to Default
        </button>
        <p className="mt-1.5 text-center text-[11px] leading-relaxed text-zinc-500">
          Starts fresh like a first visit: signs out and clears labels, settings and uploads on this device.
        </p>
        <button
          type="button"
          onClick={() => setShowDonate(true)}
          className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-[14px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:ring-offset-2"
        >
          <HandCoins className="h-4 w-4" /> Support Brick Label Studio
        </button>
        </div>
      </div>
    </div>
  );

  const queueList =
    queue.length === 0 ? (
      <div className="flex flex-col items-center rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/60 px-6 py-8 text-center">
        <div className="h-16 w-20">
          <PartThumb id="3003" style={displaySettings.style} color={artworkColor} />
        </div>
        <p className="mt-2 text-[14px] font-semibold text-zinc-800">No Labels Yet</p>
        <p className="mt-1 text-[13px] text-zinc-500">Search and tap + next to any part to add its label. Customize them in the settings below.</p>
      </div>
    ) : (
      <ul className="space-y-2">
        {queue.map((item) => {
          const r = resolve(item);
          const part = PART_MAP.get(item.partId);
          const isEditing = editing === item.uid;
          const active = previewItem.uid === item.uid;
          return (
            <li
              key={item.uid}
              className={cn(
                "rounded-xl border bg-white p-2 transition",
                active ? "border-primary/40 ring-2 ring-primary/10" : "border-zinc-200",
              )}
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewUid(item.uid)}
                  className="min-w-0 flex-1 overflow-hidden rounded-md border border-zinc-200 shadow-[0_1px_2px_rgba(0,0,0,0.05)]"
                  aria-label={`Preview ${r.name} ${r.partId}`}
                >
                  <LabelSvg key={`${r.partId}-${catalogVersion}-${artVersion}`} r={r} settings={displaySettings} className="h-11 w-full" nested />
                </button>
                <div className="flex shrink-0 items-center rounded-lg bg-zinc-100">
                  <button
                    type="button"
                    onClick={() => (item.qty > 1 ? updateItem(item.uid, { qty: item.qty - 1 }) : removeItem(item.uid))}
                    className="flex h-7 w-7 items-center justify-center text-zinc-500 hover:text-zinc-900"
                    aria-label="Decrease Quantity"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-5 text-center text-[13px] font-semibold tabular-nums">{item.qty}</span>
                  <button
                    type="button"
                    onClick={() => updateItem(item.uid, { qty: Math.min(99, item.qty + 1) })}
                    className="flex h-7 w-7 items-center justify-center text-zinc-500 hover:text-zinc-900"
                    aria-label="Increase Quantity"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
                {!settings.centerArtwork && <button
                  type="button"
                  onClick={() => {
                    setEditing(isEditing ? null : item.uid);
                    setPreviewUid(item.uid);
                  }}
                  className={cn(
                    "flex h-7 w-7 shrink-0 items-center justify-center rounded-lg transition",
                    isEditing ? "bg-zinc-900 text-white" : "text-zinc-400 hover:bg-zinc-100 hover:text-zinc-800",
                  )}
                  aria-label="Edit Label Text"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>}
                <button
                  type="button"
                  onClick={() => removeItem(item.uid)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-red-50 hover:text-red-600"
                  aria-label="Remove Label"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {isEditing && !settings.centerArtwork && (
                <div className="mt-2 grid grid-cols-[1fr_110px] gap-2 border-t border-zinc-100 pt-2">
                  <label className="text-[11px] font-medium text-zinc-500">
                    Name
                    <input
                      value={r.name}
                      onChange={(e) => updateItem(item.uid, { name: e.target.value })}
                      className="mt-1 h-8 w-full rounded-lg border border-zinc-200 px-2 text-[13px] text-zinc-900 outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
                    />
                  </label>
                  <label className="text-[11px] font-medium text-zinc-500">
                    {isCustomId(item.partId) ? "Label Code" : "Part Number"}
                    <input
                      value={r.number}
                      onChange={(e) => updateItem(item.uid, { number: e.target.value })}
                      className="mt-1 h-8 w-full rounded-lg border border-zinc-200 px-2 font-mono text-[13px] text-zinc-900 outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
                    />
                  </label>
                  {(item.name !== undefined || item.number !== undefined) && (
                    <button
                      type="button"
                      onClick={() => updateItem(item.uid, { name: undefined, number: undefined })}
                      className="col-span-2 inline-flex items-center gap-1 justify-self-start text-[12px] font-medium text-zinc-500 hover:text-zinc-900"
                    >
                      <RotateCcw className="h-3 w-3" /> Reset to {part?.name ?? "Default"}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );

  const previewCard = (
    <>
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-[15px] font-semibold">Preview</h2>
        <span className="text-[12px] tabular-nums text-zinc-500">
          {previewSize.h} × {Number(previewLen.toFixed(3))} mm
        </span>
      </div>
      <div className="relative overflow-hidden rounded-2xl bg-primary px-4 py-4 lg:px-2.5 lg:py-5">
        <div className="relative mx-auto flex justify-center">
          <div className="w-full max-w-[260px] overflow-hidden rounded-[3px] bg-white shadow-[0_10px_30px_rgba(0,0,0,0.45)] ring-1 ring-white/20 sm:max-w-[340px] lg:max-w-full">
            <LabelSvg key={`${previewResolved.partId}-${catalogVersion}-${artVersion}`} r={previewResolved} settings={displaySettings} className="h-auto max-h-[30dvh] w-full" />
          </div>
        </div>
        <p className="relative mt-3 text-center text-[11.5px] text-white/90 lg:mt-3">
          {queue.length ? previewResolved.name : "Sample Label · Add Parts to Begin"} · {stock ? stock.name : `${settings.tape} mm Tape`}
        </p>
      </div>
    </>
  );

  const mobilePreviewCard = (
    <div className="rounded-2xl bg-primary px-3 pb-3 pt-2.5">
      <div className="relative overflow-hidden rounded-xl">
        <div className="relative flex justify-center">
          <div className="w-full overflow-hidden rounded-[3px] bg-white shadow-[0_6px_18px_rgba(0,0,0,0.45)] ring-1 ring-white/20">
            <LabelSvg key={`${previewResolved.partId}-${catalogVersion}-${artVersion}-m`} r={previewResolved} settings={displaySettings} className="h-auto max-h-[24dvh] w-full" />
          </div>
        </div>
      </div>
      <div className="mt-2.5 flex items-baseline justify-between gap-2 px-0.5">
        <h2 className="text-[13px] font-semibold text-white">Preview</h2>
        <span className="shrink-0 text-[11.5px] tabular-nums text-white/70">
          {previewSize.h} × {Number(previewLen.toFixed(3))} mm
        </span>
      </div>
      <p className="mt-0.5 truncate px-0.5 text-[11.5px] leading-snug text-white/90">
        {queue.length ? previewResolved.name : "Sample Label · Add Parts to Begin"} · {stock ? stock.name : `${settings.tape} mm Tape`}
      </p>
    </div>
  );

  const sidePanel = (
    <aside className="w-full lg:sticky lg:top-[128px] lg:h-[calc(100dvh-128px)] lg:w-[430px] lg:shrink-0 lg:border-l lg:border-zinc-200/80 lg:bg-white/70 lg:backdrop-blur-xl">
      <div className="flex h-full flex-col">
        {/* Preview — pinned above the scrolling queue/settings on desktop. */}
        <div className="hidden shrink-0 px-5 pb-3 pt-4 lg:block">{previewCard}</div>

        <div className="min-h-0 flex-1 space-y-6 px-0 pb-32 pt-4 lg:overflow-y-auto lg:px-5 lg:pb-6 lg:pt-2">
          {/* Labels */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">
                Labels to Print{" "}
                <span className="ml-1 rounded-full bg-zinc-100 px-2 py-0.5 text-[12px] font-medium text-zinc-500">
                  {totalLabels}
                </span>
              </h2>
              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQueue([]);
                    setEditing(null);
                  }}
                  className="text-[12px] font-medium text-zinc-500 hover:text-red-600"
                >
                  Clear All
                </button>
              )}
            </div>
            {queueList}
          </div>

          {/* Settings */}
          <div>{settingsPanel}</div>
        </div>

        <div className="hidden gap-2 border-t border-zinc-200/80 bg-white/80 px-5 py-3 backdrop-blur-xl lg:flex">
          <PreviewButton onClick={() => setShowPreview(true)} disabled={!queue.length} className="shrink-0" />
          <button
            type="button"
            onClick={exportPdf}
            disabled={!queue.length || busy}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-[14px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 disabled:opacity-40"
          >
            <Download className="h-4 w-4" /> {busy ? 'Preparing…' : `Export ${exportFormat}`}
            {totalLabels > 0 && <span className="font-normal">· {totalLabels}</span>}
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <>
      <div className="min-h-screen print:hidden">
        {/* Header */}
        <header className="sticky top-0 z-30 h-[88px] border-b border-zinc-200/80 bg-white/75 backdrop-blur-xl sm:h-[128px]">
          <div className="flex h-full items-center gap-3 px-4 sm:px-6">
            <h1 className="min-w-0 flex-1">
              <a href={HOME_URL} title="Brick Label Studio Home" className="block w-full max-w-[420px] rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60">
                {account.member?.admin ? (
                  <PageContentProvider page="header" admin>
                    <EditableImage
                      page="header"
                      k="logo"
                      src="/bls-header-logo-b-transparent.png"
                      alt="Brick Label Studio"
                      width={600}
                      height={150}
                      wrapperClassName="block"
                      className="h-auto max-h-[108px] w-full object-contain object-left"
                    />
                  </PageContentProvider>
                ) : (
                  <img
                    src="/bls-header-logo-b-transparent.png"
                    alt="Brick Label Studio"
                    width={600}
                    height={150}
                    className="h-auto max-h-[108px] w-full object-contain object-left"
                  />
                )}
              </a>
            </h1>
            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
              <a href={HOME_URL} aria-label="Home" title="Home" className={cn(HEADER_BTN, "hidden md:inline-flex")}>
                <House className="h-4 w-4" />
              </a>
              <button type="button" onClick={openAbout} aria-label="About" title="About This Project" aria-controls="catalog-area" className={cn(HEADER_BTN, "hidden md:inline-flex")}>
                <Info className="h-4 w-4" />
                <span className="hidden lg:inline">About</span>
              </button>
              {account.member && (
                <button type="button" onClick={openFavorites} aria-label="Favorites" aria-current={showFavorites ? "page" : undefined} title="Favorites" className={cn(HEADER_BTN, "hidden md:inline-flex", showFavorites && "ring-primary")}>
                  <Star className={cn("h-[18px] w-[18px]", showFavorites && "fill-current text-amber-500")} aria-hidden />
                </button>
              )}
              <button type="button" onClick={openShop} aria-label="Supplies" title="Supplies" aria-controls="catalog-area" className={cn(HEADER_BTN, "hidden md:inline-flex")}>
                <ShoppingBag className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => setShowStats(true)} aria-haspopup="dialog" aria-label="Stats" title="Stats" className={cn(HEADER_BTN, "hidden md:inline-flex")}>
                <BarChart3 className="h-4 w-4" />
              </button>
              <div className="relative md:hidden">
                <button type="button" onClick={() => setShowMenu((v) => !v)} aria-haspopup="menu" aria-expanded={showMenu} aria-label="Menu" className={HEADER_BTN}>
                  <Menu className="h-4 w-4" />
                </button>
                {showMenu && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowMenu(false)} aria-hidden />
                    <div role="menu" aria-label="Menu" className="fixed right-4 top-[76px] z-50 w-52 overflow-hidden rounded-xl bg-white py-1 shadow-xl ring-1 ring-black/10">
                      <a role="menuitem" href={HOME_URL} className={MENU_ITEM}><House className="h-4 w-4" /> Home</a>
                      <button role="menuitem" type="button" onClick={() => { setShowMenu(false); openAbout(); }} className={MENU_ITEM}><Info className="h-4 w-4" /> About</button>
                      {account.member && <button role="menuitem" type="button" onClick={() => { setShowMenu(false); openFavorites(); }} className={MENU_ITEM}><Star className="h-4 w-4" /> Favorites</button>}
                      <button role="menuitem" type="button" onClick={() => { setShowMenu(false); setShowStats(true); }} className={MENU_ITEM}><BarChart3 className="h-4 w-4" /> Stats</button>
                      <button role="menuitem" type="button" onClick={() => { setShowMenu(false); openShop(); }} className={MENU_ITEM}><ShoppingBag className="h-4 w-4" /> Shop</button>
                      <button role="menuitem" type="button" onClick={() => { setShowMenu(false); setShowTextSize(true); }} className={MENU_ITEM}><SettingsIcon className="h-4 w-4" /> Settings</button>
                      <button role="menuitem" type="button" onClick={() => { setShowMenu(false); setShowDonate(true); }} className={cn(MENU_ITEM, "text-primary")}><HandCoins className="h-4 w-4" /> Donate</button>
                      {account.member?.admin && <button role="menuitem" type="button" onClick={() => { setShowMenu(false); openAdmin(); }} className={MENU_ITEM}><Shield className="h-4 w-4" /> Admin</button>}
                    </div>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowDonate(true)}
                aria-haspopup="dialog"
                aria-label="Donate"
                title="Support Brick Label Studio"
                className={cn(HEADER_BTN, "hidden md:inline-flex bg-primary text-primary-foreground ring-primary shadow-sm hover:bg-primary hover:text-primary-foreground hover:brightness-110")}
              >
                <HandCoins className="h-4 w-4" />
                <span className="hidden sm:inline">Donate</span>
              </button>
              <button type="button" onClick={() => setShowTextSize(true)} aria-haspopup="dialog" aria-label="Interface & Accessibility Settings" title="Interface & Accessibility Settings" className={cn(HEADER_BTN, "hidden md:inline-flex")}>
                <SettingsIcon className="h-[18px] w-[18px]" />
              </button>
              {account.member?.admin && (
                <button type="button" onClick={() => openAdmin()} aria-label="Admin" title="Admin" className={cn(HEADER_BTN, "hidden md:inline-flex bg-red-600 text-white ring-red-600 shadow-sm hover:bg-red-700 hover:text-white")}>
                  <ShieldUser className="h-4 w-4" aria-hidden />
                </button>
              )}
              {account.enabled &&
                (account.member ? (
                  <button
                    type="button"
                    onClick={openAccount}
                    aria-label={`Account ${initials(account.member)}: ${account.member.email}`}
                    title={account.member.email}
                    className="rounded-full ring-offset-2 transition hover:ring-2 hover:ring-zinc-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    <AccountAvatar account={account} className="h-9 w-9 text-[13px]" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openAccount}
                    aria-label="Sign In"
                    className={HEADER_BTN}
                  >
                    <CircleUserRound className="h-[18px] w-[18px]" />
                    <span className="hidden sm:inline">Sign In</span>
                  </button>
                ))}
            </div>
          </div>
        </header>

        {/* Mobile tabs */}
        <div className="px-4 pt-3 sm:px-6 lg:hidden">
          <Seg
            value={mobileTab}
            onChange={(tab) => { setMobileTab(tab); if (tab === "catalog") setShowAbout(false); }}
            options={[
              { value: "catalog", label: "Parts Catalog" },
              { value: "labels", label: `Labels to Print${totalLabels ? ` (${totalLabels})` : ""}` },
            ]}
          />
        </div>

        {/* Mobile preview — pinned only on the Labels to Print tab, never over the catalog. */}
        {mobileTab === "labels" && (
          <div className="sticky top-[88px] z-20 border-b border-zinc-200/70 bg-background/90 px-4 pb-2.5 pt-3 backdrop-blur-xl sm:top-[128px] sm:px-6 lg:hidden">
            {mobilePreviewCard}
          </div>
        )}

        <div className="flex">
          <div id="catalog-area" role="region" ref={catalogAreaRef} tabIndex={-1} aria-label={showAbout ? "About This Project" : showShop ? "Shop" : showSets ? "Import a Set or List" : showFavorites ? "Favorites" : showAccount ? "Account" : "Parts Catalog"} className={cn("min-w-0 flex-1 px-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:px-6", (showAbout || showShop) && "bg-white", mobileTab !== "catalog" && "hidden lg:block")}>
            {showSets && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 py-5">
                  <h2 ref={setsHeadingRef} tabIndex={-1} className="rounded text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Import a Set or List</h2>
                  <button type="button" onClick={closeSets} className={HEADER_BTN}>Back to Label Studio</button>
                </div>
                {account.member ? (
                  catalogStatus === "ready" ? (
                    <Suspense fallback={<p role="status" className="py-10 text-sm text-zinc-600">Loading…</p>}>
                      <SetPartsReview onClose={closeSets} onAddItems={addSetParts} partsById={PART_MAP} style={displaySettings.style} drawingColor={artworkColor} />
                    </Suspense>
                  ) : (
                    <p role="status" className="py-10 text-sm text-zinc-600">Loading the full catalog…</p>
                  )
                ) : (
                  <div className="py-10">
                    <p className="text-sm text-zinc-600">Sign in to load a LEGO set's parts list.</p>
                    <button type="button" onClick={openAccount} className={cn(HEADER_BTN, "mt-4")}>Sign in</button>
                  </div>
                )}
              </>
            )}
            {showAbout && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 py-5">
                  <h2 ref={aboutHeadingRef} tabIndex={-1} className="rounded text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">About This Project</h2>
                  <button type="button" onClick={closeAbout} className={HEADER_BTN}>Back to Label Studio</button>
                </div>
                <Suspense fallback={<p role="status" className="py-10 text-sm text-zinc-600">Loading…</p>}>
                  <AboutPage embedded admin={!!account.member?.admin} />
                </Suspense>
              </>
            )}
            {showShop && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 py-5">
                  <h2 ref={shopHeadingRef} tabIndex={-1} className="rounded text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Supplies</h2>
                  <button type="button" onClick={closeShop} className={HEADER_BTN}>Back to Label Studio</button>
                </div>
                <Suspense fallback={<p role="status" className="py-10 text-sm text-zinc-600">Loading…</p>}>
                  <ShopPage embedded admin={!!account.member?.admin} />
                </Suspense>
              </>
            )}
            {showFavorites && account.member && (
              <section aria-labelledby="favorites-heading" className="pb-28">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 py-5">
                  <div>
                    <h2 id="favorites-heading" ref={favoritesHeadingRef} tabIndex={-1} className="rounded text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">Favorites</h2>
                    <p className="mt-0.5 text-[13px] text-zinc-500">
                      <span className="font-semibold text-zinc-800">{shownFavorites.length}</span>
                      {favQuery.trim() ? ` of ${favoriteParts.length}` : ""} part{shownFavorites.length === 1 ? "" : "s"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {shownFavorites.length > 0 && (
                      <button
                        type="button"
                        onClick={() => addMany(shownFavorites.map((p) => p.id))}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-primary px-3.5 py-2 text-[14px] font-semibold text-primary-foreground transition hover:brightness-110"
                      >
                        <Layers className="h-4 w-4" /> {favQuery.trim() ? "Add Shown" : "Add All"} to Labels ({shownFavorites.length})
                      </button>
                    )}
                    <button type="button" onClick={closeFavorites} className={HEADER_BTN}>Back to Label Studio</button>
                  </div>
                </div>
                {favoriteParts.length > 0 && (
                  <div className="mt-4">
                    <label htmlFor="favorites-search" className="sr-only">Search Favorites</label>
                    <input
                      id="favorites-search"
                      type="search"
                      value={favQuery}
                      onChange={(e) => setFavQuery(e.target.value)}
                      placeholder="Search favorites by name or number"
                      className="w-full rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-[14px] text-zinc-900 placeholder:text-zinc-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                    />
                  </div>
                )}
                {favoriteParts.length === 0 ? (
                  <div className="mt-5 rounded-2xl border border-dashed border-zinc-300 bg-white/60 p-10 text-center">
                    <p className="font-medium text-zinc-800">No favorites yet.</p>
                    <p className="mt-1 text-sm text-zinc-500">Tap the star on a part in the catalog to keep it here.</p>
                  </div>
                ) : shownFavorites.length === 0 ? (
                  <div className="mt-5 rounded-2xl border border-dashed border-zinc-300 bg-white/60 p-10 text-center">
                    <p className="font-medium text-zinc-800">No favorites match &ldquo;{favQuery.trim()}&rdquo;.</p>
                  </div>
                ) : (
                  <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
                    {shownFavorites.map((p) => (
                      <PartCard
                        key={p.id}
                        id={p.id}
                        name={p.name}
                        qty={qtyById.get(p.id) ?? 0}
                        hasDrawing={drawingAvailable(p.id)}
                        member={!!account.member}
                        admin={!!account.member?.admin}
                        starred={parts.isFavorite(p.id)}
                        thumb={<PartThumb key={`${p.id}-${catalogVersion}-${artVersion}`} id={p.id} style={displaySettings.style} color={artworkColor} />}
                        onAdd={addPart}
                        onEdit={openAdmin}
                        onToggleStar={parts.toggleStar}
                        onUploadOwn={startOwnUpload}
                      />
                    ))}
                  </div>
                )}
              </section>
            )}
            {showAccount && (
              <Suspense fallback={<p role="status" className="py-10 text-sm text-zinc-600">Loading…</p>}>
                <AccountPage
                  account={account}
                  settings={settings}
                  queue={queue}
                  onOpenSet={applySaved}
                  notify={notify}
                  onClose={closeAccount}
                  headingRef={accountHeadingRef}
                />
              </Suspense>
            )}
            {adminPart !== null && account.member?.admin && (
              <Suspense fallback={null}>
                <AdminPanel initialPartId={adminPart || undefined} onClose={() => pageReload()} />
              </Suspense>
            )}
            <div hidden={showAbout || showShop || showSets || showFavorites || showAccount || adminPart !== null}>{catalog}</div>
          </div>
          <div className={cn("w-full px-4 sm:px-6 lg:w-auto lg:px-0", mobileTab !== "labels" && "hidden lg:block")}>
            {sidePanel}
          </div>
        </div>

        {/* Mobile action bar */}
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-200/80 bg-white/85 px-4 py-3 backdrop-blur-xl lg:hidden">
          <div className="mx-auto flex max-w-xl items-center gap-2">
            {mobileTab === "catalog" ? (
              <button
                type="button"
                onClick={() => setMobileTab("labels")}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-zinc-900 text-[14px] font-semibold text-white"
              >
                <Check className="h-4 w-4" /> Review {totalLabels} Label{totalLabels === 1 ? "" : "s"}
              </button>
            ) : (
              <>
                <PreviewButton onClick={() => setShowPreview(true)} disabled={!queue.length} className="h-11 shrink-0 px-3" />
                <button
                  type="button"
                  onClick={exportPdf}
                  disabled={!queue.length || busy}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-primary text-[14px] font-semibold text-primary-foreground disabled:opacity-40"
                >
                  <Download className="h-4 w-4" /> {busy ? 'Preparing…' : `Export ${exportFormat}`}
                </button>
              </>
            )}
          </div>
        </div>

        {/* Toast */}
        <div
          aria-live="polite"
          className={cn(
            "pointer-events-none fixed bottom-24 left-1/2 z-40 -translate-x-1/2 rounded-full bg-zinc-900/90 px-4 py-2 text-[13px] font-medium text-white shadow-lg backdrop-blur transition-all lg:bottom-8 lg:left-[calc(50%-215px)]",
            flash ? "translate-y-0 opacity-100" : "translate-y-2 opacity-0",
          )}
        >
          {flash}
        </div>
        <a ref={downloadRef} href={download?.url} download={download?.name} className="hidden" aria-hidden tabIndex={-1}>
          Download labels
        </a>
      </div>
      <PrintPreviewModal
        open={showPreview}
        onClose={() => setShowPreview(false)}
        settings={exportSettings}
        queue={queue}
        totalLabels={totalLabels}
      />
      <ThanksDialog open={showThanks} onClose={closeThanks} />
      <DonateDialog open={showDonate} onClose={closeDonate} />
      <TextSizeDialog open={showTextSize} onClose={closeTextSize} value={accessScale} onChange={setAccessScale} ink={uiInk} onInkChange={setUiInk} />
      <StatsDialog open={showStats} onClose={closeStats} admin={!!account.member?.admin} />
      <input
        ref={ownUploadRef}
        type="file"
        accept={SUBMISSION_IMAGE_TYPES.join(",")}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => ownUploadPicked(e.target.files?.[0])}
        data-testid="own-artwork-upload-input"
      />
    </>
  );
}
