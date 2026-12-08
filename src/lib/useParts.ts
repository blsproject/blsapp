import { useCallback, useEffect, useRef, useState } from "react";
import { getParts, putParts, type Member } from "@/lib/account";
import {
  addRecent,
  readGuestRecents,
  toggleFavorite,
  writeGuestRecents,
} from "@/lib/parts-prefs";

const SAVE_DELAY = 800;

/**
 * Favorites and recent parts.
 *
 * Guests: recents only, kept in this browser. Favorites are a members-only feature.
 * Members: both lists come from the account on sign-in and are saved back shortly
 * after each change. Until the account copy has loaded nothing is written, so an
 * unknown account copy is never overwritten.
 */
export function useParts(member: Member | null) {
  const memberId = member?.id ?? null;
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recents, setRecents] = useState<string[]>(() => (memberId ? [] : readGuestRecents()));
  const loadedFor = useRef<string | null>(null);
  const synced = useRef("");
  const timer = useRef(0);

  // Member load: the account copy replaces whatever this device had.
  useEffect(() => {
    if (!memberId) return;
    let live = true;
    loadedFor.current = null;
    getParts()
      .then((remote) => {
        if (!live) return;
        setFavorites(remote.favorites);
        setRecents(remote.recents);
        synced.current = JSON.stringify({ favorites: remote.favorites, recents: remote.recents });
        loadedFor.current = memberId;
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [memberId]);

  // Member save: debounced, only after the account copy is known and only when changed.
  useEffect(() => {
    if (!memberId || loadedFor.current !== memberId) return;
    const key = JSON.stringify({ favorites, recents });
    if (key === synced.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      putParts({ favorites, recents })
        .then(() => {
          synced.current = key;
        })
        .catch(() => undefined);
    }, SAVE_DELAY);
  }, [memberId, favorites, recents]);

  // Guest: recents follow this browser.
  useEffect(() => {
    if (!memberId) writeGuestRecents(recents);
  }, [memberId, recents]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const recordRecent = useCallback((id: string) => setRecents((list) => addRecent(list, id)), []);
  const toggleStar = useCallback((id: string) => setFavorites((list) => toggleFavorite(list, id)), []);

  return {
    favorites,
    recents,
    isFavorite: (id: string) => favorites.includes(id),
    recordRecent,
    toggleStar,
  };
}
