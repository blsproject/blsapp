import { DEFAULT_SETTINGS, type QueueItem, type Settings } from "@/lib/label";

export const SETTINGS_KEY = "brick-label-studio.settings.v1";
export const QUEUE_KEY = "brick-label-studio.queue.v1";
const COLOR_DEFAULT_MIGRATED_KEY = "brick-label-studio.color-default.v3";
const BRAND_LABEL_MIGRATED_KEY = "brick-label-studio.brand-label-on.v1";
const LEGACY_INK_DEFAULT = "#a0a5a9";

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Partial<Settings>;
      if (!localStorage.getItem(COLOR_DEFAULT_MIGRATED_KEY)) {
        let changed = false;
        for (const key of ["drawingColor", "shadeColor"] as const) {
          const value = stored[key];
          if (typeof value === "string" && value.toLowerCase() === LEGACY_INK_DEFAULT) {
            stored[key] = DEFAULT_SETTINGS[key];
            changed = true;
          }
        }
        if (changed) localStorage.setItem(SETTINGS_KEY, JSON.stringify(stored));
        localStorage.setItem(COLOR_DEFAULT_MIGRATED_KEY, "1");
      }
      if (!localStorage.getItem(BRAND_LABEL_MIGRATED_KEY)) {
        if (stored.brandLabel === false) {
          stored.brandLabel = true;
          localStorage.setItem(SETTINGS_KEY, JSON.stringify(stored));
        }
        localStorage.setItem(BRAND_LABEL_MIGRATED_KEY, "1");
      }
      return { ...DEFAULT_SETTINGS, ...stored };
    }
    localStorage.setItem(COLOR_DEFAULT_MIGRATED_KEY, "1");
    localStorage.setItem(BRAND_LABEL_MIGRATED_KEY, "1");
  } catch {
    /* ignore unavailable or malformed browser storage */
  }
  return DEFAULT_SETTINGS;
}

export function loadQueue(): QueueItem[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (raw) {
      const queue = JSON.parse(raw) as QueueItem[];
      if (Array.isArray(queue)) return queue.filter((item) => item && typeof item.partId === "string");
    }
  } catch {
    /* ignore unavailable or malformed browser storage */
  }
  return [];
}
