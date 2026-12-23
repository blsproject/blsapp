import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AlertCircle,
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  GitMerge,
  History,
  ImageOff,
  ImagePlus,
  Inbox,
  Link,
  LogOut,
  Loader2,
  Mail,
  Package,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Tags,
  ToggleRight,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { currentMember, initials } from "@/lib/account";
import { curatedPreview } from "@/lib/artwork-catalog";
import { forgetPreview, loadPreview, previewState, subscribePreviews } from "@/lib/adminPreview";
import { DEFAULT_SETTINGS, shapesPrims } from "@/lib/label";
import { PrimsSvg } from "@/components/PrimsSvg";
import {
  ARTWORK_MAX_BYTES,
  ARTWORK_TYPES,
  LDRAW_CADENCES,
  approveSubmissionNew,
  bulkUpdateParts,
  createPart,
  deleteUser,
  editSubmission,
  getArtworkSync,
  getBrandLabelChoice,
  getLdrawStatus,
  getSubmissionLimits,
  listAudit,
  listLdrawCandidates,
  listSubmissions,
  mergeSubmission,
  pullLdrawParts,
  rejectSubmission,
  revertAudit,
  listCategories,
  listMissingArtwork,
  listParts,
  listUsers,
  rerenderPart,
  resendUserVerification,
  revokeUserSessions,
  setArtworkLimits,
  setArtworkSync,
  setBrandLabelChoice,
  setLdrawSettings,
  setSubmissionLimits,
  setUserSuspension,
  startLdrawScan,
  updateCategory,
  updatePart,
  updateUserAccount,
  updateUserTier,
  uploadArtwork,
  validateArtwork,
  type AdminAuditEvent,
  type LdrawCadence,
  type LdrawCandidate,
  type MissingArtworkPart,
  type AdminCategory,
  type AdminPart,
  type AdminUser,
  type BulkPartAction,
  type PartFilter,
  type PartSubmission,
  type SubmissionFilter,
  type SubmissionLimits,
  type Tier,
} from "@/lib/admin";

const PAGE_SIZE = 40;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type Tab = "members" | "catalog" | "submissions" | "ldraw" | "categories" | "features" | "activity";
const TABS: { id: Tab; label: string; icon: LucideIcon }[] = [
  { id: "members", label: "Members", icon: Users },
  { id: "catalog", label: "Catalog", icon: Package },
  { id: "submissions", label: "Submissions", icon: Inbox },
  { id: "ldraw", label: "LDraw", icon: Download },
  { id: "categories", label: "Categories", icon: Tags },
  { id: "features", label: "Features", icon: ToggleRight },
  { id: "activity", label: "Activity", icon: History },
];

/** The storage plan the bucket lives in; shown as context for the usage figure. */
const STORAGE_PLAN_BYTES = 10_000_000_000;

const TIER_OPTIONS: { value: Tier; label: string }[] = [
  { value: "free", label: "Free" },
  { value: "supporter", label: "Supporter" },
];

type Notice = { kind: "status" | "error"; text: string } | null;
type Run =
  /** Runs a mutation: locks all mutation controls while in flight. `success` shows a fixed message; pass null to report the outcome yourself via the promise result. */
  (key: string, fn: () => Promise<unknown>, success?: string | null) => Promise<boolean>;

const btnBase =
  "inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] font-semibold transition focus-visible:outline-none focus-visible:ring-4 disabled:cursor-not-allowed disabled:opacity-40";
const btnPrimary = `${btnBase} bg-primary text-primary-foreground shadow-sm hover:brightness-110 focus-visible:ring-primary/30`;
const btnSecondary = `${btnBase} bg-white text-zinc-800 ring-1 ring-zinc-200 hover:bg-zinc-50 focus-visible:ring-primary/20`;
const btnDanger = `${btnBase} bg-red-600 text-white shadow-sm hover:bg-red-700 focus-visible:ring-red-300`;
const btnGhostDanger = `${btnBase} text-red-700 ring-1 ring-red-200 hover:bg-red-50 focus-visible:ring-red-200`;
const btnRevert =
  "inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] font-semibold text-zinc-800 ring-1 ring-zinc-200 transition hover:bg-zinc-50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-40";
const fieldClass =
  "h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-[14px] outline-none transition placeholder:text-zinc-400 focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:opacity-50";

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateFormat.format(d);
}

/** Loads on mount and whenever `deps` change; keeps the previous data visible while reloading. */
function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [version, setVersion] = useState(0);
  const requestKey = JSON.stringify([...deps, version]);
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({
    key: null,
    data: null,
    error: null,
  });
  useEffect(() => {
    let active = true;
    load().then(
      (data) => {
        if (active) setState({ key: requestKey, data, error: null });
      },
      (e: unknown) => {
        if (active) setState((s) => ({ key: requestKey, data: s.data, error: messageOf(e) }));
      },
    );
    return () => {
      active = false;
    };
    // `load` is intentionally excluded; `requestKey` encodes the values it depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);
  const loading = state.key !== requestKey;
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return {
    data: state.data,
    error: loading ? null : state.error,
    loading,
    reload,
  };
}

/** Search box whose query settles 300 ms after typing and resets pagination to page 1. */
function useSearch(initial: string) {
  const [draft, setDraft] = useState(initial);
  const [query, setQuery] = useState(initial.trim());
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = window.setTimeout(() => {
      setQuery(draft.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(t);
  }, [draft]);
  return { draft, setDraft, query, page, setPage };
}

function clientPage<T>(items: T[], page: number): T[] {
  return items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
}

export function AdminPanel({ onClose, initialPartId }: { onClose: () => void; initialPartId?: string }) {
  const [tab, setTab] = useState<Tab>(initialPartId ? "catalog" : "members");
  const [notice, setNotice] = useState<Notice>(null);
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const uid = useId();

  const run: Run = async (key, fn, success) => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(key);
    setNotice(null);
    try {
      const result = await fn();
      if (typeof success === "string") setNotice({ kind: "status", text: success });
      else if (success === null && typeof result === "string" && result) setNotice({ kind: "status", text: result });
      return true;
    } catch (e) {
      setNotice({ kind: "error", text: messageOf(e) });
      return false;
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  const selectTab = (next: Tab, focus = false) => {
    setTab(next);
    setNotice(null);
    if (focus) document.getElementById(`${uid}-tab-${next}`)?.focus();
  };

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = TABS.findIndex((t) => t.id === tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") next = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TABS.length - 1;
    if (next < 0) return;
    e.preventDefault();
    selectTab(TABS[next].id, true);
  };

  return (
    <div className="flex min-h-dvh flex-col bg-zinc-50 text-zinc-900 antialiased">
      <header className="sticky top-0 z-20 border-b border-zinc-200/80 bg-white/80 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 pt-3 sm:px-6">
          <button type="button" onClick={onClose} className={btnSecondary}>
            <ArrowLeft aria-hidden className="h-4 w-4" />
            Back to catalog
          </button>
          <h1 className="flex-1 text-[16px] font-semibold tracking-tight">Admin</h1>
        </div>
        <div className="mx-auto max-w-6xl px-4 sm:px-6">
          <div
            role="tablist"
            aria-label="Admin sections"
            onKeyDown={onTabKey}
            className="-mb-px flex gap-1 overflow-x-auto"
          >
            {TABS.map(({ id, label, icon: Icon }) => {
              const selected = tab === id;
              return (
                <button
                  key={id}
                  id={`${uid}-tab-${id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${uid}-panel`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => selectTab(id)}
                  className={`flex items-center gap-2 border-b-2 px-3 py-2.5 text-[13.5px] font-medium transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 ${
                    selected
                      ? "border-primary text-primary"
                      : "border-transparent text-zinc-500 hover:text-zinc-800"
                  }`}
                >
                  <Icon aria-hidden className="h-4 w-4" />
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        <NoticeBar notice={notice} onDismiss={() => setNotice(null)} />
        <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`}>
          {tab === "members" && <MembersTab run={run} pending={pending} />}
          {tab === "catalog" && <CatalogTab run={run} pending={pending} initialPartId={initialPartId} />}
          {tab === "submissions" && <SubmissionsTab run={run} pending={pending} />}
          {tab === "ldraw" && <LdrawTab run={run} pending={pending} />}
          {tab === "categories" && <CategoriesTab run={run} pending={pending} />}
          {tab === "features" && <FeaturesTab run={run} pending={pending} />}
          {tab === "activity" && <ActivityTab />}
        </div>
      </main>
    </div>
  );
}

/* ----------------------------------------------------------------- shared */

function NoticeBar({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  if (!notice) return null;
  const isError = notice.kind === "error";
  return (
    <div
      role={isError ? "alert" : "status"}
      className={`mb-5 flex items-start gap-2.5 rounded-xl px-3.5 py-2.5 text-[13px] ring-1 ${
        isError ? "bg-red-50 text-red-700 ring-red-200/70" : "bg-emerald-50 text-emerald-800 ring-emerald-200/70"
      }`}
    >
      {isError ? (
        <AlertCircle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      ) : (
        <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      )}
      <span className="flex-1 leading-snug">{notice.text}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss message"
        className="-m-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-md opacity-70 transition hover:opacity-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-current/20"
      >
        <X aria-hidden className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

function Toolbar({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
      <h2 id={id} className="text-[20px] font-bold tracking-tight">
        {title}
      </h2>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end">{children}</div>
    </div>
  );
}

function SearchField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <label className="relative block w-full sm:w-72">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-lg border border-zinc-200 bg-white pl-9 pr-3 text-[14px] outline-none transition placeholder:text-zinc-400 focus:border-primary focus:ring-4 focus:ring-primary/15"
      />
    </label>
  );
}

function Card({ children, labelledBy }: { children: ReactNode; labelledBy: string }) {
  return (
    <section
      aria-labelledby={labelledBy}
      className="overflow-hidden rounded-2xl bg-white ring-1 ring-zinc-200/80 shadow-sm"
    >
      {children}
    </section>
  );
}

function ListStatus({
  loading,
  error,
  label,
  onRetry,
}: {
  loading: boolean;
  error: string | null;
  label: string;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div role="alert" className="flex items-center gap-3 px-4 py-4 text-[13px] text-red-700">
        <AlertCircle aria-hidden className="h-4 w-4 shrink-0" />
        <span className="flex-1">{error}</span>
        <button type="button" onClick={onRetry} className="font-semibold text-primary hover:underline">
          Try again
        </button>
      </div>
    );
  }
  if (loading) {
    return (
      <div role="status" className="flex items-center gap-2 px-4 py-4 text-[13px] text-zinc-500">
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        Loading {label}…
      </div>
    );
  }
  return null;
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-10 text-center text-[13px] text-zinc-500">{children}</p>;
}

function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-600 transition hover:bg-zinc-100 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 disabled:opacity-35 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

function Pager({
  page,
  total,
  onPage,
  disabled,
}: {
  page: number;
  total: number;
  onPage: (p: number) => void;
  disabled?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-3 border-t border-zinc-100 px-4 py-2 text-[12.5px] text-zinc-500"
    >
      <span aria-live="polite">
        Page {page} of {pages} · {total} total
      </span>
      <div className="flex items-center gap-1">
        <IconButton label="Previous page" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden className="h-4 w-4" />
        </IconButton>
        <IconButton label="Next page" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}>
          <ChevronRight aria-hidden className="h-4 w-4" />
        </IconButton>
      </div>
    </nav>
  );
}

const BADGE_TONES = {
  neutral: "bg-zinc-100 text-zinc-600",
  primary: "bg-primary/10 text-primary",
  warn: "bg-amber-50 text-amber-800",
  danger: "bg-red-50 text-red-700",
} as const;

function Badge({ tone = "neutral", children }: { tone?: keyof typeof BADGE_TONES; children: ReactNode }) {
  return <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${BADGE_TONES[tone]}`}>{children}</span>;
}

function Spinner() {
  return <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />;
}

/* ---------------------------------------------------------------- members */

function MembersTab({ run, pending }: { run: Run; pending: string | null }) {
  const search = useSearch("");
  const users = useAsync(() => listUsers(search.query, search.page), [search.query, search.page]);
  const me = useAsync(() => currentMember(), []);
  const [managed, setManaged] = useState<AdminUser | null>(null);
  const [dialogNotice, setDialogNotice] = useState<Notice>(null);
  const mutate = (key: string, fn: () => Promise<unknown>, success: string) =>
    run(
      key,
      async () => {
        await fn();
        users.reload();
      },
      success,
    );

  const items = users.data?.users ?? [];
  const total = users.data?.total ?? 0;
  // Undefined while the signed-in member is unknown; account actions stay locked until it resolves.
  const selfId = me.data?.id;
  // Prefer the freshest row from the list; keep the snapshot if the member drops out of the current page.
  const live = managed ? (items.find((u) => u.id === managed.id) ?? managed) : null;

  const openManage = (user: AdminUser) => {
    setDialogNotice(null);
    setManaged(user);
  };
  const closeManage = () => {
    const id = managed?.id;
    setManaged(null);
    setDialogNotice(null);
    if (id) window.setTimeout(() => document.getElementById(`manage-${id}`)?.focus(), 0);
  };

  /** Runs a member-management action. Results go to the page notice (`toPage`) or stay inside the open dialog. */
  const act: Act = async (key, fn, success, toPage = false) => {
    let failure: string | null = null;
    setDialogNotice(null);
    const ok = await run(
      key,
      async () => {
        try {
          await fn();
        } catch (e) {
          failure = messageOf(e);
          throw e;
        }
        users.reload();
      },
      toPage ? success : undefined,
    );
    if (!toPage) {
      setDialogNotice(
        ok
          ? { kind: "status", text: success }
          : { kind: "error", text: failure ?? "Another change is still in progress." },
      );
    }
    return ok;
  };

  return (
    <>
      <Toolbar id="admin-members-heading" title="Members">
        <SearchField label="Search members" value={search.draft} onChange={search.setDraft} />
      </Toolbar>
      <Card labelledBy="admin-members-heading">
        <ListStatus loading={users.loading} error={users.error} label="members" onRetry={users.reload} />
        {!users.loading && !users.error && items.length === 0 && <Empty>No members match this search.</Empty>}
        {items.length > 0 && (
          <ul className="divide-y divide-zinc-100" aria-label="Members">
            {items.map((u) => (
              <MemberRow
                key={u.id}
                user={u}
                busy={pending !== null}
                pendingKey={pending}
                mutate={mutate}
                onManage={openManage}
              />
            ))}
          </ul>
        )}
        <Pager page={search.page} total={total} onPage={search.setPage} disabled={users.loading} />
      </Card>
      {live && (
        <ManageMember
          key={live.id}
          user={live}
          selfId={selfId}
          busy={pending !== null}
          pendingKey={pending}
          notice={dialogNotice}
          act={act}
          onDismissNotice={() => setDialogNotice(null)}
          onClose={closeManage}
        />
      )}
    </>
  );
}

type Act = (key: string, fn: () => Promise<unknown>, success: string, toPage?: boolean) => Promise<boolean>;

function MemberRow({
  user,
  busy,
  pendingKey,
  mutate,
  onManage,
}: {
  user: AdminUser;
  busy: boolean;
  pendingKey: string | null;
  mutate: (key: string, fn: () => Promise<unknown>, success: string) => Promise<boolean>;
  onManage: (user: AdminUser) => void;
}) {
  const selectId = useId();
  const name = user.name.trim() || user.email;
  const key = `tier:${user.id}`;
  const rowBusy = pendingKey === key;

  const changeTier = (next: Tier) => {
    if (next === user.tier) return;
    const label = TIER_OPTIONS.find((o) => o.value === next)?.label ?? next;
    void mutate(key, () => updateUserTier(user.id, next), `${name} is now ${label}.`);
  };

  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span
        aria-hidden
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[12px] font-semibold text-zinc-600"
      >
        {initials(user)}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-[14px] font-semibold">
          <span className="truncate">{name}</span>
          {user.admin && <Badge tone="primary">Admin</Badge>}
          {user.suspended && <Badge tone="warn">Suspended</Badge>}
        </p>
        <p className="truncate text-[12.5px] text-zinc-500">
          {user.email}
          {!user.emailVerified && <span className="text-amber-700"> · Email not verified</span>}
        </p>
        <p className="text-[12px] text-zinc-400">
          Joined {formatDate(user.createdAt)} · Last sign-in {formatDate(user.lastSignInAt)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor={selectId} className="sr-only">
          Membership tier for {user.email}
        </label>
        <select
          id={selectId}
          value={user.tier}
          disabled={busy}
          onChange={(e) => changeTier(e.target.value as Tier)}
          className="h-9 rounded-lg border border-zinc-200 bg-white pl-3 pr-8 text-[13px] font-medium outline-none transition focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:opacity-50"
        >
          {TIER_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="flex h-4 w-4 items-center justify-center text-zinc-500" aria-hidden={!rowBusy}>
          {rowBusy && <Spinner />}
        </span>
        <button
          id={`manage-${user.id}`}
          type="button"
          aria-label={`Manage ${user.email}`}
          onClick={() => onManage(user)}
          className={btnSecondary}
        >
          Manage
        </button>
      </div>
    </li>
  );
}

/** Manage Member dialog. Mounted with `key={user.id}` so drafts and confirmations reset when switching targets. */
function ManageMember({
  user,
  selfId,
  busy,
  pendingKey,
  notice,
  act,
  onDismissNotice,
  onClose,
}: {
  user: AdminUser;
  selfId: string | undefined;
  busy: boolean;
  pendingKey: string | null;
  notice: Notice;
  act: Act;
  onDismissNotice: () => void;
  onClose: () => void;
}) {
  const uid = useId();
  const panelRef = useRef<HTMLElement>(null);
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [confirmEmail, setConfirmEmail] = useState("");

  const displayName = user.name.trim() || user.email;
  const suspended = user.suspended ?? false;
  const isSelf = selfId !== undefined && user.id === selfId;
  // Admin, self, and unknown-self targets: account edits, suspension, revoke, and delete are unavailable.
  const locked = user.admin || selfId === undefined || isSelf;
  const lockReason = isSelf
    ? "This is your own account. It can’t be edited, suspended, or deleted from this console."
    : user.admin
      ? "Admin accounts can’t be edited, suspended, or deleted from this console. Resending verification is still available."
      : "Account changes are unavailable until your session is confirmed.";

  const nameTrim = name.trim();
  const emailTrim = email.trim();
  const emailChanging = emailTrim.toLowerCase() !== user.email.toLowerCase();
  const accountValid =
    nameTrim !== "" && nameTrim.length <= 120 && emailTrim.length <= 254 && EMAIL_PATTERN.test(emailTrim);
  const accountDirty = nameTrim !== user.name || emailChanging;
  const canSave = !busy && !locked && accountValid && accountDirty;
  const canDelete = !busy && !locked && confirmEmail === user.email;

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  // Window-level so Escape still works after a busy button disables and drops focus.
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
      if (e.key === "Tab" && panelRef.current) {
        const panel = panelRef.current;
        const controls = Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')).filter(el => el.getClientRects().length > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first) { e.preventDefault(); panel.focus(); }
        else if (e.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement) || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);

  const saveAccount = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!canSave) return;
    void act(
      `account:${user.id}`,
      () => updateUserAccount(user.id, { name: nameTrim, email: emailTrim }),
      `Saved details for ${nameTrim}.`,
    );
  };

  const changeTier = (next: Tier) => {
    if (next === user.tier) return;
    const label = TIER_OPTIONS.find((o) => o.value === next)?.label ?? next;
    void act(`tier:${user.id}`, () => updateUserTier(user.id, next), `${displayName} is now ${label}.`);
  };

  const remove = async () => {
    if (!canDelete) return;
    // Deletion reports to the page after the dialog closes, so the outcome stays visible.
    const ok = await act(
      `delete:${user.id}`,
      () => deleteUser(user.id, confirmEmail),
      `${user.email} was permanently deleted.`,
      true,
    );
    if (ok) onClose();
  };

  const isPending = (key: string) => pendingKey === key;

  return (
    <div
      className="fixed inset-0 z-40 flex items-end justify-center bg-zinc-900/40 backdrop-blur-[2px] sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${uid}-title`}
        className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl ring-1 ring-zinc-200/80 focus:outline-none sm:rounded-2xl"
      >
        <header className="flex items-start gap-3 border-b border-zinc-100 px-5 py-4">
          <span
            aria-hidden
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[13px] font-semibold text-zinc-600"
          >
            {initials(user)}
          </span>
          <div className="min-w-0 flex-1">
            <h2 id={`${uid}-title`} className="truncate text-[16px] font-bold tracking-tight">
              Manage {displayName}
            </h2>
            <p className="truncate text-[12.5px] text-zinc-500">{user.email}</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {user.admin && <Badge tone="primary">Admin</Badge>}
              {suspended && <Badge tone="warn">Suspended</Badge>}
              {!user.emailVerified && <Badge tone="warn">Email not verified</Badge>}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label="Close member details"
            className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-800 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 disabled:opacity-40"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <NoticeBar notice={notice} onDismiss={onDismissNotice} />

          {locked && (
            <p className="rounded-xl bg-amber-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-amber-900 ring-1 ring-amber-200/70">
              {lockReason}
            </p>
          )}

          <section aria-labelledby={`${uid}-usage`}>
            <h3 id={`${uid}-usage`} className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-zinc-500">
              Usage
            </h3>
            <dl className="grid grid-cols-3 gap-2">
              <UsageStat label="Labels Exported" value={(user.labelsExported ?? 0).toLocaleString()} />
              <UsageStat label="Export Count" value={(user.exportCount ?? 0).toLocaleString()} />
              <UsageStat label="Last Export" value={formatDate(user.lastExportAt ?? null)} />
            </dl>
            <p className="mt-2 text-[12px] leading-relaxed text-zinc-500">
              Client-reported since usage tracking began. These count exports, not physical prints.
            </p>
          </section>

          <form aria-labelledby={`${uid}-account`} onSubmit={saveAccount} className="space-y-3">
            <h3 id={`${uid}-account`} className="text-[12px] font-semibold uppercase tracking-wide text-zinc-500">
              Account
            </h3>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[12.5px] font-medium text-zinc-600">Name</span>
                <input
                  type="text"
                  value={name}
                  maxLength={120}
                  disabled={busy || locked}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  aria-invalid={nameTrim === ""}
                  className={fieldClass}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[12.5px] font-medium text-zinc-600">Email</span>
                <input
                  type="email"
                  value={email}
                  maxLength={254}
                  disabled={busy || locked}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="off"
                  aria-describedby={`${uid}-email-hint`}
                  aria-invalid={emailTrim !== "" && !EMAIL_PATTERN.test(emailTrim)}
                  className={fieldClass}
                />
              </label>
            </div>
            <p id={`${uid}-email-hint`} className="text-[12px] leading-relaxed text-zinc-500">
              {emailChanging
                ? "A changed email is marked unverified. Resend verification so the member can confirm it."
                : "Changing the email marks it unverified."}
            </p>
            <div className="flex justify-end">
              <button type="submit" disabled={!canSave} className={btnPrimary}>
                {isPending(`account:${user.id}`) && <Spinner />}
                Save account
              </button>
            </div>
          </form>

          <section aria-labelledby={`${uid}-tier`} className="space-y-2">
            <h3 id={`${uid}-tier`} className="text-[12px] font-semibold uppercase tracking-wide text-zinc-500">
              Membership
            </h3>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor={`${uid}-tier-select`} className="text-[13.5px] font-medium">
                Tier
              </label>
              <select
                id={`${uid}-tier-select`}
                value={user.tier}
                disabled={busy}
                onChange={(e) => changeTier(e.target.value as Tier)}
                className="h-9 rounded-lg border border-zinc-200 bg-white pl-3 pr-8 text-[13px] font-medium outline-none transition focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:opacity-50"
              >
                {TIER_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
          </section>

          <section aria-labelledby={`${uid}-access`} className="space-y-3">
            <h3 id={`${uid}-access`} className="text-[12px] font-semibold uppercase tracking-wide text-zinc-500">
              Access
            </h3>
            <div className="flex flex-col gap-2">
              <ActionRow title="Resend verification email" detail={`Sends a new verification code to ${user.email}.`}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      `verify:${user.id}`,
                      () => resendUserVerification(user.id),
                      `Verification email sent to ${user.email}.`,
                    )
                  }
                  className={btnSecondary}
                >
                  <Mail aria-hidden className="h-4 w-4" />
                  Resend
                </button>
              </ActionRow>
              <ActionRow
                title="Sign out everywhere"
                detail="Ends every active session for this member. They can sign in again afterward."
              >
                <button
                  type="button"
                  disabled={busy || locked}
                  onClick={() =>
                    void act(
                      `revoke:${user.id}`,
                      () => revokeUserSessions(user.id),
                      `Signed ${displayName} out of every session.`,
                    )
                  }
                  className={btnSecondary}
                >
                  <LogOut aria-hidden className="h-4 w-4" />
                  Revoke sessions
                </button>
              </ActionRow>
              <ActionRow
                title={suspended ? "Access suspended" : "Suspend access"}
                detail={
                  suspended
                    ? "This member is blocked from their account. Restoring is reversible."
                    : "Blocks this member from their account until access is restored. Reversible."
                }
              >
                <button
                  type="button"
                  disabled={busy || locked}
                  onClick={() =>
                    void act(
                      `suspend:${user.id}`,
                      () => setUserSuspension(user.id, !suspended),
                      suspended ? `${displayName} is restored.` : `${displayName} is suspended.`,
                    )
                  }
                  className={btnSecondary}
                >
                  {suspended ? <Play aria-hidden className="h-4 w-4" /> : <Pause aria-hidden className="h-4 w-4" />}
                  {suspended ? "Restore access" : "Suspend"}
                </button>
              </ActionRow>
            </div>
          </section>

          {!locked && (
            <section
              aria-labelledby={`${uid}-danger`}
              aria-describedby={`${uid}-danger-body`}
              className="space-y-3 rounded-xl p-4 ring-1 ring-red-200/80"
            >
              <h3 id={`${uid}-danger`} className="text-[13.5px] font-semibold text-red-700">
                Delete account
              </h3>
              <p id={`${uid}-danger-body`} className="text-[12.5px] leading-relaxed text-zinc-600">
                Permanently removes this sign-in account, all saved label sets, saved workspace state, and usage
                history. This cannot be undone.
              </p>
              <label className="block">
                <span className="mb-1 block text-[12.5px] font-medium text-zinc-600">
                  Type <span className="font-mono text-zinc-900">{user.email}</span> to confirm
                </span>
                <input
                  type="text"
                  value={confirmEmail}
                  disabled={busy}
                  onChange={(e) => setConfirmEmail(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  className={fieldClass}
                />
              </label>
              <div className="flex justify-end">
                <button type="button" disabled={!canDelete} onClick={() => void remove()} className={btnDanger}>
                  {isPending(`delete:${user.id}`) ? <Spinner /> : <Trash2 aria-hidden className="h-4 w-4" />}
                  Delete permanently
                </button>
              </div>
            </section>
          )}
        </div>
      </section>
    </div>
  );
}

function UsageStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-zinc-50 px-3 py-2.5 ring-1 ring-zinc-200/60">
      <dt className="text-[11.5px] font-medium text-zinc-500">{label}</dt>
      <dd className="mt-0.5 truncate text-[15px] font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function ActionRow({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-1 py-1">
      <div className="min-w-0 flex-1">
        <p className="text-[13.5px] font-medium">{title}</p>
        <p className="text-[12px] leading-relaxed text-zinc-500">{detail}</p>
      </div>
      {children}
    </div>
  );
}

/* ---------------------------------------------------------------- catalog */

type Mutate = (key: string, fn: () => Promise<unknown>, success: string | null) => Promise<boolean>;

function CatalogTab({
  run,
  pending,
  initialPartId,
}: {
  run: Run;
  pending: string | null;
  initialPartId?: string;
}) {
  const search = useSearch(initialPartId ?? "");
  const [category, setCategory] = useState("");
  const [filter, setFilter] = useState<PartFilter>("all");
  const parts = useAsync(
    () => listParts(search.query, search.page, category, filter),
    [search.query, search.page, category, filter],
  );
  const categories = useAsync(() => listCategories(), []);
  const missing = useAsync(() => listMissingArtwork(), []);
  const [selectedId, setSelectedId] = useState<string | null>(initialPartId ?? null);
  const [snapshot, setSnapshot] = useState<AdminPart | null>(null);
  const [creating, setCreating] = useState(false);
  // Checked parts persist across pages and filters; ids that a reload no longer
  // lists (deleted elsewhere, renamed, filtered out) stay checked until used.
  const [checked, setChecked] = useState<Set<string>>(() => new Set());

  const mutate: Mutate = (key, fn, success) =>
    run(
      key,
      async () => {
        await fn();
        parts.reload();
        missing.reload();
      },
      success,
    );

  const items = parts.data?.parts ?? [];
  // Prefer the freshest copy from the list; fall back to the snapshot when the
  // part is outside the current search results (e.g. just created or filtered out).
  const selected = (selectedId && items.find((p) => p.id === selectedId)) || snapshot;
  const selectedPart = selected && selected.id === selectedId ? selected : null;
  const categoryNames = (categories.data?.categories ?? []).filter((c) => !c.deleted).map((c) => c.name);
  const busy = pending !== null;
  const checkedCount = checked.size;
  const allOnPageChecked = items.length > 0 && items.every((p) => checked.has(p.id));

  const toggleAll = () => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (allOnPageChecked) items.forEach((p) => next.delete(p.id));
      else items.forEach((p) => next.add(p.id));
      return next;
    });
  };

  const toggleOne = (id: string, on: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const clearChecked = () => setChecked(new Set());

  /** Runs a bulk action over the checked ids and reports how many parts changed.
   * Selection is kept so several actions can be applied in a row; the admin clears it. */
  const runBulk = (action: BulkPartAction, cat?: string) => {
    const ids = [...checked];
    void run(
      "bulk",
      async () => {
        const result = await bulkUpdateParts(ids, action, cat);
        parts.reload();
        missing.reload();
        const suffix = result.missing.length ? `; ${result.missing.length} not found` : "";
        return `Updated ${result.changed} part${result.changed === 1 ? "" : "s"}${suffix}.`;
      },
      null,
    );
  };

  const moveToCategory = (cat: string) => runBulk("category", cat);

  const select = (part: AdminPart) => {
    setSelectedId(part.id);
    setSnapshot(part);
    setCreating(false);
  };

  const notFound = !!selectedId && !selectedPart && !parts.loading && !!parts.data;

  return (
    <div className={`grid gap-6 ${selectedPart || creating || notFound ? "lg:grid-cols-[minmax(0,1fr)_380px]" : ""}`}>
      <div>
        <MissingArtworkCard
          data={missing.data?.parts ?? null}
          loading={missing.loading}
          error={missing.error}
          onRetry={missing.reload}
          onSelect={select}
          selectedId={selectedId}
        />
        <div className="mt-6" />
        <Toolbar id="admin-catalog-heading" title="Parts">
          <SearchField label="Search parts" value={search.draft} onChange={search.setDraft} />
          <select
            aria-label="Filter parts by category"
            value={category}
            onChange={(event) => { setCategory(event.target.value); search.setPage(1); }}
            className="h-9 w-full min-w-0 rounded-lg border border-zinc-200 bg-white px-3 text-[14px] text-zinc-700 outline-none transition focus:border-primary focus:ring-4 focus:ring-primary/15 sm:w-48"
          >
            <option value="">All Categories</option>
            {(categories.data?.categories ?? []).map((item) => (
              <option key={item.name} value={item.name}>{item.name}{item.deleted ? " (deleted)" : item.hidden ? " (hidden)" : ""}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setCreating(true);
              setSelectedId(null);
            }}
            className={`${btnPrimary} w-full sm:w-auto`}
          >
            <Plus aria-hidden className="h-4 w-4" />
            New part
          </button>
        </Toolbar>
        <PartFilterChips
          value={filter}
          total={parts.data?.total}
          loading={parts.loading}
          onChange={(next) => {
            setFilter(next);
            search.setPage(1);
          }}
        />
        {checkedCount > 0 && (
          <BulkActionBar
            count={checkedCount}
            categoryNames={categoryNames}
            busy={busy}
            onHide={() => runBulk("hide")}
            onShow={() => runBulk("unhide")}
            onMove={moveToCategory}
            onClear={clearChecked}
          />
        )}
        <Card labelledBy="admin-catalog-heading">
          <ListStatus loading={parts.loading} error={parts.error} label="parts" onRetry={parts.reload} />
          {!parts.loading && !parts.error && items.length === 0 && (
            <Empty>{filter === "all" ? "No parts match this search." : "No parts match this filter and search."}</Empty>
          )}
          {items.length > 0 && (
            <div className="flex items-center border-b border-zinc-100 bg-zinc-50/60 px-4 py-1.5">
              <label className="flex items-center gap-2 text-[12px] font-medium text-zinc-600">
                <input
                  type="checkbox"
                  aria-label="Select all parts on this page"
                  checked={allOnPageChecked}
                  disabled={busy}
                  onChange={toggleAll}
                  className="h-4 w-4 rounded accent-[var(--primary)]"
                />
                Select page
              </label>
            </div>
          )}
          {items.length > 0 && (
            <ul className="divide-y divide-zinc-100" aria-label="Parts">
              {items.map((p) => {
                const isSelected = p.id === selectedId;
                return (
                  <li key={p.id}>
                    <div
                      className={`flex w-full items-center gap-3 px-4 py-2.5 transition ${
                        isSelected ? "bg-primary/5" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        aria-label={`Select ${p.id}`}
                        checked={checked.has(p.id)}
                        disabled={busy}
                        onChange={(e) => toggleOne(p.id, e.target.checked)}
                        className="h-4 w-4 shrink-0 rounded accent-[var(--primary)]"
                      />
                      <button
                        type="button"
                        onClick={() => select(p)}
                        aria-current={isSelected ? "true" : undefined}
                        className="flex min-w-0 flex-1 items-center gap-3 py-0.5 text-left transition hover:opacity-80 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-primary/20"
                      >
                        <PartThumb part={p} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14px] font-medium">{p.name}</span>
                          <span className="block truncate text-[12px] text-zinc-500">
                            {p.id} · {p.cat}
                          </span>
                        </span>
                      </button>
                      <PartBadges part={p} />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Pager page={search.page} total={parts.data?.total ?? 0} onPage={search.setPage} disabled={parts.loading} />
        </Card>
      </div>

      {(creating || selectedPart || notFound) && (
        <aside aria-label="Part editor" className="lg:self-start">
          {creating ? (
          <NewPartForm
            categoryNames={categoryNames}
            busy={busy}
            run={run}
            onCreated={(part) => {
              setCreating(false);
              setSelectedId(part.id);
              setSnapshot(part);
              search.setDraft(part.id);
              parts.reload();
            }}
            onCancel={() => setCreating(false)}
          />
        ) : selectedPart ? (
          <PartEditor
            key={selectedPart.id}
            part={selectedPart}
            categoryNames={categoryNames}
            pending={pending}
            mutate={mutate}
          />
        ) : (
          <div className="rounded-2xl bg-white px-6 py-10 text-center ring-1 ring-zinc-200/80">
            <p className="text-[14px] font-semibold">{notFound ? "Part not found" : "No part selected"}</p>
            <p className="mt-1 text-[13px] text-zinc-500">
              {notFound
                ? `“${selectedId}” isn’t in the catalog. Search for another part.`
                : "Choose a part from the list to edit it, or create a new one."}
            </p>
          </div>
          )}
        </aside>
      )}
    </div>
  );
}

const PART_FILTERS: { value: PartFilter; label: string; hint: string }[] = [
  { value: "all", label: "All", hint: "Every part" },
  { value: "hidden", label: "Hidden", hint: "Hidden from the catalog" },
  { value: "deleted", label: "Deleted", hint: "Deleted parts" },
  { value: "imageHidden", label: "Art hidden", hint: "Parts whose artwork is hidden" },
  { value: "edited", label: "Edited", hint: "Parts or categories with admin edits" },
  { value: "uploaded", label: "Uploaded art", hint: "Parts with uploaded replacement artwork" },
  { value: "noArtwork", label: "No artwork", hint: "Parts with no artwork of any kind" },
];

/** Parts members export that have no artwork, most-exported first. */
function MissingArtworkCard({
  data,
  loading,
  error,
  onRetry,
  onSelect,
  selectedId,
}: {
  data: MissingArtworkPart[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onSelect: (part: AdminPart) => void;
  selectedId: string | null;
}) {
  return (
    <Card labelledBy="admin-missing-heading">
      <div className="border-b border-zinc-100 px-4 py-3">
        <h2 id="admin-missing-heading" className="text-[15px] font-semibold text-zinc-900">Missing artwork</h2>
        <p className="text-[12px] text-zinc-500">Parts with no artwork, sorted by how often members export labels for them.</p>
      </div>
      {data === null || data.length === 0 ? (
        <ListStatus loading={loading} error={error} label="missing artwork" onRetry={onRetry} />
      ) : null}
      {data !== null && data.length === 0 && !loading && !error ? (
        <p className="px-4 py-4 text-[13px] text-zinc-500">No exported parts are missing artwork.</p>
      ) : null}
      {data !== null && data.length > 0 ? (
        <ul className="divide-y divide-zinc-100">
          {data.map((part) => (
            <li key={part.id}>
              <button
                type="button"
                onClick={() => onSelect(part)}
                aria-current={selectedId === part.id ? "true" : undefined}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-zinc-50 ${selectedId === part.id ? "bg-primary/5" : ""}`}
              >
                <PartThumb part={part} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium text-zinc-900">{part.name}</span>
                  <span className="block truncate text-[12px] text-zinc-500">{part.id}</span>
                </span>
                <span className="shrink-0 text-right text-[12px] text-zinc-600">
                  {part.exports} exports · {part.qty} parts
                </span>
                {part.hidden ? <Badge tone="warn">Hidden</Badge> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function PartFilterChips({
  value,
  total,
  loading,
  onChange,
}: {
  value: PartFilter;
  total: number | undefined;
  loading: boolean;
  onChange: (next: PartFilter) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Quick filter" className="mb-4 flex flex-wrap gap-2">
      {PART_FILTERS.map((f) => {
        const on = f.value === value;
        return (
          <button
            key={f.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={f.hint}
            onClick={() => !on && onChange(f.value)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] ring-1 transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 ${
              on ? "bg-primary text-white ring-primary" : "bg-white text-zinc-700 ring-zinc-200 hover:bg-zinc-50"
            }`}
          >
            {f.label}
            {on && !loading && total !== undefined && (
              <span className="rounded-full bg-white/25 px-1.5 text-[12px] tabular-nums">{total.toLocaleString()}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function PartBadges({ part }: { part: AdminPart }) {
  return (
    <span className="flex shrink-0 flex-wrap justify-end gap-1">
      {part.deleted && <Badge tone="danger">Deleted</Badge>}
      {part.hidden && <Badge>Hidden</Badge>}
      {part.imageHidden && <Badge tone="warn">Art hidden</Badge>}
    </span>
  );
}

function BulkActionBar({
  count,
  categoryNames,
  busy,
  onHide,
  onShow,
  onMove,
  onClear,
}: {
  count: number;
  categoryNames: string[];
  busy: boolean;
  onHide: () => void;
  onShow: () => void;
  onMove: (cat: string) => void;
  onClear: () => void;
}) {
  const uid = useId();
  const [moveTo, setMoveTo] = useState("");
  return (
    <div
      role="group"
      aria-label="Bulk actions"
      className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl bg-primary/5 px-4 py-3 ring-1 ring-primary/20"
    >
      <span className="mr-1 text-[13px] font-semibold text-primary">
        {count} selected
      </span>
      <button type="button" disabled={busy} onClick={onHide} className={btnSecondary}>
        <EyeOff aria-hidden className="h-4 w-4" />
        Hide
      </button>
      <button type="button" disabled={busy} onClick={onShow} className={btnSecondary}>
        <Eye aria-hidden className="h-4 w-4" />
        Show
      </button>
      <div className="flex items-center gap-2">
        <label htmlFor={`${uid}-move`} className="text-[13px] text-zinc-600">
          Move to
        </label>
        <select
          id={`${uid}-move`}
          aria-label="Bulk move to category"
          value={moveTo}
          disabled={busy}
          onChange={(e) => {
            const cat = e.target.value;
            setMoveTo("");
            if (cat) onMove(cat);
          }}
          className={`${fieldClass} w-44`}
        >
          <option value="">Choose category…</option>
          {categoryNames.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>
      <span className="ml-auto flex items-center gap-2">
        {busy && <Spinner />}
        <button type="button" disabled={busy} onClick={onClear} className={btnSecondary}>
          <X aria-hidden className="h-4 w-4" />
          Clear
        </button>
      </span>
    </div>
  );
}

const PREVIEW_BOX = { x: 6, y: 6, w: 88, h: 62 };
/** True once the element nears the viewport, so long lists render previews lazily. */function useNearViewport(ref: RefObject<HTMLElement | null>, enabled: boolean): boolean {
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!enabled || near || !el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, enabled, near]);
  return near;
}

function PartThumb({ part, size = "sm" }: { part: AdminPart; size?: "sm" | "lg" }) {
  const box = size === "lg" ? "h-40 w-full" : "h-10 w-10";
  const ref = useRef<HTMLSpanElement>(null);
  // Same precedence as the public catalog: uploaded art, then built-in drawings
  // (untouched parts only), then LDraw geometry.
  const curated = useMemo(
    () => (part.artworkUrl || part.adminOverride ? null : curatedPreview(part.id)),
    [part.id, part.artworkUrl, part.adminOverride],
  );
  const url = !part.artworkUrl && !curated ? part.drawingUrl : undefined;
  const near = useNearViewport(ref, !!url);
  const state = useSyncExternalStore(subscribePreviews, () => (url ? previewState(url) : undefined));
  useEffect(() => {
    if (url && near && !state) void loadPreview(url);
  }, [url, near, state]);
  const shapes = curated ? curated.shapes : state?.status === "ready" ? state.shapes : null;
  const prims = useMemo(
    () => (shapes ? shapesPrims(shapes, PREVIEW_BOX, 1.15, "shaded", DEFAULT_SETTINGS.drawingColor, true) : []),
    [shapes],
  );
  const title = part.artworkUrl
    ? "Uploaded artwork"
    : shapes
      ? "Artwork preview"
      : url && state?.status === "error"
        ? "Preview unavailable"
        : url
          ? "Loading preview"
          : "No artwork";

  return (
    <span
      ref={ref}
      title={title}
      data-preview={part.artworkUrl ? "image" : shapes ? "drawing" : url ? state?.status ?? "pending" : "none"}
      className={`relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-100 ${box}`}
    >
      {part.artworkUrl ? (
        <img src={part.artworkUrl} alt="" loading="lazy" className="h-full w-full object-contain" />
      ) : shapes ? (
        <span aria-hidden className="block h-full w-full bg-white">
          <PrimsSvg prims={prims} w={100} h={74} className="h-full w-full" />
        </span>
      ) : url && state?.status === "error" ? (
        size === "lg" ? (
          <span className="flex flex-col items-center gap-1 text-[12px] text-zinc-500">
            <AlertCircle aria-hidden className="h-4 w-4" />
            Preview unavailable
            <button type="button" onClick={() => forgetPreview(url)} className="font-medium text-primary hover:underline">
              Retry
            </button>
          </span>
        ) : (
          <AlertCircle aria-hidden className="h-4 w-4 text-zinc-400" />
        )
      ) : url ? (
        <Loader2 aria-hidden className="h-4 w-4 animate-spin text-zinc-400" />
      ) : (
        <Package aria-hidden className="h-4 w-4 text-zinc-400" />
      )}
    </span>
  );
}

function Switch({
  label,
  description,
  checked,
  disabled,
  busy,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  busy: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p id={id} className="text-[14px] font-medium">
          {label}
        </p>
        <p className="text-[12px] text-zinc-500">{description}</p>
      </div>
      {busy && <Spinner />}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 disabled:opacity-40 ${
          checked ? "justify-end bg-primary" : "justify-start bg-zinc-300"
        }`}
      >
        <span className="h-5 w-5 rounded-full bg-white shadow-sm" aria-hidden />
      </button>
    </div>
  );
}

function PartEditor({
  part,
  categoryNames,
  pending,
  mutate,
}: {
  part: AdminPart;
  categoryNames: string[];
  pending: string | null;
  mutate: Mutate;
}) {
  const uid = useId();
  const listId = `${uid}-cats`;
  const fileRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(part.name);
  const [cat, setCat] = useState(part.cat);
  const [confirm, setConfirm] = useState<"delete" | "rerender" | null>(null);
  const [artVersion, setArtVersion] = useState(0);
  // A file the admin picked but has not confirmed yet; shown next to the
  // current artwork so the swap can be checked before it is saved.
  const [replacement, setReplacement] = useState<File | null>(null);
  const busy = pending !== null;

  const trimmedName = name.trim();
  const trimmedCat = cat.trim();
  const dirty = trimmedName !== part.name || trimmedCat !== part.cat;
  const valid = trimmedName.length > 0 && trimmedCat.length > 0;
  const artSrc =
    part.artworkUrl && artVersion ? `${part.artworkUrl}${part.artworkUrl.includes("?") ? "&" : "?"}v=${artVersion}` : part.artworkUrl;

  // Local preview URL for the staged replacement; revoked when it changes or unmounts.
  const [replacementUrl, stageReplacementUrl] = useFilePreviewUrl();

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || !valid || busy) return;
    const patch: { name?: string; cat?: string } = {};
    if (trimmedName !== part.name) patch.name = trimmedName;
    if (trimmedCat !== part.cat) patch.cat = trimmedCat;
    void mutate(`save:${part.id}`, () => updatePart(part.id, patch), `Saved ${trimmedName}.`);
  };

  const onFile = (file: File | undefined) => {
    if (!file) return;
    const problem = validateArtwork(file);
    if (problem) {
      setReplacement(null);
      stageReplacementUrl(null);
      void mutate(`art-validate:${part.id}`, async () => {
        throw new Error(problem);
      }, null);
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    setReplacement(file);
    stageReplacementUrl(file);
    if (fileRef.current) fileRef.current.value = "";
  };

  const confirmReplacement = () => {
    if (!replacement) return;
    const file = replacement;
    void mutate(
      `art:${part.id}`,
      async () => {
        const problem = validateArtwork(file);
        if (problem) throw new Error(problem);
        await uploadArtwork(part.id, file);
        setArtVersion(Date.now());
        setReplacement(null);
        stageReplacementUrl(null);
      },
      "Artwork replaced.",
    );
  };

  const runConfirmed = () => {
    const kind = confirm;
    setConfirm(null);
    if (kind === "delete") {
      void mutate(
        `delete:${part.id}`,
        () => updatePart(part.id, { deleted: true }),
        `${part.name} deleted. Restore it at any time.`,
      );
    } else if (kind === "rerender") {
      void mutate(
        `rerender:${part.id}`,
        async () => {
          const result = await rerenderPart(part.id);
          if (part.drawingUrl) forgetPreview(part.drawingUrl);
          return result;
        },
        `Artwork re-rendered for ${part.name}.`,
      );
    }
  };

  return (
    <div className="rounded-2xl bg-white p-4 ring-1 ring-zinc-200/80 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="w-28 shrink-0">
          <PartThumb part={{ ...part, artworkUrl: artSrc }} size="lg" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[12px] text-zinc-500">{part.id}</p>
          <h2 className="truncate text-[17px] font-semibold tracking-tight">{part.name}</h2>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {part.deleted && <Badge tone="danger">Deleted</Badge>}
            {part.hidden && <Badge>Hidden</Badge>}
            {part.imageHidden && <Badge tone="warn">Art hidden</Badge>}
            {!part.deleted && !part.hidden && !part.imageHidden && <Badge tone="primary">Visible</Badge>}
          </div>
        </div>
      </div>

      <form onSubmit={save} className="mt-4 space-y-3" aria-label={`Edit ${part.id}`}>
        <div>
          <label htmlFor={`${uid}-name`} className="mb-1 block text-[12px] font-medium text-zinc-600">
            Name
          </label>
          <input
            id={`${uid}-name`}
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
          />
        </div>
        <div>
          <label htmlFor={`${uid}-cat`} className="mb-1 block text-[12px] font-medium text-zinc-600">
            Category
          </label>
          <input
            id={`${uid}-cat`}
            value={cat}
            disabled={busy}
            list={listId}
            onChange={(e) => setCat(e.target.value)}
            className={fieldClass}
          />
          <datalist id={listId}>
            {categoryNames.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
        <div className="flex items-center justify-end gap-2 pt-1">
          {busy && pending === `save:${part.id}` && <Spinner />}
          <button type="submit" disabled={busy || !dirty || !valid} className={btnPrimary}>
            Save details
          </button>
        </div>
      </form>

      <div className="mt-4 divide-y divide-zinc-100 border-t border-zinc-100">
        <Switch
          label="Hide part"
          description="Hidden parts are not shown in the catalog."
          checked={part.hidden}
          disabled={busy}
          busy={pending === `hidden:${part.id}`}
          onChange={(next) =>
            void mutate(`hidden:${part.id}`, () => updatePart(part.id, { hidden: next }), next ? "Part hidden." : "Part shown.")
          }
        />
        <Switch
          label="Hide artwork"
          description="Shows the part without its artwork image."
          checked={part.imageHidden}
          disabled={busy}
          busy={pending === `imageHidden:${part.id}`}
          onChange={(next) =>
            void mutate(
              `imageHidden:${part.id}`,
              () => updatePart(part.id, { imageHidden: next }),
              next ? "Artwork hidden." : "Artwork shown.",
            )
          }
        />
      </div>

      {replacement && replacementUrl && (
        <div className="mt-4 rounded-2xl border border-primary/30 bg-primary/5 p-4" aria-label="Compare artwork">
          <p className="text-[13px] font-semibold">Compare artwork</p>
          <p className="mt-0.5 text-[12px] text-zinc-600">
            Checking “{replacement.name}” before replacing the current artwork.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3" role="group" aria-label="Current and replacement artwork">
            <figure className="min-w-0">
              <figcaption className="mb-1 text-[11.5px] font-medium uppercase tracking-wide text-zinc-500">
                Current
              </figcaption>
              <div className="rounded-xl bg-white ring-1 ring-zinc-200">
                <PartThumb part={{ ...part, artworkUrl: artSrc }} size="lg" />
              </div>
            </figure>
            <figure className="min-w-0">
              <figcaption className="mb-1 text-[11.5px] font-medium uppercase tracking-wide text-zinc-500">
                Replacement
              </figcaption>
              <div className="flex h-40 items-center justify-center rounded-xl bg-white ring-1 ring-zinc-200">
                <img
                  src={replacementUrl}
                  alt={`Replacement artwork ${replacement.name}`}
                  className="h-full w-full object-contain p-1"
                />
              </div>
            </figure>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {busy && pending === `art:${part.id}` && <Spinner />}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setReplacement(null);
                stageReplacementUrl(null);
              }}
              className={btnSecondary}
            >
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={confirmReplacement} className={btnPrimary}>
              <ImagePlus aria-hidden className="h-4 w-4" />
              Save replacement
            </button>
          </div>
        </div>
      )}

      <div className="mt-2 grid gap-2 border-t border-zinc-100 pt-4 sm:grid-cols-2">
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className={btnSecondary}>
          {pending === `art:${part.id}` ? <Spinner /> : <ImagePlus aria-hidden className="h-4 w-4" />}
          Replace image
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirm("rerender")}
          className={btnSecondary}
        >
          {pending === `rerender:${part.id}` ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          Regenerate
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={ARTWORK_TYPES.join(",")}
          tabIndex={-1}
          aria-hidden
          className="sr-only"
          onChange={(e) => onFile(e.target.files?.[0])}
        />
      </div>
      <p className="mt-1.5 text-[11.5px] text-zinc-500">
        Replacement images must be PNG, JPEG, or WebP, up to {ARTWORK_MAX_BYTES / (1024 * 1024)} MB. You can check a
        replacement next to the current artwork before saving it.
      </p>

      <div className="mt-4 border-t border-zinc-100 pt-4">
        {part.deleted ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12.5px] text-zinc-500">This part is deleted. Restoring it brings it back as it was.</p>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void mutate(`restore:${part.id}`, () => updatePart(part.id, { deleted: false }), `${part.name} restored.`)
              }
              className={btnSecondary}
            >
              {pending === `restore:${part.id}` ? <Spinner /> : <RotateCcw aria-hidden className="h-4 w-4" />}
              Restore part
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[12.5px] text-zinc-500">Deletes are recoverable. You can restore the part later.</p>
            <button type="button" disabled={busy} onClick={() => setConfirm("delete")} className={btnGhostDanger}>
              {pending === `delete:${part.id}` ? <Spinner /> : <Trash2 aria-hidden className="h-4 w-4" />}
              Delete part
            </button>
          </div>
        )}
      </div>

      {confirm && (
        <ConfirmBox
          title={confirm === "delete" ? `Delete ${part.name}?` : `Regenerate ${part.name} from LDraw?`}
          body={
            confirm === "delete"
              ? "The part will be removed from the catalog. Nothing is permanently erased, and you can restore it at any time."
              : "Rebuilds the artwork from LDraw using the latest curve, contour and sub-part fixes, replacing the current image. Uses 0 AI credits. Parts already rendered with these fixes may look unchanged; source-specific defects can require a targeted repair."
          }
          actionLabel={confirm === "delete" ? "Delete part" : "Regenerate"}
          destructive={confirm === "delete"}
          onCancel={() => setConfirm(null)}
          onConfirm={runConfirmed}
        />
      )}
    </div>
  );
}

/** Object URL for a picked file. `stage` is event-driven (input change / submit), never
 * an effect, so there is no set-state-in-effect cascade; the revoke cleanup still runs on
 * change and unmount, which also covers the app's StrictMode double-invoke. */
function useFilePreviewUrl(): [string | null, (file: File | null) => void] {
  const [url, setUrl] = useState<string | null>(null);
  const revokeRef = useRef<string | null>(null);
  const stage = (file: File | null) => {
    if (revokeRef.current) {
      URL.revokeObjectURL(revokeRef.current);
      revokeRef.current = null;
    }
    if (file) revokeRef.current = URL.createObjectURL(file);
    setUrl(revokeRef.current);
  };
  useEffect(() => () => {
    if (revokeRef.current) URL.revokeObjectURL(revokeRef.current);
  }, []);
  return [url, stage];
}

function ConfirmBox({
  title,
  body,
  actionLabel,
  destructive,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  actionLabel: string;
  destructive: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const uid = useId();
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onCancel();
    }
  };
  return (
    <div
      role="alertdialog"
      aria-labelledby={`${uid}-title`}
      aria-describedby={`${uid}-body`}
      onKeyDown={onKey}
      className="mt-4 rounded-xl bg-zinc-50 p-3.5 ring-1 ring-zinc-200"
    >
      <p id={`${uid}-title`} className="text-[13.5px] font-semibold">
        {title}
      </p>
      <p id={`${uid}-body`} className="mt-1 text-[12.5px] leading-relaxed text-zinc-600">
        {body}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" onClick={onCancel} autoFocus className={btnSecondary}>
          Cancel
        </button>
        <button type="button" onClick={onConfirm} className={destructive ? btnDanger : btnPrimary}>
          {actionLabel}
        </button>
      </div>
    </div>
  );
}

function NewPartForm({
  categoryNames,
  busy,
  run,
  onCreated,
  onCancel,
}: {
  categoryNames: string[];
  busy: boolean;
  run: Run;
  onCreated: (part: AdminPart) => void;
  onCancel: () => void;
}) {
  const uid = useId();
  const listId = `${uid}-cats`;
  const fileRef = useRef<HTMLInputElement>(null);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [cat, setCat] = useState("");
  const [file, setFile] = useState<File | null>(null);

  const valid = id.trim() !== "" && !/\s/.test(id.trim()) && name.trim() !== "" && cat.trim() !== "";

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    const part = { id: id.trim(), name: name.trim(), cat: cat.trim() };
    void run(
      "create",
      async () => {
        if (file) {
          const problem = validateArtwork(file);
          if (problem) throw new Error(problem);
        }
        await createPart(part);
        onCreated({ ...part, hidden: false, deleted: false, imageHidden: false });
        if (file) {
          try {
            await uploadArtwork(part.id, file);
          } catch (err) {
            throw new Error(
              `${part.id} was created, but the artwork upload failed: ${messageOf(err)} Replace the image from the part editor.`,
              { cause: err },
            );
          }
        }
      },
      `${part.name} created.`,
    );
  };

  return (
    <form
      onSubmit={submit}
      aria-labelledby={`${uid}-title`}
      className="space-y-3.5 rounded-2xl bg-white p-5 ring-1 ring-zinc-200/80 shadow-sm"
    >
      <h2 id={`${uid}-title`} className="text-[17px] font-semibold tracking-tight">
        New part
      </h2>
      <div>
        <label htmlFor={`${uid}-id`} className="mb-1 block text-[12px] font-medium text-zinc-600">
          Part ID
        </label>
        <input
          id={`${uid}-id`}
          value={id}
          disabled={busy}
          required
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setId(e.target.value)}
          className={`${fieldClass} font-mono`}
        />
      </div>
      <div>
        <label htmlFor={`${uid}-name`} className="mb-1 block text-[12px] font-medium text-zinc-600">
          Name
        </label>
        <input
          id={`${uid}-name`}
          value={name}
          disabled={busy}
          required
          onChange={(e) => setName(e.target.value)}
          className={fieldClass}
        />
      </div>
      <div>
        <label htmlFor={`${uid}-cat`} className="mb-1 block text-[12px] font-medium text-zinc-600">
          Category
        </label>
        <input
          id={`${uid}-cat`}
          value={cat}
          disabled={busy}
          required
          list={listId}
          onChange={(e) => setCat(e.target.value)}
          className={fieldClass}
        />
        <datalist id={listId}>
          {categoryNames.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>
      <div>
        <span className="mb-1 block text-[12px] font-medium text-zinc-600">Artwork (optional)</span>
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className={`${btnSecondary} w-full`}>
          <ImagePlus aria-hidden className="h-4 w-4" />
          {file ? file.name : "Choose image"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={ARTWORK_TYPES.join(",")}
          tabIndex={-1}
          aria-hidden
          className="sr-only"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
        <p className="mt-1.5 text-[11.5px] text-zinc-500">PNG, JPEG, or WebP, up to 5 MB. Uploaded after the part is created.</p>
      </div>
      <div className="flex items-center justify-end gap-2 pt-1">
        <button type="button" onClick={onCancel} disabled={busy} className={btnSecondary}>
          Cancel
        </button>
        <button type="submit" disabled={busy || !valid} className={btnPrimary}>
          {busy && <Spinner />}
          Create part
        </button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------- categories */

function CategoriesTab({ run, pending }: { run: Run; pending: string | null }) {
  const categories = useAsync(() => listCategories().then((r) => r.categories), []);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [confirmName, setConfirmName] = useState<string | null>(null);
  const busy = pending !== null;

  const needle = q.trim().toLowerCase();
  const filtered: AdminCategory[] = (categories.data ?? []).filter((c) => c.name.toLowerCase().includes(needle));

  const mutate = (key: string, fn: () => Promise<unknown>, success: string) =>
    run(
      key,
      async () => {
        await fn();
        categories.reload();
      },
      success,
    );

  const onSearch = (value: string) => {
    setQ(value);
    setPage(1);
  };

  return (
    <>
      <Toolbar id="admin-categories-heading" title="Categories">
        <SearchField label="Search categories" value={q} onChange={onSearch} />
      </Toolbar>
      <Card labelledBy="admin-categories-heading">
        <ListStatus loading={categories.loading} error={categories.error} label="categories" onRetry={categories.reload} />
        {!categories.loading && !categories.error && filtered.length === 0 && (
          <Empty>No categories match this search.</Empty>
        )}
        {filtered.length > 0 && (
          <ul className="divide-y divide-zinc-100" aria-label="Categories">
            {clientPage(filtered, page).map((c) => {
              const hideKey = `cat:hidden:${c.name}`;
              const deleteKey = `cat:deleted:${c.name}`;
              return (
                <li key={c.name} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className={`flex items-center gap-2 truncate text-[14px] font-medium ${c.deleted ? "text-zinc-400 line-through" : ""}`}>
                        <span className="truncate">{c.name}</span>
                        {c.deleted && <Badge tone="danger">Deleted</Badge>}
                        {c.hidden && <Badge>Hidden</Badge>}
                      </p>
                      <p className="text-[12px] text-zinc-500">
                        {c.count} {c.count === 1 ? "part" : "parts"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void mutate(
                            hideKey,
                            () => updateCategory(c.name, { hidden: !c.hidden }),
                            `${c.name} ${c.hidden ? "shown" : "hidden"}.`,
                          )
                        }
                        className={btnSecondary}
                      >
                        {pending === hideKey ? <Spinner /> : c.hidden ? <Eye aria-hidden className="h-4 w-4" /> : <EyeOff aria-hidden className="h-4 w-4" />}
                        {c.hidden ? "Show" : "Hide"}
                      </button>
                      {c.deleted ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void mutate(deleteKey, () => updateCategory(c.name, { deleted: false }), `${c.name} restored.`)}
                          className={btnSecondary}
                        >
                          {pending === deleteKey ? <Spinner /> : <RotateCcw aria-hidden className="h-4 w-4" />}
                          Restore
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmName(c.name)}
                          className={btnGhostDanger}
                        >
                          {pending === deleteKey ? <Spinner /> : <Trash2 aria-hidden className="h-4 w-4" />}
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  {confirmName === c.name && (
                    <ConfirmBox
                      title={`Delete category “${c.name}”?`}
                      body="The category is removed from the catalog. Deletes are recoverable; restore it from this tab at any time."
                      actionLabel="Delete category"
                      destructive
                      onCancel={() => setConfirmName(null)}
                      onConfirm={() => {
                        setConfirmName(null);
                        void mutate(deleteKey, () => updateCategory(c.name, { deleted: true }), `${c.name} deleted. Restore it at any time.`);
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <Pager page={page} total={filtered.length} onPage={setPage} />
      </Card>
    </>
  );
}

/* ---------------------------------------------------------------- features */

function formatMB(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
}

// Mirrors member_artwork.PIECES_RANGE / BYTES_RANGE; the server enforces them again.
const LIMIT_PIECES_MAX = 1000;
const LIMIT_MB_MIN = 1.3; // one full piece: 900 kB print plus 400 kB SVG
const LIMIT_MB_MAX = 100;

type ArtworkLimits = { pieces: number; bytes: number };

/** Remounted (via key) whenever the saved limits change, so it always starts from the server values. */
function ArtworkLimitsForm({
  limits,
  disabled,
  busy,
  onSave,
}: {
  limits: ArtworkLimits;
  disabled: boolean;
  busy: boolean;
  onSave: (next: ArtworkLimits) => void;
}) {
  const [pieces, setPieces] = useState(String(limits.pieces));
  const [mb, setMb] = useState(String(limits.bytes / 1_000_000));
  const [error, setError] = useState<string | null>(null);
  const piecesId = useId();
  const mbId = useId();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const p = Number(pieces);
    const size = Number(mb);
    if (!Number.isInteger(p) || p < 1 || p > LIMIT_PIECES_MAX) {
      setError(`Pieces must be a whole number from 1 to ${LIMIT_PIECES_MAX.toLocaleString()}.`);
      return;
    }
    if (!(size >= LIMIT_MB_MIN && size <= LIMIT_MB_MAX)) {
      setError(`Storage must be between ${LIMIT_MB_MIN} and ${LIMIT_MB_MAX} MB.`);
      return;
    }
    setError(null);
    onSave({ pieces: p, bytes: Math.round(size * 1_000_000) });
  };

  return (
    <form
      aria-label="Artwork limits"
      onSubmit={submit}
      noValidate
      className="grid gap-3 border-t border-zinc-100 py-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
    >
      <div>
        <label htmlFor={piecesId} className="mb-1 block text-[13px] font-semibold text-zinc-700">
          Pieces per member
        </label>
        <input
          id={piecesId}
          inputMode="numeric"
          value={pieces}
          onChange={(e) => setPieces(e.target.value)}
          disabled={disabled}
          className={fieldClass}
        />
      </div>
      <div>
        <label htmlFor={mbId} className="mb-1 block text-[13px] font-semibold text-zinc-700">
          Storage per member (MB)
        </label>
        <input
          id={mbId}
          inputMode="decimal"
          value={mb}
          onChange={(e) => setMb(e.target.value)}
          disabled={disabled}
          className={fieldClass}
        />
      </div>
      <button type="submit" disabled={disabled} className={btnPrimary}>
        {busy && <Spinner />}
        Save limits
      </button>
      {error && (
        <p role="alert" className="text-[13px] text-red-700 sm:col-span-3">
          {error}
        </p>
      )}
    </form>
  );
}

function FeaturesTab({ run, pending }: { run: Run; pending: string | null }) {
  const sync = useAsync(getArtworkSync, []);
  const data = sync.data;
  const key = "feature:artwork-sync";
  const brand = useAsync(getBrandLabelChoice, []);
  const brandKey = "feature:brand-label-choice";

  const toggleBrand = (next: boolean) =>
    run(
      brandKey,
      () => setBrandLabelChoice(next).then(brand.reload),
      next
        ? "Members can now hide the brand label."
        : "Brand label is always printed. Saved member choices are kept.",
    );

  const toggle = (next: boolean) =>
    run(
      key,
      () => setArtworkSync(next).then(sync.reload),
      next ? "Member artwork sync is on." : "Member artwork sync is off. Stored artwork is kept.",
    );

  const limitsKey = "feature:artwork-limits";
  const saveLimits = (next: ArtworkLimits) =>
    run(
      limitsKey,
      () => setArtworkLimits(next).then(sync.reload),
      "Artwork limits saved. Stored artwork over a lower limit is kept; members can't add more until they're under it.",
    );

  const planShare = data ? (data.usage.bytes / STORAGE_PLAN_BYTES) * 100 : 0;

  return (
    <>
      <Toolbar id="admin-features-heading" title="Features">
        <button type="button" onClick={() => { sync.reload(); brand.reload(); }} disabled={sync.loading} className={btnSecondary}>
          {sync.loading ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          Refresh
        </button>
      </Toolbar>
      <Card labelledBy="admin-features-heading">
        <ListStatus loading={sync.loading && !data} error={sync.error} label="features" onRetry={sync.reload} />
        {brand.data && (
          <div className="border-b border-zinc-100 px-4">
            <Switch
              label="Members can hide the brand label"
              description="Shows signed-in members a toggle in Additional Options to hide the “Printed at BrickLabelStudio.com” label on their exports. On by default: members choose. Turning it off prints the label again for everyone; members' saved choices are kept for if you turn it back on. Guests never get the toggle."
              checked={brand.data.enabled}
              disabled={pending !== null}
              busy={pending === brandKey}
              onChange={(next) => void toggleBrand(next)}
            />
          </div>
        )}
        {data && (
          <div className="px-4">
            <Switch
              label="Member artwork sync"
              description={`Members' uploaded artwork is saved to their account and follows them to every device. Limit ${data.limits.pieces} pieces / ${formatMB(data.limits.bytes)} per member. Turning it off pauses uploads and downloads; stored artwork is kept and members can still delete it.`}
              checked={data.enabled}
              disabled={pending !== null}
              busy={pending === key}
              onChange={(next) => void toggle(next)}
            />
            <ArtworkLimitsForm
              key={`${data.limits.pieces}:${data.limits.bytes}`}
              limits={data.limits}
              disabled={pending !== null}
              busy={pending === limitsKey}
              onSave={(next) => void saveLimits(next)}
            />
            <dl
              aria-label="Artwork storage usage"
              className="grid grid-cols-2 gap-3 border-t border-zinc-100 py-4 sm:grid-cols-4"
            >
              {[
                ["Members syncing", data.usage.members.toLocaleString()],
                ["Pieces stored", data.usage.pieces.toLocaleString()],
                ["Storage used", formatMB(data.usage.bytes)],
                ["Of 10 GB plan", `${planShare < 0.01 && planShare > 0 ? "<0.01" : planShare.toFixed(2)}%`],
              ].map(([term, value]) => (
                <div key={term} className="rounded-xl bg-zinc-50 px-3 py-2.5 ring-1 ring-zinc-200/70">
                  <dt className="text-[12px] text-zinc-500">{term}</dt>
                  <dd className="text-[17px] font-semibold tabular-nums tracking-tight">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="border-t border-zinc-100 py-4">
              <h3 className="mb-2 text-[13px] font-semibold text-zinc-700">Largest libraries</h3>
              {data.top.length === 0 ? (
                <p className="text-[13px] text-zinc-500">No member has synced artwork yet.</p>
              ) : (
                <ol aria-label="Largest artwork libraries" className="divide-y divide-zinc-100">
                  {data.top.map((m) => (
                    <li key={m.id} className="flex items-baseline gap-3 py-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">{m.email || m.id}</span>
                      <span className="tabular-nums text-zinc-500">
                        {m.pieces} / {data.limits.pieces}
                      </span>
                      <span className="w-20 text-right tabular-nums text-zinc-700">{formatMB(m.bytes)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
        )}
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ ldraw */

const LDRAW_IN_FLIGHT = new Set(["queued", "pending", "running"]);
const LDRAW_FAILED = new Set(["failed", "error"]);
const LDRAW_POLL_MS = 3000;
/** Keep polling this long after a scan request, in case the new run is slow to appear. */
const LDRAW_WATCH_MS = 60_000;

function ldrawStatusTone(status: string): keyof typeof BADGE_TONES {
  if (LDRAW_IN_FLIGHT.has(status)) return "warn";
  if (LDRAW_FAILED.has(status)) return "danger";
  return "primary";
}

function titleCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

function LdrawTab({ run, pending }: { run: Run; pending: string | null }) {
  const uid = useId();
  const status = useAsync(getLdrawStatus, []);
  const { reload } = status;
  const data = status.data;
  const lastRun = data?.lastRun ?? null;
  const busy = pending !== null;
  // Set when a scan is requested; holds polling on until a newer run appears.
  const [watch, setWatch] = useState<{ fromId: string | null } | null>(null);
  const inFlight = lastRun !== null && LDRAW_IN_FLIGHT.has(lastRun.status);
  const failed = lastRun !== null && LDRAW_FAILED.has(lastRun.status);
  const awaitingRun = watch !== null && (lastRun?.id ?? null) === watch.fromId;
  const polling = inFlight || awaitingRun;

  useEffect(() => {
    if (!polling) return;
    const t = window.setInterval(reload, LDRAW_POLL_MS);
    return () => window.clearInterval(t);
  }, [polling, reload]);

  useEffect(() => {
    if (!watch) return;
    const t = window.setTimeout(() => setWatch(null), LDRAW_WATCH_MS);
    return () => window.clearTimeout(t);
  }, [watch]);

  const startScan = () => {
    const fromId = lastRun?.id ?? null;
    void run(
      "ldraw:scan",
      async () => {
        await startLdrawScan();
        setWatch({ fromId });
        reload();
      },
      "Scan started. Status updates automatically.",
    );
  };

  const saveSettings = (next: { enabled: boolean; cadence: LdrawCadence }, success: string) =>
    run("ldraw:settings", () => setLdrawSettings(next).then(reload), success);

  const settings = data?.settings;

  return (
    <>
      <Toolbar id={`${uid}-heading`} title="LDraw updates">
        <button type="button" onClick={reload} disabled={busy || status.loading} className={btnSecondary}>
          {status.loading ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          Refresh
        </button>
      </Toolbar>

      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card labelledBy={`${uid}-status`}>
          <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3">
            <h3 id={`${uid}-status`} className="text-[14px] font-semibold">
              Status
            </h3>
          </div>
          <ListStatus loading={status.loading && !data} error={status.error} label="LDraw status" onRetry={reload} />
          {data && settings && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
                <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
                  {lastRun ? (
                    <>
                      <Badge tone={ldrawStatusTone(lastRun.status)}>{titleCase(lastRun.status)}</Badge>
                      <span className="text-zinc-600">
                        {titleCase(lastRun.trigger)} · {formatDate(lastRun.startedAt)}
                      </span>
                    </>
                  ) : (
                    <span className="text-zinc-500">No LDraw check has run yet.</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={startScan}
                  disabled={busy || polling}
                  className={btnPrimary}
                >
                  {polling || pending === "ldraw:scan" ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
                  {polling ? "Scanning…" : "Scan now"}
                </button>
              </div>
              {failed ? (
                <p role="alert" className="mx-4 mb-4 rounded-xl bg-red-50 px-3.5 py-2.5 text-[13px] text-red-700 ring-1 ring-red-200/70">
                  Last run failed{lastRun?.error ? `: ${lastRun.error}` : "."}
                </p>
              ) : null}
              <dl className="grid grid-cols-2 gap-3 border-t border-zinc-100 px-4 py-4">
                {[
                  ["Last successful check", formatDate(settings.lastSuccess)],
                  ["Next check", settings.enabled ? formatDate(settings.nextDue) : "Automatic checks off"],
                  ["Archive version", data.archiveVersion ?? "—"],
                  ["Parts pulled", data.pulledCount.toLocaleString()],
                ].map(([term, value]) => (
                  <div key={term} className="rounded-xl bg-zinc-50 px-3 py-2.5 ring-1 ring-zinc-200/70">
                    <dt className="text-[12px] text-zinc-500">{term}</dt>
                    <dd className="mt-0.5 truncate text-[14px] font-semibold tabular-nums tracking-tight">{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </Card>

        {data && settings && (
          <Card labelledBy={`${uid}-schedule`}>
            <div className="flex items-center gap-2 border-b border-zinc-100 px-4 py-3">
              <CalendarClock aria-hidden className="h-4 w-4 text-zinc-500" />
              <h3 id={`${uid}-schedule`} className="text-[14px] font-semibold">
                Schedule
              </h3>
            </div>
            <div className="px-4">
              <Switch
                label="Automatic checks"
                description="When on, LDraw is checked for updates on the cadence below. Manual scans are always available."
                checked={settings.enabled}
                disabled={busy}
                busy={pending === "ldraw:settings"}
                onChange={(next) =>
                  void saveSettings(
                    { enabled: next, cadence: settings.cadence },
                    next ? "Automatic LDraw checks are on." : "Automatic LDraw checks are off.",
                  )
                }
              />
              <div className="flex flex-col gap-2 border-t border-zinc-100 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <label htmlFor={`${uid}-cadence`} className="text-[14px] font-medium">
                    Check cadence
                  </label>
                  <p className="text-[12px] text-zinc-500">How often automatic checks run.</p>
                </div>
                <select
                  id={`${uid}-cadence`}
                  value={settings.cadence}
                  disabled={busy}
                  onChange={(e) => {
                    const next = LDRAW_CADENCES.find((c) => c.value === e.target.value);
                    if (!next) return;
                    void saveSettings({ enabled: settings.enabled, cadence: next.value }, `Check cadence set to ${next.label.toLowerCase()}.`);
                  }}
                  className={`${fieldClass} sm:w-40`}
                >
                  {LDRAW_CADENCES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </Card>
        )}
      </div>

      <div className="mt-4">
        <Card labelledBy={`${uid}-candidates`}>
          <div className="flex items-center justify-between gap-3 border-b border-zinc-100 px-4 py-3">
            <h3 id={`${uid}-candidates`} className="text-[14px] font-semibold">
              Candidates
            </h3>
            {polling && (
              <span role="status" className="flex items-center gap-2 text-[12.5px] text-zinc-500">
                <Loader2 aria-hidden className="h-3.5 w-3.5 animate-spin" />
                Checking LDraw…
              </span>
            )}
          </div>
          {data && !lastRun && <Empty>Run a scan to look for LDraw updates.</Empty>}
          {data && lastRun && polling && <Empty>Candidates appear here when the scan completes.</Empty>}
          {data && lastRun && !polling && failed && <Empty>Candidates aren’t available for a failed run.</Empty>}
          {data && lastRun && !polling && !failed && lastRun.candidateCount === 0 && (
            <Empty>No updates were found in the last check.</Empty>
          )}
          {data && lastRun && !polling && !failed && lastRun.candidateCount > 0 && (
            <LdrawCandidates
              key={`${lastRun.id}:${lastRun.finishedAt ?? ""}`}
              runId={lastRun.id}
              run={run}
              pending={pending}
              onPulled={reload}
            />
          )}
        </Card>
      </div>
    </>
  );
}

/** Remounted per run (via key), so selection never carries over from an older scan. */
function LdrawCandidates({
  runId,
  run,
  pending,
  onPulled,
}: {
  runId: string;
  run: Run;
  pending: string | null;
  onPulled: () => void;
}) {
  const uid = useId();
  const list = useAsync(() => listLdrawCandidates(runId).then((r) => r.candidates), [runId]);
  const candidates: LdrawCandidate[] = list.data ?? [];
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [page, setPage] = useState(1);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const busy = pending !== null;

  const selectedIds = candidates.filter((c) => selected.has(c.partId)).map((c) => c.partId);
  const allOn = candidates.length > 0 && selectedIds.length === candidates.length;
  const someOn = selectedIds.length > 0 && !allOn;
  const pages = Math.max(1, Math.ceil(candidates.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someOn;
  }, [someOn]);

  const toggle = (partId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  };

  const toggleAll = () => {
    setSelected(allOn ? new Set() : new Set(candidates.map((c) => c.partId)));
  };

  const pull = () => {
    if (busy || selectedIds.length === 0) return;
    const ids = selectedIds;
    void run(
      "ldraw:pull",
      async () => {
        await pullLdrawParts(runId, ids);
        setSelected(new Set());
        onPulled();
        list.reload();
        return `Pulled ${ids.length} ${ids.length === 1 ? "part" : "parts"} from LDraw.`;
      },
      null,
    );
  };

  return (
    <>
      <div className="flex flex-col gap-3 border-b border-zinc-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="flex items-center gap-2.5 text-[13px] font-medium">
          <input
            ref={selectAllRef}
            type="checkbox"
            checked={allOn}
            disabled={busy || candidates.length === 0}
            onChange={toggleAll}
            className="h-4 w-4 rounded accent-primary"
          />
          Select all ({candidates.length})
        </label>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <p aria-live="polite" className="text-[12.5px] text-zinc-500">
            {selectedIds.length === 0 ? "Select at least one part before pulling." : `${selectedIds.length} selected`}
          </p>
          <button type="button" onClick={pull} disabled={busy || selectedIds.length === 0} className={btnPrimary}>
            {pending === "ldraw:pull" ? <Spinner /> : <Download aria-hidden className="h-4 w-4" />}
            Pull selected
          </button>
        </div>
      </div>
      <ListStatus loading={list.loading && !list.data} error={list.error} label="candidates" onRetry={list.reload} />
      {!list.loading && !list.error && candidates.length === 0 && <Empty>No candidates in this run.</Empty>}
      {candidates.length > 0 && (
        <ul aria-labelledby={`${uid}-candidates`} className="divide-y divide-zinc-100">
          {clientPage(candidates, currentPage).map((c) => (
            <li key={c.partId}>
              <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 transition hover:bg-zinc-50 has-[:disabled]:cursor-not-allowed">
                <input
                  type="checkbox"
                  checked={selected.has(c.partId)}
                  disabled={busy}
                  onChange={() => toggle(c.partId)}
                  className="h-4 w-4 shrink-0 rounded accent-primary"
                />
                <span className="w-28 shrink-0 truncate font-mono text-[12px] text-zinc-500 sm:w-36">{c.partId}</span>
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{c.name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 && <Pager page={currentPage} total={candidates.length} onPage={setPage} disabled={busy} />}
    </>
  );
}

/* ------------------------------------------------------------ submissions */

const SUBMISSION_FILTERS: { value: SubmissionFilter; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "rejected", label: "Rejected" },
  { value: "approved", label: "Approved" },
  { value: "merged", label: "Merged" },
  { value: "all", label: "All" },
];

const SUBMISSION_LABEL: Record<PartSubmission["state"], string> = {
  pending: "Pending",
  rejected: "Rejected",
  approved: "Approved",
  merged: "Merged",
};

const SUBMISSION_TONE: Record<PartSubmission["state"], keyof typeof BADGE_TONES> = {
  pending: "warn",
  rejected: "danger",
  approved: "primary",
  merged: "primary",
};

/** Splits on commas or whitespace; drops blanks and duplicates while keeping order. */
function parsePartNumbers(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[,\s]+/)) {
    const value = raw.trim();
    if (value && !seen.has(value)) {
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

const textareaClass =
  "w-full min-h-20 resize-y rounded-lg border border-zinc-200 bg-white px-3 py-2 text-[14px] outline-none transition placeholder:text-zinc-400 focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:opacity-50";

function SubmissionsTab({ run, pending }: { run: Run; pending: string | null }) {
  const uid = useId();
  const [filter, setFilter] = useState<SubmissionFilter>("pending");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const queue = useAsync(() => listSubmissions(filter).then((r) => r.items), [filter]);
  const categories = useAsync(
    () => listCategories().then((r) => r.categories.filter((c) => !c.deleted).map((c) => c.name)),
    [],
  );
  const items: PartSubmission[] = queue.data ?? [];
  const selected = items.find((i) => i.id === selectedId) ?? null;
  const busy = pending !== null;

  const chooseFilter = (next: SubmissionFilter) => {
    setFilter(next);
    setSelectedId(null);
  };

  return (
    <>
      <Toolbar id={`${uid}-heading`} title="Submissions">
        <div role="group" aria-label="Filter submissions by state" className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1">
          {SUBMISSION_FILTERS.map((f) => {
            const on = filter === f.value;
            return (
              <button
                key={f.value}
                type="button"
                aria-pressed={on}
                onClick={() => chooseFilter(f.value)}
                className={`rounded-lg px-2.5 py-1 text-[12.5px] font-medium transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-primary/20 ${
                  on ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-500 hover:text-zinc-800"
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        <button type="button" onClick={queue.reload} disabled={queue.loading} className={btnSecondary}>
          {queue.loading ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          Refresh
        </button>
      </Toolbar>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] lg:items-start">
        <Card labelledBy={`${uid}-heading`}>
          <ListStatus loading={queue.loading && !queue.data} error={queue.error} label="submissions" onRetry={queue.reload} />
          {!queue.loading && !queue.error && items.length === 0 && <Empty>No submissions in this view.</Empty>}
          {items.length > 0 && (
            <ul aria-label="Submission queue" className="max-h-[70vh] divide-y divide-zinc-100 overflow-y-auto">
              {items.map((item) => {
                const on = selected?.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      aria-pressed={on}
                      onClick={() => setSelectedId(item.id)}
                      className={`flex w-full items-center gap-3 px-4 py-3 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-primary/20 ${
                        on ? "bg-primary/5" : "hover:bg-zinc-50"
                      }`}
                    >
                      <span className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-100 ring-1 ring-zinc-200/70">
                        {item.imageUrl ? (
                          <img src={item.imageUrl} alt="" loading="lazy" className="h-full w-full object-contain" />
                        ) : (
                          <ImageOff aria-hidden className="h-4 w-4 text-zinc-400" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13.5px] font-medium">{item.name}</span>
                        <span className="block truncate text-[12px] text-zinc-500">
                          {item.category} · {formatDate(item.createdAt)}
                        </span>
                      </span>
                      <Badge tone={SUBMISSION_TONE[item.state]}>{SUBMISSION_LABEL[item.state]}</Badge>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        {selected ? (
          <SubmissionDetail
            key={selected.id}
            item={selected}
            categoryNames={categories.data ?? []}
            run={run}
            pending={pending}
            onSaved={queue.reload}
            onResolved={() => {
              setSelectedId(null);
              queue.reload();
            }}
          />
        ) : (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white/60 px-6 py-16 text-center text-[13px] text-zinc-500">
            {busy ? "Working…" : "Select a submission to review it."}
          </div>
        )}
      </div>

      <div className="mt-6">
        <SubmissionLimitsCard run={run} pending={pending} />
      </div>
    </>
  );
}

function SubmissionDetail({
  item,
  categoryNames,
  run,
  pending,
  onSaved,
  onResolved,
}: {
  item: PartSubmission;
  categoryNames: string[];
  run: Run;
  pending: string | null;
  onSaved: () => void;
  onResolved: () => void;
}) {
  const uid = useId();
  const listId = `${uid}-cats`;
  const editable = item.state === "pending";
  const [name, setName] = useState(item.name);
  const [size, setSize] = useState(item.size);
  const [partNumbersText, setPartNumbersText] = useState(item.partNumbers.join(", "));
  const [category, setCategory] = useState(item.category ?? "");
  const [target, setTarget] = useState(item.collisionMatches[0] ?? "");
  const [replaceArtwork, setReplaceArtwork] = useState(false);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [reason, setReason] = useState("");
  const busy = pending !== null;

  const edit = {
    name: name.trim(),
    size: size.trim(),
    partNumbers: parsePartNumbers(partNumbersText),
    category: category.trim(),
  };
  const dirty =
    edit.name !== item.name ||
    edit.size !== item.size ||
    !sameList(edit.partNumbers, item.partNumbers) ||
    edit.category !== (item.category ?? "");
  const valid = edit.name.length > 0 && edit.category.length > 0;
  const targetId = target.trim();
  const reasonText = reason.trim();
  const formMatchesSubmitted =
    edit.name === item.submittedName &&
    edit.size === item.submittedSize &&
    sameList(edit.partNumbers, item.submittedPartNumbers);

  const useSubmitted = () => {
    setName(item.submittedName);
    setSize(item.submittedSize);
    setPartNumbersText(item.submittedPartNumbers.join(", "));
  };

  const saveEdits = (e: FormEvent) => {
    e.preventDefault();
    if (!editable || !dirty || !valid || busy) return;
    void run(`sub-edit:${item.id}`, () => editSubmission(item.id, edit).then(onSaved), "Submission saved.");
  };

  const approve = () => {
    if (!editable || dirty || busy) return;
    void run(`sub-approve:${item.id}`, () => approveSubmissionNew(item.id).then(onResolved), `${item.name} added to the catalog.`);
  };

  const runMerge = () => {
    setConfirmMerge(false);
    if (!editable || dirty || busy || !targetId) return;
    void run(
      `sub-merge:${item.id}`,
      () => mergeSubmission(item.id, { targetPartId: targetId, replaceArtwork }).then(onResolved),
      `Merged ${item.name} into ${targetId}.`,
    );
  };

  const reject = (e: FormEvent) => {
    e.preventDefault();
    if (!editable || !reasonText || busy) return;
    void run(`sub-reject:${item.id}`, () => rejectSubmission(item.id, reasonText).then(onResolved), "Submission rejected.");
  };

  const stateBadge = <Badge tone={SUBMISSION_TONE[item.state]}>{SUBMISSION_LABEL[item.state]}</Badge>;

  return (
    <Card labelledBy={`${uid}-title`}>
      <div className="flex flex-col gap-5 p-4 xl:flex-row">
        <figure className="w-full shrink-0 xl:w-56">
          <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl bg-zinc-100 ring-1 ring-zinc-200/70">
            {item.imageUrl ? (
              <img
                src={item.imageUrl}
                alt={`Submitted artwork for ${item.submittedName}`}
                loading="lazy"
                className="h-full w-full object-contain p-2"
              />
            ) : (
              <span className="flex flex-col items-center gap-1.5 text-[12px] text-zinc-500">
                <ImageOff aria-hidden className="h-5 w-5" />
                No image submitted
              </span>
            )}
          </div>
          <figcaption className="mt-2 text-[12px] text-zinc-500">
            Submitted {formatDate(item.createdAt)} by <span className="break-all font-mono">{item.submitterId}</span>
          </figcaption>
        </figure>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id={`${uid}-title`} className="min-w-0 truncate text-[17px] font-semibold tracking-tight">
              {item.name}
            </h3>
            {stateBadge}
          </div>
          {item.state === "rejected" && item.rejectionReason && (
            <p className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-[12.5px] text-red-700 ring-1 ring-red-200/70">
              Rejected: {item.rejectionReason}
            </p>
          )}

          {editable ? (
            <form aria-label="Edit submission" onSubmit={saveEdits} noValidate className="mt-4 grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 sm:col-span-2 xl:col-span-1">
                <label htmlFor={`${uid}-name`} className="mb-1 block text-[12px] font-medium text-zinc-600">
                  Name
                </label>
                <input id={`${uid}-name`} value={name} disabled={busy} onChange={(e) => setName(e.target.value)} className={fieldClass} />
              </div>
              <div className="min-w-0 sm:col-span-2 xl:col-span-1">
                <label htmlFor={`${uid}-size`} className="mb-1 block text-[12px] font-medium text-zinc-600">
                  Size
                </label>
                <input id={`${uid}-size`} value={size} disabled={busy} onChange={(e) => setSize(e.target.value)} className={fieldClass} />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-parts`} className="mb-1 block text-[12px] font-medium text-zinc-600">
                  Part numbers
                </label>
                <input
                  id={`${uid}-parts`}
                  value={partNumbersText}
                  disabled={busy}
                  onChange={(e) => setPartNumbersText(e.target.value)}
                  placeholder="Separate with commas"
                  className={fieldClass}
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-cat`} className="mb-1 block text-[12px] font-medium text-zinc-600">
                  Category
                </label>
                <input
                  id={`${uid}-cat`}
                  value={category}
                  disabled={busy}
                  list={listId}
                  onChange={(e) => setCategory(e.target.value)}
                  className={fieldClass}
                />
                <datalist id={listId}>
                  {categoryNames.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 sm:col-span-2">
                {!formMatchesSubmitted && (
                  <button type="button" onClick={useSubmitted} disabled={busy} className={btnSecondary}>
                    Use submitted values
                  </button>
                )}
                {busy && pending === `sub-edit:${item.id}` && <Spinner />}
                <button type="submit" disabled={busy || !dirty || !valid} className={btnPrimary}>
                  Save changes
                </button>
              </div>
            </form>
          ) : (
            <dl className="mt-4 grid gap-3 sm:grid-cols-2">
              {[
                ["Name", item.name],
                ["Size", item.size || "—"],
                ["Part numbers", item.partNumbers.join(", ") || "—"],
                ["Category", item.category || "—"],
              ].map(([term, value]) => (
                <div key={term} className="rounded-xl bg-zinc-50 px-3 py-2.5 ring-1 ring-zinc-200/70">
                  <dt className="text-[12px] text-zinc-500">{term}</dt>
                  <dd className="mt-0.5 break-words text-[13.5px]">{value}</dd>
                </div>
              ))}
            </dl>
          )}

          {editable && item.collisionMatches.length > 0 && (
            <div className="mt-4 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200/70">
              <p className="text-[12.5px] font-semibold text-amber-900">Possible catalog matches</p>
              <ul className="mt-1.5 flex flex-wrap gap-1.5">
                {item.collisionMatches.map((partId) => (
                  <li key={partId}>
                    <button
                      type="button"
                      onClick={() => setTarget(partId)}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-md bg-white px-2 py-1 text-[12px] text-amber-900 ring-1 ring-amber-200 transition hover:bg-amber-100/60 disabled:opacity-40"
                    >
                      <span className="font-mono">{partId}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {editable && (
            <div className="mt-5 divide-y divide-zinc-100 border-t border-zinc-100">
              <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-semibold">Approve as new</p>
                  <p className="text-[12px] text-zinc-500">Adds this submission to the catalog as a new part.</p>
                </div>
                <button type="button" onClick={approve} disabled={busy || dirty} className={btnPrimary}>
                  {pending === `sub-approve:${item.id}` ? <Spinner /> : <Check aria-hidden className="h-4 w-4" />}
                  Approve as new
                </button>
              </div>

              <div className="py-4">
                <p className="text-[13.5px] font-semibold">Merge into a catalog part</p>
                <p className="mb-3 text-[12px] text-zinc-500">Use a part that already exists in the catalog.</p>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <div>
                    <label htmlFor={`${uid}-target`} className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-zinc-600">
                      <Link aria-hidden className="h-3.5 w-3.5" />
                      Target part ID
                    </label>
                    <input
                      id={`${uid}-target`}
                      value={target}
                      disabled={busy}
                      onChange={(e) => setTarget(e.target.value)}
                      placeholder="e.g. 3001"
                      className={`${fieldClass} font-mono`}
                    />
                  </div>
                  <label className="flex h-9 items-center gap-2 text-[13px] font-medium">
                    <input
                      type="checkbox"
                      checked={replaceArtwork}
                      disabled={busy}
                      onChange={(e) => setReplaceArtwork(e.target.checked)}
                      className="h-4 w-4 rounded accent-primary"
                    />
                    Replace current artwork
                  </label>
                </div>
                <div className="mt-3 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setConfirmMerge(true)}
                    disabled={busy || dirty || !targetId}
                    className={btnSecondary}
                  >
                    {pending === `sub-merge:${item.id}` ? <Spinner /> : <GitMerge aria-hidden className="h-4 w-4" />}
                    Merge…
                  </button>
                </div>
                {confirmMerge && (
                  <ConfirmBox
                    title={`Merge into ${targetId}?`}
                    body={
                      replaceArtwork
                        ? `Replaces the current artwork on ${targetId} with this submission’s image.`
                        : `Merges this submission into ${targetId}. The current artwork is kept.`
                    }
                    actionLabel="Merge"
                    destructive={replaceArtwork}
                    onCancel={() => setConfirmMerge(false)}
                    onConfirm={runMerge}
                  />
                )}
              </div>

              <form onSubmit={reject} aria-label="Reject submission" noValidate className="py-4">
                <label htmlFor={`${uid}-reason`} className="mb-1 block text-[13.5px] font-semibold">
                  Reject
                </label>
                <p className="mb-2 text-[12px] text-zinc-500">The submitter sees this reason.</p>
                <textarea
                  id={`${uid}-reason`}
                  value={reason}
                  disabled={busy}
                  onChange={(e) => setReason(e.target.value)}
                  className={textareaClass}
                />
                <div className="mt-2 flex justify-end">
                  <button type="submit" disabled={busy || !reasonText} className={btnGhostDanger}>
                    {pending === `sub-reject:${item.id}` ? <Spinner /> : <X aria-hidden className="h-4 w-4" />}
                    Reject submission
                  </button>
                </div>
              </form>

              {dirty && (
                <p role="status" className="pt-3 text-[12px] text-amber-800">
                  Save your changes before approving or merging.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function SubmissionLimitsCard({ run, pending }: { run: Run; pending: string | null }) {
  const uid = useId();
  const limits = useAsync(getSubmissionLimits, []);
  const key = "sub-limits";
  const save = (next: SubmissionLimits) =>
    run(key, () => setSubmissionLimits(next).then(limits.reload), "Submission limits saved.");

  return (
    <Card labelledBy={`${uid}-limits`}>
      <div className="border-b border-zinc-100 px-4 py-3">
        <h3 id={`${uid}-limits`} className="text-[14px] font-semibold">
          Submission limits
        </h3>
        <p className="text-[12px] text-zinc-500">Applies to new submissions from members.</p>
      </div>
      <ListStatus loading={limits.loading && !limits.data} error={limits.error} label="limits" onRetry={limits.reload} />
      {limits.data && (
        <SubmissionLimitsForm
          key={`${limits.data.pendingPerMember}:${limits.data.dailyPerMember}:${limits.data.imageBytes}`}
          limits={limits.data}
          disabled={pending !== null}
          busy={pending === key}
          onSave={(next) => void save(next)}
        />
      )}
    </Card>
  );
}

// Mirrors the server bounds for submission limits; the server enforces them again.
const SUB_LIMIT_MAX = 1000;
const SUB_IMAGE_MB_MAX = ARTWORK_MAX_BYTES / 1_000_000;

function SubmissionLimitsForm({
  limits,
  disabled,
  busy,
  onSave,
}: {
  limits: SubmissionLimits;
  disabled: boolean;
  busy: boolean;
  onSave: (next: SubmissionLimits) => void;
}) {
  const uid = useId();
  const [pending, setPending] = useState(String(limits.pendingPerMember));
  const [daily, setDaily] = useState(String(limits.dailyPerMember));
  const [mb, setMb] = useState(String(limits.imageBytes / 1_000_000));
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const p = Number(pending);
    const d = Number(daily);
    const size = Number(mb);
    const countOk = (n: number) => Number.isInteger(n) && n >= 1 && n <= SUB_LIMIT_MAX;
    if (!countOk(p) || !countOk(d)) {
      setError(`Limits must be whole numbers from 1 to ${SUB_LIMIT_MAX.toLocaleString()}.`);
      return;
    }
    if (!(size > 0 && size <= SUB_IMAGE_MB_MAX)) {
      setError(`Image size must be above 0 and up to ${SUB_IMAGE_MB_MAX} MB.`);
      return;
    }
    setError(null);
    onSave({ pendingPerMember: p, dailyPerMember: d, imageBytes: Math.round(size * 1_000_000) });
  };

  const fields: { id: string; label: string; value: string; set: (v: string) => void; mode: "numeric" | "decimal" }[] = [
    { id: `${uid}-pending`, label: "Pending per member", value: pending, set: setPending, mode: "numeric" },
    { id: `${uid}-daily`, label: "Per day per member", value: daily, set: setDaily, mode: "numeric" },
    { id: `${uid}-mb`, label: "Image size (MB)", value: mb, set: setMb, mode: "decimal" },
  ];

  return (
    <form
      aria-label="Submission limits form"
      onSubmit={submit}
      noValidate
      className="grid gap-3 px-4 py-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end"
    >
      {fields.map((f) => (
        <div key={f.id}>
          <label htmlFor={f.id} className="mb-1 block text-[13px] font-semibold text-zinc-700">
            {f.label}
          </label>
          <input
            id={f.id}
            inputMode={f.mode}
            value={f.value}
            onChange={(e) => f.set(e.target.value)}
            disabled={disabled}
            className={fieldClass}
          />
        </div>
      ))}
      <button type="submit" disabled={disabled} className={btnPrimary}>
        {busy && <Spinner />}
        Save limits
      </button>
      {error && (
        <p role="alert" className="text-[13px] text-red-700 sm:col-span-4">
          {error}
        </p>
      )}
    </form>
  );
}

/* ---------------------------------------------------------------- activity */

const activityTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function ActivityTab() {
  const audit = useAsync(() => listAudit().then((r) => r.events), []);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<Notice>(null);
  const [reverting, setReverting] = useState<string | null>(null);

  const needle = q.trim().toLowerCase();
  const events: AdminAuditEvent[] = (audit.data ?? []).filter((e) =>
    [e.actor, e.action, e.target].some((v) => v.toLowerCase().includes(needle)),
  );

  const onSearch = (value: string) => {
    setQ(value);
    setPage(1);
  };

  const revert = async (e: AdminAuditEvent) => {
    if (reverting) return;
    const ok = window.confirm(
      `Revert "${e.action}" on ${e.target}? The values this change replaced will be restored. The revert is logged as a new entry.`,
    );
    if (!ok) return;
    setReverting(String(e.id));
    setNotice(null);
    try {
      await revertAudit(e.id);
      setNotice({ kind: "status", text: `Reverted ${e.target}.` });
      audit.reload();
    } catch (err) {
      setNotice({ kind: "error", text: messageOf(err) });
    } finally {
      setReverting(null);
    }
  };

  return (
    <>
      <Toolbar id="admin-activity-heading" title="Activity">
        <SearchField label="Search activity" value={q} onChange={onSearch} />
        <button type="button" onClick={audit.reload} disabled={audit.loading} className={btnSecondary}>
          {audit.loading ? <Spinner /> : <RefreshCw aria-hidden className="h-4 w-4" />}
          Refresh
        </button>
      </Toolbar>
      <NoticeBar notice={notice} onDismiss={() => setNotice(null)} />
      <Card labelledBy="admin-activity-heading">
        <ListStatus loading={audit.loading && !audit.data} error={audit.error} label="activity" onRetry={audit.reload} />
        {!audit.loading && !audit.error && events.length === 0 && <Empty>No activity matches this search.</Empty>}
        {events.length > 0 && (
          <ul className="divide-y divide-zinc-100" aria-label="Audit events">
            {clientPage(events, page).map((e) => (
              <li key={String(e.id)} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5">
                <span className="text-[13.5px] font-medium">{e.action}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-600">{e.target}</span>
                <span className="text-[12px] text-zinc-500">{e.actor}</span>
                <time dateTime={e.createdAt} className="w-full text-[12px] text-zinc-400 sm:w-auto">
                  {formatActivityTime(e.createdAt)}
                </time>
                <button
                  type="button"
                  onClick={() => revert(e)}
                  disabled={!e.revertible || reverting !== null}
                  title={
                    e.revertible
                      ? "Restore the values this change replaced"
                      : "Recorded before revert support; no previous values were stored"
                  }
                  aria-label={`Revert ${e.action} on ${e.target}`}
                  className={btnRevert}
                >
                  {reverting === String(e.id) ? <Spinner /> : <RotateCcw aria-hidden className="h-3.5 w-3.5" />}
                  Revert
                </button>
              </li>
            ))}
          </ul>
        )}
        <Pager page={page} total={events.length} onPage={setPage} />
      </Card>
    </>
  );
}


function formatActivityTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : activityTime.format(d);
}
