// Donation links, reset-to-defaults and the accessibility UI scale.

export const DONATE_URL = "https://buymeacoffee.com/bricklabelstudio";
export const HOME_URL = "https://bricklabelstudio.com";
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
