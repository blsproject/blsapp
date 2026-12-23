import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  CloudCheck,
  FolderOpen,
  ImageOff,
  ImagePlus,
  Link2,
  Loader2,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { TipJar } from "@/components/SupportDialogs";
import { DEFAULT_SETTINGS, type QueueItem, type Settings } from "@/lib/label";
import {
  AccountError,
  putSupporterPreferences,
  SUBMISSION_IMAGE_MAX_BYTES,
  SUBMISSION_IMAGE_TYPES,
  cleanQueue,
  createSet,
  createSubmission,
  deleteSet,
  getSet,
  listSets,
  listSubmissions,
  renameSet,
  sendVerificationEmail,
  submissionImageUrl,
  verifyEmailCode,
  signIn,
  signUp,
  updateSet,
  type LabelSetSummary,
  type Member,
  type PartSubmission,
  type SubmissionState,
} from "@/lib/account";
import type { useAccountSync } from "@/lib/useAccountSync";
import { AccountAvatar } from "@/components/AccountAvatar";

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

/**
 * Full account view, shown in place of the parts catalog (same pattern as About,
 * Favorites and Admin). Saved-set opening goes through `onOpenSet`, which updates the
 * app's own settings and queue; those persist to localStorage through the app's effects.
 */
export function AccountPage({ account, settings, queue, onOpenSet, notify, onClose, headingRef }: {
  account: Account;
  settings: Settings;
  queue: QueueItem[];
  onOpenSet: (settings: Settings, queue: QueueItem[]) => void;
  notify: (message: string) => void;
  onClose: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  return (
    <section aria-labelledby="account-heading" className="pb-28">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 py-5">
        <h2
          id="account-heading"
          ref={headingRef}
          tabIndex={-1}
          className="rounded text-xl font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
        >
          {account.member ? "Your Account" : "My Account"}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-9 items-center justify-center rounded-lg px-3 text-base font-normal text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900"
        >
          Back to Label Studio
        </button>
      </div>
      <div className="mx-auto w-full max-w-xl">
        {account.member ? (
          <MemberView account={account} settings={settings} queue={queue} onOpenSet={onOpenSet} notify={notify} onClose={onClose} />
        ) : (
          <AuthForm account={account} />
        )}
      </div>
    </section>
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
  const [benefitsOpen, setBenefitsOpen] = useState(false);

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
    ["Full catalog", "Browse and label over 70,000 parts with images."],
    ["Your own artwork", "Upload an image or SVG to make custom labels."],
    ["Saved automatically", "Your labels and print preferences follow you to any device."],
    ["Saved Sets", "Keep a set of labels for each bin, drawer or project and reopen it anytime."],
    ["Favorites", "Create a list of your favorites. Send them all to print at once."],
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
      <ul id="account-benefits-list" className="mt-3 space-y-3">
        {benefits.slice(0, 3).map(([title, body]) => (
          <li key={title} className="flex gap-3">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Check className="h-3 w-3" strokeWidth={3} />
            </span>
            <span className="text-[13px] leading-snug text-zinc-600">
              <span className="font-semibold text-zinc-900">{title}.</span> {body}
            </span>
          </li>
        ))}
        {benefitsOpen && benefits.slice(3).map(([title, body]) => (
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
      <button
        type="button"
        aria-expanded={benefitsOpen}
        aria-controls="account-benefits-list"
        onClick={() => setBenefitsOpen((open) => !open)}
        className="mt-3 inline-flex items-center gap-1 text-[12px] font-semibold text-primary underline decoration-primary/30 underline-offset-2"
      >
        {benefitsOpen ? "Show fewer benefits" : "See more benefits"}
        <ChevronDown className={`h-4 w-4 transition-transform ${benefitsOpen ? "rotate-180" : ""}`} aria-hidden="true" />
      </button>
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

function VerificationNotice({ member, onVerified }: { member: Member; onVerified: () => void }) {
  const [sendState, setSendState] = useState<{ status: "idle" | "sending" | "sent" | "error"; message?: string }>({
    status: "idle",
  });

  const [code, setCode] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState(false);
  const [verifyError, setVerifyError] = useState("");

  if (member.emailVerified === undefined || member.emailVerified || verified) return null;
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
          onVerified();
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
  const [emailVerified, setEmailVerified] = useState(!!member.emailVerified);
  const [sets, setSets] = useState<LabelSetSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [newName, setNewName] = useState(defaultSetName);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [renameValue, setRenameValue] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [supporterPrefsBusy, setSupporterPrefsBusy] = useState(false);
  const [supporterPrefsError, setSupporterPrefsError] = useState<string | null>(null);
  const [supporterHideBrandLabel, setSupporterHideBrandLabel] = useState(!!member.supporterHideBrandLabel);
  const [supporterHideThanks, setSupporterHideThanks] = useState(!!member.supporterHideThanks);
  const labelCount = queue.reduce((n, i) => n + i.qty, 0);
  const supporter = member.tier === "supporter";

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
          <p className="flex min-w-0 items-center gap-1 text-[12.5px] text-zinc-500">
            <span className="truncate">{member.email}</span>
            {emailVerified && <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700" strokeWidth={3} aria-label="Email verified" />}
          </p>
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

      <VerificationNotice member={member} onVerified={() => setEmailVerified(true)} />

      {supporter ? <section aria-labelledby="supporter-options-title" className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
        <h3 id="supporter-options-title" className="text-[14px] font-semibold text-zinc-900">Supporter options</h3>
        <p className="mt-1 text-[12px] leading-relaxed text-zinc-600">Thanks for supporting Brick Label Studio. Choose which small extras you’d like to hide; these preferences follow your account.</p>
        <div className="mt-3 space-y-2.5">
          <label className="flex items-start gap-2.5 text-[13px] text-zinc-700"><input type="checkbox" className="mt-0.5 accent-primary" checked={supporterHideBrandLabel} disabled={supporterPrefsBusy} onChange={(event) => {
            const next = event.target.checked;
            setSupporterHideBrandLabel(next); setSupporterPrefsBusy(true); setSupporterPrefsError(null);
            void putSupporterPreferences({ hideBrandLabel: next, hideThanks: supporterHideThanks }).then((prefs) => { setSupporterHideBrandLabel(prefs.hideBrandLabel); setSupporterHideThanks(prefs.hideThanks); account.updateMember({ supporterHideBrandLabel: prefs.hideBrandLabel, supporterHideThanks: prefs.hideThanks }); }).catch((e) => { setSupporterHideBrandLabel(!!member.supporterHideBrandLabel); setSupporterPrefsError(errorText(e)); }).finally(() => setSupporterPrefsBusy(false));
          }} /><span>Hide the “Printed at BrickLabelStudio.com” label at the end of exported sheets</span></label>
          <label className="flex items-start gap-2.5 text-[13px] text-zinc-700"><input type="checkbox" className="mt-0.5 accent-primary" checked={supporterHideThanks} disabled={supporterPrefsBusy} onChange={(event) => {
            const next = event.target.checked;
            setSupporterHideThanks(next); setSupporterPrefsBusy(true); setSupporterPrefsError(null);
            void putSupporterPreferences({ hideBrandLabel: supporterHideBrandLabel, hideThanks: next }).then((prefs) => { setSupporterHideBrandLabel(prefs.hideBrandLabel); setSupporterHideThanks(prefs.hideThanks); account.updateMember({ supporterHideBrandLabel: prefs.hideBrandLabel, supporterHideThanks: prefs.hideThanks }); }).catch((e) => { setSupporterHideThanks(!!member.supporterHideThanks); setSupporterPrefsError(errorText(e)); }).finally(() => setSupporterPrefsBusy(false));
          }} /><span>Hide the donation request shown after exporting labels</span></label>
        </div>
        {supporterPrefsError && <p role="alert" className="mt-2 text-[12px] text-red-700">{supporterPrefsError}</p>}
      </section> : <p className="rounded-xl bg-zinc-50 p-3 text-[12px] leading-relaxed text-zinc-600"><strong className="font-semibold text-zinc-800">Free member.</strong> Supporter options for these small extras are available to supporter accounts. Your membership status is assigned by Brick Label Studio administrators.</p>}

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

      <SubmissionsSection notify={notify} />
    </div>
  );
}

// ---------------- part submissions ----------------

type SubmissionField = "name" | "size" | "partNumber" | "alternates" | "image";

const SUBMISSION_FIELD_ID: Record<SubmissionField, string> = {
  name: "submission-name",
  size: "submission-size",
  partNumber: "submission-part-number",
  alternates: "submission-alternates",
  image: "submission-image",
};

const PART_NUMBER_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_ALTERNATE_NUMBERS = 19; // plus the primary number, 20 in total

const STATUS_STYLE: Record<SubmissionState, { label: string; className: string; Icon: LucideIcon }> = {
  pending: { label: "Awaiting review", className: "bg-amber-50 text-amber-800 ring-amber-600/20", Icon: Clock },
  approved: { label: "Accepted", className: "bg-emerald-50 text-emerald-800 ring-emerald-600/20", Icon: CheckCircle2 },
  merged: { label: "Matched to a part", className: "bg-sky-50 text-sky-800 ring-sky-600/20", Icon: Link2 },
  rejected: { label: "Not accepted", className: "bg-zinc-100 text-zinc-600 ring-zinc-500/20", Icon: XCircle },
};

const dateTime = (iso: string | null) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const imageProblem = (file: File): string | null => {
  if (!(SUBMISSION_IMAGE_TYPES as readonly string[]).includes(file.type)) return "Upload a PNG, JPEG or WebP image.";
  if (file.size > SUBMISSION_IMAGE_MAX_BYTES) return "Image must be 5 MB or smaller.";
  return null;
};

function SubmissionsSection({ notify }: { notify: (message: string) => void }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PartSubmission[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    listSubmissions()
      .then((res) => {
        if (!live) return;
        setItems(res.items);
        setLoadError(null);
      })
      .catch((e) => {
        if (live) setLoadError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [attempt]);

  return (
    <section aria-labelledby="submissions-title">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 id="submissions-title" className="text-[14px] font-semibold">
          Part Submissions
        </h3>
        {items && items.length > 0 && <span className="text-[12px] text-zinc-500">{items.length}</span>}
      </div>

      <button
        type="button"
        aria-expanded={open}
        aria-controls="submission-form"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 hover:text-zinc-900"
      >
        {open ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        {open ? "Close" : "Submit a Missing Part"}
      </button>
      <p className="mt-1.5 text-[11.5px] text-zinc-500">
        Can’t find a part? Send a photo and the part number for review.
      </p>

      {open && (
        <SubmissionForm
          onSubmitted={() => {
            setAttempt((n) => n + 1);
            notify("Submission sent for review");
          }}
        />
      )}

      <div className="mt-3">
        {items === null && !loadError && (
          <div className="flex items-center justify-center gap-2 py-6 text-[13px] text-zinc-500" role="status">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading submissions…
          </div>
        )}
        {loadError && (
          <div role="alert" className="rounded-xl bg-zinc-50 px-3 py-4 text-center text-[13px] text-zinc-600">
            {loadError}{" "}
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                setAttempt((n) => n + 1);
              }}
              className="font-semibold text-primary hover:underline"
            >
              Try Again
            </button>
          </div>
        )}
        {items && items.length === 0 && (
          <div className="rounded-xl border border-dashed border-zinc-200 px-4 py-5 text-center">
            <p className="text-[13px] font-medium text-zinc-700">No submissions yet</p>
            <p className="mt-0.5 text-[12px] text-zinc-500">Parts you send in will appear here with their status.</p>
          </div>
        )}
        {items && items.length > 0 && (
          <ul className="divide-y divide-zinc-100 overflow-hidden rounded-xl ring-1 ring-zinc-200/80">
            {items.map((s) => (
              <SubmissionRow key={s.id} item={s} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function SubmissionRow({ item }: { item: PartSubmission }) {
  const [thumbFailed, setThumbFailed] = useState(false);
  const status = STATUS_STYLE[item.state] ?? STATUS_STYLE.pending;
  const submitted = dateTime(item.createdAt);
  const decided = dateTime(item.decidedAt);
  return (
    <li className="flex gap-3 bg-white px-3 py-2.5">
      {thumbFailed ? (
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-400 ring-1 ring-zinc-200/80">
          <ImageOff className="h-5 w-5" aria-hidden />
        </span>
      ) : (
        <img
          src={submissionImageUrl(item.id)}
          alt={`Photo of ${item.name}`}
          loading="lazy"
          decoding="async"
          onError={() => setThumbFailed(true)}
          className="h-14 w-14 shrink-0 rounded-lg object-cover ring-1 ring-zinc-200/80"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <p className="truncate text-[14px] font-medium">{item.name}</p>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset",
              status.className,
            )}
          >
            <status.Icon className="h-3 w-3" aria-hidden />
            {status.label}
          </span>
        </div>
        <p className="mt-0.5 truncate text-[12px] text-zinc-500">
          {item.size}
          {item.partNumbers.length > 0 && ` · ${item.partNumbers.join(", ")}`}
        </p>
        <p className="mt-0.5 text-[11.5px] text-zinc-400">
          {submitted ? `Submitted ${submitted}` : "Submitted"}
          {decided && ` · Decided ${decided}`}
        </p>
      </div>
    </li>
  );
}

function SubmissionForm({ onSubmitted }: { onSubmitted: () => void }) {
  const [name, setName] = useState("");
  const [size, setSize] = useState("");
  const [partNumber, setPartNumber] = useState("");
  const [alternates, setAlternates] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [errors, setErrors] = useState<Partial<Record<SubmissionField, string>>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Object URL for the local preview only; revoked when replaced or unmounted.
  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const pickImage = (picked: File | undefined) => {
    if (!picked) {
      setFile(null);
      return;
    }
    const problem = imageProblem(picked);
    setErrors((e) => ({ ...e, image: problem ?? undefined }));
    setFile(problem ? null : picked);
    if (problem) setFileKey((k) => k + 1);
  };

  const validate = () => {
    const next: Partial<Record<SubmissionField, string>> = {};
    if (!name.trim()) next.name = "Enter the part’s name.";
    if (!size.trim()) next.size = "Enter the part’s size, for example 2 × 4.";
    if (!partNumber.trim()) next.partNumber = "Enter the part number.";
    else if (!PART_NUMBER_PATTERN.test(partNumber.trim()))
      next.partNumber = "Use up to 64 letters, numbers, dots, underscores or hyphens.";
    const alts = parseAlternates(alternates);
    if (alts.some((a) => !PART_NUMBER_PATTERN.test(a)))
      next.alternates = "Alternate numbers use the same format, separated by commas.";
    else if (alts.length > MAX_ALTERNATE_NUMBERS) next.alternates = "Up to 20 part numbers in total.";
    if (!file) next.image = "Add a photo of the part.";
    return next;
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const found = validate();
    setErrors(found);
    setSubmitError(null);
    const first = (Object.keys(found) as SubmissionField[])[0];
    if (first) {
      document.getElementById(SUBMISSION_FIELD_ID[first])?.focus();
      return;
    }
    if (!file) return;
    setSubmitting(true);
    try {
      await createSubmission({ name, size, partNumber, alternateNumbers: alternates, image: file });
      setName("");
      setSize("");
      setPartNumber("");
      setAlternates("");
      setFile(null);
      setFileKey((k) => k + 1);
      onSubmitted();
    } catch (err) {
      setSubmitError(errorText(err));
    } finally {
      setSubmitting(false);
    }
  };

  const fieldClass = (field: SubmissionField) =>
    cn(
      "h-10 w-full min-w-0 rounded-xl border bg-zinc-50/60 px-3 text-[15px] outline-none transition focus:border-primary focus:bg-white focus:ring-4 focus:ring-primary/15 sm:text-[14px]",
      errors[field] ? "border-red-400" : "border-zinc-200",
    );

  const errorId = (field: SubmissionField) => `${SUBMISSION_FIELD_ID[field]}-error`;
  const fieldError = (field: SubmissionField) =>
    errors[field] ? (
      <p id={errorId(field)} className="mt-1 text-[12px] text-red-600">
        {errors[field]}
      </p>
    ) : null;

  return (
    <form
      id="submission-form"
      noValidate
      aria-busy={submitting}
      onSubmit={onSubmit}
      className="mt-3 space-y-3 rounded-xl bg-zinc-50/70 p-3.5 ring-1 ring-zinc-200/70"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={SUBMISSION_FIELD_ID.name} className="mb-1 block text-[12.5px] font-medium text-zinc-700">
            Name
          </label>
          <input
            id={SUBMISSION_FIELD_ID.name}
            value={name}
            maxLength={120}
            autoComplete="off"
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? errorId("name") : undefined}
            onChange={(e) => setName(e.target.value)}
            className={fieldClass("name")}
          />
          {fieldError("name")}
        </div>
        <div>
          <label htmlFor={SUBMISSION_FIELD_ID.size} className="mb-1 block text-[12.5px] font-medium text-zinc-700">
            Size
          </label>
          <input
            id={SUBMISSION_FIELD_ID.size}
            value={size}
            maxLength={80}
            placeholder="e.g. 2 × 4"
            autoComplete="off"
            aria-invalid={!!errors.size}
            aria-describedby={errors.size ? errorId("size") : undefined}
            onChange={(e) => setSize(e.target.value)}
            className={fieldClass("size")}
          />
          {fieldError("size")}
        </div>
        <div>
          <label htmlFor={SUBMISSION_FIELD_ID.partNumber} className="mb-1 block text-[12.5px] font-medium text-zinc-700">
            Part Number
          </label>
          <input
            id={SUBMISSION_FIELD_ID.partNumber}
            value={partNumber}
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!errors.partNumber}
            aria-describedby={errors.partNumber ? errorId("partNumber") : undefined}
            onChange={(e) => setPartNumber(e.target.value)}
            className={cn(fieldClass("partNumber"), "font-mono")}
          />
          {fieldError("partNumber")}
        </div>
        <div>
          <label htmlFor={SUBMISSION_FIELD_ID.alternates} className="mb-1 block text-[12.5px] font-medium text-zinc-700">
            Alternate Numbers <span className="font-normal text-zinc-400">(optional)</span>
          </label>
          <input
            id={SUBMISSION_FIELD_ID.alternates}
            value={alternates}
            placeholder="3001, 3001a"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!errors.alternates}
            aria-describedby={
              errors.alternates ? `submission-alternates-hint ${errorId("alternates")}` : "submission-alternates-hint"
            }
            onChange={(e) => setAlternates(e.target.value)}
            className={cn(fieldClass("alternates"), "font-mono")}
          />
          <p id="submission-alternates-hint" className="mt-1 text-[11.5px] text-zinc-500">
            Separate with commas.
          </p>
          {fieldError("alternates")}
        </div>
      </div>

      <div>
        <p className="mb-1 text-[12.5px] font-medium text-zinc-700" id="submission-image-label">
          Photo
        </p>
        <label
          htmlFor={SUBMISSION_FIELD_ID.image}
          className={cn(
            "flex cursor-pointer items-center gap-3 rounded-xl border border-dashed bg-white p-2.5 transition hover:border-primary/50 focus-within:border-primary focus-within:ring-4 focus-within:ring-primary/15",
            errors.image ? "border-red-400" : "border-zinc-300",
          )}
        >
          {preview ? (
            <img src={preview} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover ring-1 ring-zinc-200" />
          ) : (
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-400">
              <ImagePlus className="h-5 w-5" aria-hidden />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-zinc-800">
              {file ? file.name : "Choose a photo"}
            </span>
            <span className="block text-[12px] text-zinc-500">PNG, JPEG or WebP, up to 5 MB</span>
          </span>
          <input
            key={fileKey}
            id={SUBMISSION_FIELD_ID.image}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-invalid={!!errors.image}
            aria-describedby={errors.image ? errorId("image") : undefined}
            className="sr-only"
            onChange={(e) => pickImage(e.target.files?.[0])}
          />
        </label>
        {fieldError("image")}
      </div>

      {submitError && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2.5 text-[13px] text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {submitError}
        </p>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-[14px] font-semibold text-primary-foreground shadow-sm transition hover:brightness-110 disabled:opacity-60"
      >
        {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        {submitting ? "Sending…" : "Send for Review"}
      </button>
    </form>
  );
}

function parseAlternates(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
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
