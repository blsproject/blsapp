// Donation links, reset-to-defaults and the accessibility UI scale.
import { SITE_URL } from "@/lib/siteUrls";

export const DONATE_URL = "https://buymeacoffee.com/bricklabelstudio";
export const HOME_URL = SITE_URL;
export const SUPPORT_EMAIL = "bricklabelstudio@gmail.com";

const PREFIX = "brick-label-studio.";

/**
 * First-visit reset: drop every value this app keeps in local/session storage
 * and every script-readable cookie. The sign-in cookie is HttpOnly, so callers
 * sign out through the auth API before calling this. Labels saved to an
 * account stay in the account.
 */
export function clearLocalData(): void {
  for (const store of [globalThis.localStorage, globalThis.sessionStorage]) {
    try {
      const keys: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        if (k?.startsWith(PREFIX)) keys.push(k);
      }
      keys.forEach((k) => store.removeItem(k));
    } catch { /* storage unavailable */ }
  }
  try {
    for (const part of document.cookie.split(";")) {
      const name = part.split("=")[0].trim();
      if (name) document.cookie = `${name}=; Max-Age=0; path=/`;
    }
  } catch { /* cookies unavailable */ }
  document.documentElement.style.zoom = "";
  document.documentElement.style.removeProperty("--ui-zoom");
  delete document.documentElement.dataset.uiInk;
}

export function pageReload(): void {
  location.assign(location.pathname + location.search);
}

/** Accessibility: zooms interface text and controls; label artwork/text sizes are untouched. */
export type AccessScale = 0 | 1 | 2 | 3;
const SCALE_KEY = `${PREFIX}access-scale.v1`;
const SCALE_FACTORS = [1, 1.125, 1.25, 1.4] as const;
export const ACCESS_SCALE_LABELS = ["Default", "Large", "Larger", "Largest"] as const;

export function loadAccessScale(): AccessScale {
  try {
    const n = Number(localStorage.getItem(SCALE_KEY));
    return n === 1 || n === 2 || n === 3 ? n : 0;
  } catch { return 0; }
}

/**
 * Zoom the whole interface. Tailwind's px-based text classes ignore root
 * font-size, so zoom is the only way to scale every control consistently.
 * `--ui-zoom` lets viewport-height limits (dvh) divide the zoom back out so
 * dialogs still fit the screen. Exports never read the DOM, and print CSS
 * resets zoom, so printed label sizes are unaffected.
 */
export function applyAccessScale(scale: AccessScale): void {
  const root = document.documentElement;
  root.style.zoom = scale === 0 ? "" : String(SCALE_FACTORS[scale]);
  if (scale === 0) root.style.removeProperty("--ui-zoom");
  else root.style.setProperty("--ui-zoom", String(SCALE_FACTORS[scale]));
  try {
    if (scale === 0) localStorage.removeItem(SCALE_KEY);
    else localStorage.setItem(SCALE_KEY, String(scale));
  } catch { /* storage unavailable */ }
}

/**
 * Accessibility: interface text color. "light" (the default) keeps the grey
 * hierarchy; "dark" sets `data-ui-ink="dark"` on <html>, which index.css uses
 * to turn grey text black. No attribute is the light default, so there is no
 * flash before JS runs. Only "dark" is persisted.
 * Label previews and exports set their own colors, so they are unaffected.
 */
export type UiInk = "light" | "dark";
const INK_KEY = `${PREFIX}ui-ink.v1`;

export function loadUiInk(): UiInk {
  try {
    return localStorage.getItem(INK_KEY) === "dark" ? "dark" : "light";
  } catch { return "light"; }
}

export function applyUiInk(ink: UiInk): void {
  const root = document.documentElement;
  if (ink === "dark") root.dataset.uiInk = "dark";
  else delete root.dataset.uiInk;
  try {
    if (ink === "dark") localStorage.setItem(INK_KEY, ink);
    else localStorage.removeItem(INK_KEY);
  } catch { /* storage unavailable */ }
}
