# Brick Label Studio — project context

## Stack and persistence
- React 19 + TypeScript + Vite + Tailwind frontend (src/), FastAPI backend (main.py, accounts.py, admin.py, member_artwork.py); uv + npm.
- Neon Postgres and private S3-compatible bucket connector prefix DB05E23778_. Never place runtime uploads or mutable archives on local disk in deployed app. Files use private bucket and DB metadata.
- Labels renderer-neutral mm prims rendered SVG/PDF/LBX (`src/lib/label.ts`); image prim print JPEG data URL; PDF embeds ASCIIHex-DCT XObject; LBX drawImage via loadPageImages.
- Settings and queue localStorage (`brick-label-studio.settings.v1`, `.queue.v1`). New setting fields use `??` fallbacks. DEFAULT_SETTINGS.style is now `line` (Line Art); thermal/tape profiles switch only Color→Shaded, preserve Line Art.
- Interface text color preference in `src/lib/support.ts`: default is now `light` (preserve gray hierarchy); only `dark` is persisted. UI ink CSS applies black text only when `data-ui-ink="dark"`; no attribute is default/light.
- Language convention: American English in all app-authored copy, comments, identifiers, and tests. Use “color,” never “colour.” Preserve external source protocol/data tokens verbatim (e.g. LDraw `!COLOUR`), product/source proper names and user-provided source content.

## Page layout conventions
- `/about` is the splash-styled About page, with `/about-legacy` retaining the original About page and `/about-splash` as alias. Splash About is `AboutSplashPage.tsx` wrapping `<AboutPage splashStyled />`.
- `/shop` is `ShopPage`; standalone currently uses InfoPage chrome; App also embeds `ShopPage` as an in-app view. For splash-style standalone pages, use a separate wrapper with full nav/footer and embed existing content, keeping embedded in-app presentation unchanged.
- Splash site header/footer shell markup is in `AboutSplashPage.tsx`; global splash styles in `SplashPage.css`. Reuse shell structure and add page-specific CSS rather than borrowing About-specific hero/content styles.

## Domain split
- The app project lives at the workspace root and loads the editor at `/`; the independent marketing project is `marketing-site/` with its own Vite entry, FastAPI static host, `start.sh`, package/uv locks, and `.workshop/deploy.json`.
- App production builds use `.env.production` with `VITE_SITE_URL=https://bricklabelstudio.com`; the app redirects standalone marketing routes there. App `/app` remains a compatible editor route.
- Marketing production build config points CTAs and public editable page-content reads to `https://app.bricklabelstudio.com`, and its home URL to `https://bricklabelstudio.com`. Marketing source is currently copied into the standalone subproject, so shared component fixes need to be kept in sync.
- Marketing app has no account/admin/catalog/drawing API dependency. It loads shared public page copy and image overrides from the app API with credentials omitted; marketing editing UI is read-only and `/api/*` on the marketing host returns 404.
- Backend public content CORS allows exact configured origins (canonical apex is allowed by default; use `PAGE_CONTENT_ALLOWED_ORIGINS` for additional origins). Unsafe admin writes can be restricted via `ADMIN_WRITE_ALLOWED_ORIGINS`; when `WORKSHOP_CUSTOM_DOMAIN` is set, origin protection treats that exact app origin as trusted and does not trust the marketing apex for writes.
- Workshop project creation, custom-domain assignment, runtime environment settings, DNS, and TLS activation are platform operations; source setup does not publish or modify DNS.
