import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEFAULT_SETTINGS, type QueueItem, type Settings } from "@/lib/label";
import {
  accountsEnabled,
  cleanQueue,
  createSet,
  currentMember,
  fingerprint,
  getDefault,
  getState,
  putState,
  signOut,
  type Member,
} from "@/lib/account";

/** Which member this device last synced with, and whether it has unsaved edits. */
const META_KEY = "brick-label-studio.account-sync.v1";
const SAVE_DELAY = 800;
const RETRY_DELAY = 5000;

type Meta = { userId: string; dirty: boolean } | null;
export type SyncStatus = "idle" | "loading" | "saving" | "saved" | "error";

function readMeta(): Meta {
  try {
    const raw = localStorage.getItem(META_KEY);
    return raw ? (JSON.parse(raw) as Meta) : null;
  } catch {
    return null;
  }
}

function writeMeta(meta: Meta) {
  try {
    if (meta) localStorage.setItem(META_KEY, JSON.stringify(meta));
    else localStorage.removeItem(META_KEY);
  } catch {
    /* storage unavailable */
  }
}

const snapshot = (settings: Settings, queue: QueueItem[]) => fingerprint({ settings, queue: cleanQueue(queue) });

const deviceSetName = () =>
  `Labels on this device · ${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;

/**
 * Keeps the signed-in member's current labels and preferences in their account.
 *
 * On sign-in the account copy wins, except when this device holds edits for the
 * same member that never reached the server. Labels that would be replaced on a
 * fresh sign-in are first kept as a saved set, so nothing is lost.
 */
export function useAccountSync(opts: {
  settings: Settings;
  queue: QueueItem[];
  apply: (settings: Settings, queue: QueueItem[]) => void;
  notify: (message: string) => void;
}) {
  const { settings, queue } = opts;
  const [enabled, setEnabled] = useState(false);
  const [probed, setProbed] = useState(false);
  const [member, setMember] = useState<Member | null>(null);
  const [status, setStatus] = useState<SyncStatus>("idle");
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [setsVersion, setSetsVersion] = useState(0);

  const latest = useRef({ settings, queue });
  const callbacks = useRef(opts);
  useLayoutEffect(() => {
    latest.current = { settings, queue };
    callbacks.current = opts;
  });
  const hydratedFor = useRef<string | null>(null);
  const synced = useRef<string>("");
  const timer = useRef<number | undefined>(undefined);
  const inflight = useRef(false);
  /** Late-bound so a scheduled retry always calls the current saver. */
  const pushLater = useRef<(userId: string) => void>(() => undefined);

  useEffect(() => {
    let live = true;
    accountsEnabled().then(async (on) => {
      if (!live) return;
      setEnabled(on);
      if (!on) {
        setProbed(true);
        return;
      }
      try {
        const me = await currentMember();
        if (live) setMember(me);
      } catch {
        /* offline: stay signed out locally */
      } finally {
        if (live) setProbed(true);
      }
    }).catch(() => {
      if (live) setProbed(true);
    });
    return () => {
      live = false;
    };
  }, []);

  const push = useCallback(async (userId: string) => {
    window.clearTimeout(timer.current);
    if (inflight.current) {
      timer.current = window.setTimeout(() => pushLater.current(userId), SAVE_DELAY);
      return;
    }
    const { settings: s, queue: q } = latest.current;
    const fp = snapshot(s, q);
    if (fp === synced.current) {
      setStatus("saved");
      return;
    }
    inflight.current = true;
    setStatus("saving");
    try {
      const res = await putState(s, cleanQueue(q));
      synced.current = fp;
      setSavedAt(new Date(res.updatedAt));
      const now = latest.current;
      const clean = snapshot(now.settings, now.queue) === fp;
      writeMeta({ userId, dirty: !clean });
      setStatus(clean ? "saved" : "saving");
      if (!clean) timer.current = window.setTimeout(() => pushLater.current(userId), SAVE_DELAY);
    } catch {
      setStatus("error");
      timer.current = window.setTimeout(() => pushLater.current(userId), RETRY_DELAY);
    } finally {
      inflight.current = false;
    }
  }, []);
  useEffect(() => {
    pushLater.current = push;
  }, [push]);

  // Load the account copy once per signed-in member.
  useEffect(() => {
    if (!member || hydratedFor.current === member.id) return;
    let live = true;
    const userId = member.id;
    setStatus("loading");
    (async () => {
      try {
        const remote = await getState();
        if (!live) return;
        const meta = readMeta();
        const sameUser = meta?.userId === userId;
        const local = latest.current;
        const localQueue = cleanQueue(local.queue);
        // First sign-in for this account, or this device has edits that never
        // reached the server: the local copy wins and is sent up.
        const localWins = (!remote.settings && !remote.queue) || (sameUser && !!meta?.dirty);
        // The saved default's settings take over on sign-in; the account's queue is kept.
        // Unsaved edits on this device still win, so they are never overwritten.
        const saved = await getDefault().catch(() => null);
        if (!live) return;
        const defaultSettings = saved?.settings ? ({ ...DEFAULT_SETTINGS, ...saved.settings } as Settings) : null;
        if (localWins) {
          synced.current = "";
          // An account with no saved state yet starts from its default, if one exists.
          if (defaultSettings && !remote.settings && !remote.queue) {
            callbacks.current.apply(defaultSettings, localQueue);
            latest.current = { settings: defaultSettings, queue: localQueue };
          }
        } else if (defaultSettings) {
          const remoteQueue = cleanQueue(remote.queue);
          callbacks.current.apply(defaultSettings, remoteQueue);
          latest.current = { settings: defaultSettings, queue: remoteQueue };
          // The default differs from the stored copy, so the account is updated to match.
          synced.current = "";
          setSavedAt(remote.updatedAt ? new Date(remote.updatedAt) : null);
        } else {
          const settings = { ...DEFAULT_SETTINGS, ...(remote.settings ?? {}) } as Settings;
          const remoteQueue = cleanQueue(remote.queue);
          const remoteFp = fingerprint({ settings, queue: remoteQueue });
          if (snapshot(local.settings, localQueue) !== remoteFp) {
            if (!sameUser && localQueue.length && fingerprint(localQueue) !== fingerprint(remoteQueue)) {
              await createSet(deviceSetName(), local.settings, localQueue);
              if (!live) return;
              setSetsVersion((v) => v + 1);
              callbacks.current.notify("Labels from this device kept in Saved Sets");
            }
            callbacks.current.apply(settings, remoteQueue);
            latest.current = { settings, queue: remoteQueue };
          }
          synced.current = remoteFp;
          setSavedAt(remote.updatedAt ? new Date(remote.updatedAt) : null);
        }
        hydratedFor.current = userId;
        writeMeta({ userId, dirty: false });
        setStatus("saved");
        if (localWins || defaultSettings) push(userId);
      } catch {
        if (!live) return;
        setStatus("error");
        // Retry the whole load shortly; never push before the account copy is known.
        timer.current = window.setTimeout(() => setMember((m) => (m ? { ...m } : m)), RETRY_DELAY);
      }
    })();
    return () => {
      live = false;
    };
  }, [member, push]);

  // Auto-save edits once the account copy is loaded.
  useEffect(() => {
    if (!member || hydratedFor.current !== member.id) return;
    if (snapshot(settings, queue) === synced.current) return;
    writeMeta({ userId: member.id, dirty: true });
    setStatus("saving");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => push(member.id), SAVE_DELAY);
  }, [settings, queue, member, push]);

  // Flush a pending save when the tab closes.
  useEffect(() => {
    const flush = () => {
      if (!member || hydratedFor.current !== member.id) return;
      const { settings: s, queue: q } = latest.current;
      if (snapshot(s, q) === synced.current) return;
      putState(s, cleanQueue(q), { keepalive: true }).catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [member]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const signedIn = useCallback((m: Member) => {
    hydratedFor.current = null;
    setMember(m);
  }, []);

  const signOutMember = useCallback(async () => {
    window.clearTimeout(timer.current);
    const m = member;
    if (m && hydratedFor.current === m.id) {
      const { settings: s, queue: q } = latest.current;
      if (snapshot(s, q) !== synced.current) await putState(s, cleanQueue(q)).catch(() => undefined);
    }
    await signOut().catch(() => undefined);
    hydratedFor.current = null;
    synced.current = "";
    writeMeta(null);
    setMember(null);
    setStatus("idle");
    setSavedAt(null);
  }, [member]);

  return {
    enabled,
    probed,
    member,
    status,
    savedAt,
    setsVersion,
    signedIn,
    updateMember: (patch: Partial<Member>) => setMember((current) => current ? { ...current, ...patch } : current),
    signOut: signOutMember,
    retry: () => member && push(member.id),
  };
}
