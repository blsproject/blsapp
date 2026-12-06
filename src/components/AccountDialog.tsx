import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CloudCheck,
  FolderOpen,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TipJar } from "@/components/SupportDialogs";
import { DEFAULT_SETTINGS, type QueueItem, type Settings } from "@/lib/label";
import {
  AccountError,
  cleanQueue,
  createSet,
  deleteSet,
  getSet,
  initials,
  listSets,
  renameSet,
  sendVerificationEmail,
  verifyEmailCode,
  signIn,
  signUp,
  updateSet,
  type LabelSetSummary,
  type Member,
} from "@/lib/account";
import type { useAccountSync } from "@/lib/useAccountSync";

type Account = ReturnType<typeof useAccountSync>;

const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
};

const timeAgo = (d: Date) => {
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

export function AccountAvatar({ account, className }: { account: Account; className?: string }) {
  const m = account.member;
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-white",
        className,
      )}
      aria-hidden
    >
      {m ? initials(m) : "?"}
      {m && account.status === "error" && (
        <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" />
      )}
    </span>
  );
}

export function AccountDialog(props: {
  open: boolean;
  onClose: () => void;
  account: Account;
  settings: Settings;
  queue: QueueItem[];
  onOpenSet: (settings: Settings, queue: QueueItem[]) => void;
  notify: (message: string) => void;
}) {
  return props.open ? <Dialog {...props} /> : null;
}

function Dialog({
  onClose,
  account,
  settings,
  queue,
  onOpenSet,
  notify,
}: Parameters<typeof AccountDialog>[0]) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div
        className="absolute inset-0 bg-zinc-950/45 backdrop-blur-sm animate-in fade-in duration-150"
        onClick={onClose}
        aria-hidden
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-title"
        className="relative flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl ring-1 ring-black/10 animate-in fade-in slide-in-from-bottom-2 duration-200 sm:max-h-[88dvh] sm:rounded-2xl sm:zoom-in-95"
      >
        <div className="flex items-center gap-3 border-b border-zinc-200/80 px-5 py-3.5">
          <h2 id="account-title" className="flex-1 text-[16px] font-semibold tracking-tight">
            {account.member ? "Your Account" : "My Account"}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 transition hover:bg-zinc-200 hover:text-zinc-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {account.member ? (
            <MemberView
              account={account}
              settings={settings}
              queue={queue}
              onOpenSet={onOpenSet}
              notify={notify}
              onClose={onClose}
            />
          ) : (
            <AuthForm account={account} />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------- signed out ----------------

function TextField(props: {
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  autoFocus?: boolean;
  placeholder?: string;
  minLength?: number;
  required?: boolean;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12px] font-medium text-zinc-600">{props.label}</span>
      <input
        type={props.type ?? "text"}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        autoComplete={props.autoComplete}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        minLength={props.minLength}
        required={props.required}
        className="h-11 w-full rounded-xl border border-zinc-200 bg-zinc-50/60 px-3.5 text-[15px] outline-none transition placeholder:text-zinc-400 focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary/15"
      />
      {props.hint && <span className="mt-1 block text-[11px] text-zinc-500">{props.hint}</span>}
    </label>
  );
}

function AuthForm({ account }: { account: Account }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    if (mode === "signup" && !name.trim()) {
      setError("Enter your name to create an account.");
      return;
    }
    if (mode === "signup" && password.length < 8) {
      setError("Use at least 8 characters for your password.");
      return;
    }
    setBusy(true);
    try {
      const member = mode === "signin" ? await signIn(email, password) : await signUp(name, email, password);
      account.signedIn(member);
    } catch (err) {
      setError(errorText(err));
      if (err instanceof AccountError && err.code?.startsWith("USER_ALREADY_EXISTS")) setMode("signin");
    } finally {
      setBusy(false);
    }
  };

  const benefits: [string, string][] = [
    ["Full catalog", "Browse and label over 20,000 parts with images."],
    ["Your own artwork", "Upload an image or SVG to make custom labels."],
    ["Saved automatically", "Your labels and print preferences follow you to any device."],
    ["Saved Sets", "Keep a set of labels for each bin, drawer or project and reopen it anytime."],
  ];

  return (
    <div className="px-5 pb-6 pt-4">
      <div role="tablist" aria-label="Account" className="mb-5 grid grid-cols-2 rounded-xl bg-zinc-100 p-1">
        {(
          [
            ["signin", "Sign In"],
            ["signup", "Create Account"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            onClick={() => {
              setMode(value);
              setError(null);
            }}
            className={cn(
              "h-9 rounded-[9px] text-[13px] font-semibold transition",
              mode === value ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-500 hover:text-zinc-800",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="space-y-3.5" noValidate={false}>
        {mode === "signup" && (
          <TextField label="Name" value={name} onChange={setName} autoComplete="name" placeholder="Your name" required />
        )}
        <TextField
          label="Email"
          type="email"
          value={email}
          onChange={setEmail}
          autoComplete="email"
          autoFocus
          required
          placeholder="you@example.com"
        />
        <TextField
          label="Password"
          type="password"
          value={password}
          onChange={setPassword}
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          required
          minLength={mode === "signup" ? 8 : undefined}
          hint={mode === "signup" ? "At least 8 characters." : undefined}
        />
        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || !email || !password}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 disabled:opacity-40"
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          {mode === "signin" ? "Sign In" : "Create Account"}
        </button>
      </form>

      <h3 className="mt-6 border-t border-zinc-200/70 pt-5 text-[13px] font-semibold text-zinc-900">Account Benefits:</h3>
      <ul className="mt-3 space-y-3">
        {benefits.map(([title, body]) => (
          <li key={title} className="flex gap-3">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Check className="h-3 w-3" strokeWidth={3} />
            </span>
            <span className="text-[13px] leading-snug text-zinc-600">
              <span className="font-semibold text-zinc-900">{title}.</span> {body}
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[11.5px] leading-relaxed text-zinc-500">
        You can keep using Brick Label Studio without an account. Labels then stay on this device only.
      </p>
    </div>
  );
}

// ---------------- signed in ----------------

function SyncLine({ account }: { account: Account }) {
  const { status, savedAt } = account;
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  let icon: ReactNode = <CloudCheck className="h-4 w-4 text-emerald-600" />;
  let text = savedAt ? `Labels and preferences saved ${timeAgo(savedAt)}` : "Labels and preferences saved";
  if (status === "loading") {
    icon = <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />;
    text = "Loading your saved labels…";
  } else if (status === "saving") {
    icon = <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />;
    text = "Saving…";
  } else if (status === "error") {
    icon = <AlertCircle className="h-4 w-4 text-amber-600" />;
    text = "Couldn’t save. Retrying…";
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 rounded-xl bg-zinc-50 px-3 py-2.5 text-[12.5px] text-zinc-600 ring-1 ring-zinc-200/70"
    >
      {icon}
      <span className="flex-1">{text}</span>
      {status === "error" && (
        <button type="button" onClick={account.retry} className="font-semibold text-primary hover:underline">
          Retry
        </button>
      )}
    </div>
  );
}

const defaultSetName = () =>
  `Label Set · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

type Pending = { id: string; kind: "open" | "update" | "delete" | "rename" } | null;

function VerificationNotice({ member }: { member: Member }) {
  const [sendState, setSendState] = useState<{ status: "idle" | "sending" | "sent" | "error"; message?: string }>({
    status: "idle",
  });

  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [verifyError, setVerifyError] = useState("");

  if (member.emailVerified === undefined) return null;
  if (member.emailVerified || verified) {
    return (
      <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-emerald-700">
        <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />
        Email verified
      </p>
    );
  }

  const sending = sendState.status === "sending";
  const send = async () => {
    if (sending) return;
    setSendState({ status: "sending" });
    try {
      await sendVerificationEmail(member.email);
      setSendState({ status: "sent" });
    } catch (e) {
      setSendState({ status: "error", message: `Couldn’t send the verification email. ${errorText(e)}` });
    }
  };

  return (
    <div className="rounded-xl bg-amber-50 px-3 py-2.5 ring-1 ring-amber-200/70">
      <div className="flex items-center gap-2 text-[12.5px] text-amber-800">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
        <span className="flex-1">Email not verified</span>
        <button
          type="button"
          disabled={sending}
          onClick={send}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-semibold text-amber-900 ring-1 ring-amber-300 transition hover:bg-amber-100 disabled:opacity-50"
        >
          {sending && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
          {sending ? "Sending…" : "Send Verification Email"}
        </button>
      </div>
      {sendState.status === "sent" && (
        <p role="status" className="mt-2 text-[12px] leading-snug text-amber-900">
          Verification code sent to {member.email}. Check your inbox and spam folder, then enter it below.
        </p>
      )}
      <form className="mt-3" onSubmit={async (event) => {
        event.preventDefault();
        if (verifying || sending) return;
        setVerifyError("");
        setVerifying(true);
        try {
          await verifyEmailCode(member.email, code);
          setCode("");
          setVerified(true);
        } catch (e) {
          setVerifyError(errorText(e));
        } finally {
          setVerifying(false);
        }
      }}>
        <label className="block text-[12px] font-medium text-amber-900" htmlFor="email-verification-code">Verification code</label>
        <div className="mt-1 flex gap-2">
          <input id="email-verification-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required
            value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} disabled={verifying || sending}
            aria-describedby={verifyError ? "email-verification-error" : undefined}
            className="min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-3 py-2 tracking-widest text-zinc-900" />
          <button type="submit" disabled={verifying || sending || code.length !== 6}
            className="rounded-lg bg-primary px-3 py-2 text-sm text-white disabled:opacity-50">
            {verifying ? "Verifying…" : "Verify Email"}
          </button>
        </div>
        {verifyError && <p id="email-verification-error" role="alert" className="mt-2 text-[12px] text-red-700">{verifyError}</p>}
      </form>
      {sendState.status === "error" && (
        <p role="alert" className="mt-2 text-[12px] leading-snug text-red-700">
          {sendState.message}
        </p>
      )}
    </div>
  );
}

function MemberView({
  account,
  settings,
  queue,
  onOpenSet,
  notify,
  onClose,
}: {
  account: Account;
  settings: Settings;
  queue: QueueItem[];
  onOpenSet: (settings: Settings, queue: QueueItem[]) => void;
  notify: (message: string) => void;
  onClose: () => void;
}) {
  const member = account.member!;
  const [sets, setSets] = useState<LabelSetSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newName, setNewName] = useState(defaultSetName);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [renameValue, setRenameValue] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const labelCount = queue.reduce((n, i) => n + i.qty, 0);

  const [reloadKey, setReloadKey] = useState(0);
  const refresh = () => {
    setLoadError(null);
    setReloadKey((k) => k + 1);
  };

  useEffect(() => {
    let live = true;
    listSets()
      .then((rows) => {
        if (!live) return;
        setSets(rows);
        setLoadError(null);
      })
      .catch((e) => {
        if (live) setLoadError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [reloadKey, account.setsVersion]);

  const run = async (id: string, job: () => Promise<void>) => {
    setBusyId(id);
    setError(null);
    try {
      await job();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  };

  const saveNew = (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name || !queue.length) return;
    run("new", async () => {
      const created = await createSet(name, settings, cleanQueue(queue));
      setSets((s) => [created, ...(s ?? [])]);
      setNewName(defaultSetName());
      notify(`Saved “${created.name}”`);
    });
  };

  const openSet = (set: LabelSetSummary) =>
    run(set.id, async () => {
      const full = await getSet(set.id);
      onOpenSet({ ...DEFAULT_SETTINGS, ...full.settings } as Settings, cleanQueue(full.queue));
      setPending(null);
      notify(`Opened “${full.name}”`);
      onClose();
    });

  const overwrite = (set: LabelSetSummary) =>
    run(set.id, async () => {
      const updated = await updateSet(set.id, set.name, settings, cleanQueue(queue));
      setSets((s) => [updated, ...(s ?? []).filter((x) => x.id !== set.id)]);
      setPending(null);
      notify(`Updated “${updated.name}”`);
    });

  const rename = (set: LabelSetSummary) => {
    const name = renameValue.trim();
    if (!name || name === set.name) {
      setPending(null);
      return;
    }
    run(set.id, async () => {
      const updated = await renameSet(set.id, name);
      setSets((s) => (s ?? []).map((x) => (x.id === set.id ? updated : x)));
      setPending(null);
    });
  };

  const remove = (set: LabelSetSummary) =>
    run(set.id, async () => {
      await deleteSet(set.id);
      setSets((s) => (s ?? []).filter((x) => x.id !== set.id));
      setPending(null);
      notify(`Deleted “${set.name}”`);
    });

  return (
    <div className="space-y-5 px-5 pb-6 pt-4">
      <div className="flex items-center gap-3">
        <AccountAvatar account={account} className="h-11 w-11 text-[15px]" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{member.name || member.email.split("@")[0]}</p>
          <p className="truncate text-[12.5px] text-zinc-500">{member.email}</p>
        </div>
        <button
          type="button"
          disabled={signingOut}
          onClick={async () => {
            setSigningOut(true);
            await account.signOut();
            notify("Signed out");
            onClose();
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium text-zinc-600 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900 disabled:opacity-50"
        >
          {signingOut ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LogOut className="h-3.5 w-3.5" />}
          Sign Out
        </button>
      </div>

      <VerificationNotice member={member} />

      <SyncLine account={account} />

      <TipJar />

      <section aria-labelledby="sets-title">
        <div className="mb-2 flex items-baseline justify-between">
          <h3 id="sets-title" className="text-[14px] font-semibold">
            Saved Sets
          </h3>
          {sets && sets.length > 0 && <span className="text-[12px] text-zinc-500">{sets.length}</span>}
        </div>

        <form onSubmit={saveNew} className="flex gap-2">
          <label className="sr-only" htmlFor="new-set-name">
            Set Name
          </label>
          <input
            id="new-set-name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            maxLength={80}
            placeholder="Set name"
            className="h-10 min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50/60 px-3 text-[14px] outline-none transition focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary/15"
          />
          <button
            type="submit"
            disabled={!queue.length || !newName.trim() || busyId === "new"}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-[13px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 disabled:opacity-40"
          >
            {busyId === "new" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Save Current
          </button>
        </form>
        <p className="mt-1.5 text-[11.5px] text-zinc-500">
          {queue.length
            ? `Saves your ${labelCount} current label${labelCount === 1 ? "" : "s"} with today’s print preferences.`
            : "Add labels to print first, then save them as a set."}
        </p>

        {error && (
          <p role="alert" className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            {error}
          </p>
        )}

        <div className="mt-3">
          {sets === null && !loadError && (
            <div className="flex items-center justify-center gap-2 py-8 text-[13px] text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading saved sets…
            </div>
          )}
          {loadError && (
            <div className="rounded-xl bg-zinc-50 px-3 py-4 text-center text-[13px] text-zinc-600">
              {loadError}{" "}
              <button type="button" onClick={refresh} className="font-semibold text-primary hover:underline">
                Try Again
              </button>
            </div>
          )}
          {sets && sets.length === 0 && (
            <div className="rounded-xl border border-dashed border-zinc-200 px-4 py-6 text-center">
              <FolderOpen className="mx-auto h-6 w-6 text-zinc-300" />
              <p className="mt-2 text-[13px] font-medium text-zinc-700">No saved sets yet</p>
              <p className="mt-0.5 text-[12px] text-zinc-500">Save a set for each bin, drawer or build.</p>
            </div>
          )}
          {sets && sets.length > 0 && (
            <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl ring-1 ring-zinc-200/80">
              {sets.map((set) => {
                const p = pending?.id === set.id ? pending.kind : null;
                const busy = busyId === set.id;
                return (
                  <li key={set.id} aria-label={set.name} className="bg-white px-3 py-2.5">
                    {p === "rename" ? (
                      <form
                        className="flex gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          rename(set);
                        }}
                      >
                        <input
                          autoFocus
                          aria-label="New Name"
                          value={renameValue}
                          maxLength={80}
                          onChange={(e) => setRenameValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              e.nativeEvent.stopImmediatePropagation();
                              setPending(null);
                            }
                          }}
                          className="h-9 min-w-0 flex-1 rounded-lg border border-zinc-200 px-2.5 text-[14px] outline-none focus:border-primary focus:ring-4 focus:ring-primary/15"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="h-9 rounded-lg bg-primary px-3 text-[13px] font-semibold text-primary-foreground disabled:opacity-40"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setPending(null)}
                          className="h-9 rounded-lg px-2 text-[13px] font-medium text-zinc-500 hover:text-zinc-800"
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[14px] font-medium">{set.name}</p>
                          <p className="text-[11.5px] text-zinc-500">
                            {set.labels} label{set.labels === 1 ? "" : "s"} · {set.parts} part
                            {set.parts === 1 ? "" : "s"} · {shortDate(set.updatedAt)}
                          </p>
                        </div>
                        {busy && <Loader2 className="h-4 w-4 animate-spin text-zinc-400" />}
                        {!p && (
                          <>
                            <IconButton
                              label={`Rename ${set.name}`}
                              onClick={() => {
                                setRenameValue(set.name);
                                setPending({ id: set.id, kind: "rename" });
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </IconButton>
                            <IconButton
                              label={`Update ${set.name} with current labels`}
                              disabled={!queue.length}
                              onClick={() => setPending({ id: set.id, kind: "update" })}
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </IconButton>
                            <IconButton
                              label={`Delete ${set.name}`}
                              danger
                              onClick={() => setPending({ id: set.id, kind: "delete" })}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </IconButton>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                queue.length ? setPending({ id: set.id, kind: "open" }) : openSet(set)
                              }
                              className="ml-0.5 h-8 rounded-lg bg-zinc-900 px-3 text-[12.5px] font-semibold text-white transition hover:bg-zinc-700 disabled:opacity-40"
                            >
                              Open
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    {p && p !== "rename" && (
                      <Confirm
                        busy={busy}
                        danger={p === "delete"}
                        text={
                          p === "open"
                            ? "Replace your current labels and preferences with this set?"
                            : p === "update"
                              ? `Replace this set with your ${labelCount} current label${labelCount === 1 ? "" : "s"} and preferences?`
                              : "Delete this set? This can’t be undone."
                        }
                        action={p === "open" ? "Open Set" : p === "update" ? "Update Set" : "Delete"}
                        onCancel={() => setPending(null)}
                        onConfirm={() => (p === "open" ? openSet(set) : p === "update" ? overwrite(set) : remove(set))}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}

function IconButton({
  label,
  onClick,
  children,
  danger,
  disabled,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-100 disabled:opacity-30",
        danger ? "hover:text-red-600" : "hover:text-zinc-800",
      )}
    >
      {children}
    </button>
  );
}

function Confirm(props: {
  text: string;
  action: string;
  busy: boolean;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="mt-2 rounded-lg bg-zinc-50 px-3 py-2.5 ring-1 ring-zinc-200/70">
      <p className="text-[12.5px] text-zinc-700">{props.text}</p>
      <div className="mt-2 flex justify-end gap-2">
        <button
          type="button"
          onClick={props.onCancel}
          className="h-8 rounded-lg px-3 text-[12.5px] font-medium text-zinc-600 hover:text-zinc-900"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={props.busy}
          onClick={props.onConfirm}
          className={cn(
            "h-8 rounded-lg px-3 text-[12.5px] font-semibold text-white transition disabled:opacity-40",
            props.danger ? "bg-red-600 hover:bg-red-700" : "bg-primary hover:brightness-110",
          )}
        >
          {props.action}
        </button>
      </div>
    </div>
  );
}
