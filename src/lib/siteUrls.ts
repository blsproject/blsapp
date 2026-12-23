/** Cross-site destinations for the combined app and the standalone marketing build. */
export const APP_URL = ((import.meta.env.VITE_APP_URL as string | undefined) ?? "/app").replace(/\/+$/, "") || "/app";
/** Marketing-site destination for informational pages within the app deployment. */
export const SITE_URL = ((import.meta.env.VITE_SITE_URL as string | undefined) ?? "/").replace(/\/+$/, "") || "/";
