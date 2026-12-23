# Future split: marketing splash and Brick Label Studio app domains

## Status

**Deferred.** Keep the current single-project behavior for now: the splash page stays at `/` and the editor stays at `/app`. Do not add DNS records, custom domains, deployment projects, or redirect changes until this split is explicitly approved.

## Intended future outcome

- `https://bricklabelstudio.com/` serves the marketing splash page.
- `https://app.bricklabelstudio.com/` serves the editor.
- The splash page's primary calls to action open the editor domain.
- The default Workshop deployment URLs remain available as fallbacks.

## Platform constraints to confirm at implementation time

- Workshop Cloud custom domains require a paid Build, Scale, or Max plan.
- Workshop supports one custom domain per published app. This requires two published apps to bind the apex domain and the app subdomain separately.
- Workshop's documented subdomain setup uses a CNAME to `origin.workshop.build`. The apex domain requires Workshop's ownership TXT verification and the A/AAAA records displayed in the Publish UI. Never guess the apex IPs; use the exact values shown for this deployment.
- Workshop's publishing guide requires a Python backend for publishable projects. A marketing-only Workshop project may need a minimal FastAPI serving backend even if the page itself uses no API. Alternatively, host the static marketing site on a static-site host and keep only the editor on Workshop.
- DNS, SSL issuance, and custom-domain status must be verified in Workshop before switching public links.

## Current coupling to remove before splitting

The splash page is not fully static today. `src/components/SplashPage.tsx` loads the starter catalog and calls `ensureDrawing()` for part artwork, which uses the app's API/drawing pipeline. A standalone marketing deployment must not assume those API routes exist on its own origin.

Before separation, convert the displayed sample-part art (currently 3001, 3022, and 3039) into shipped static assets (for example, pre-rendered SVGs generated from the existing renderer), or explicitly configure and test a cross-origin API dependency. Prefer bundled static SVGs so the marketing page remains fast, reliable, and independent of editor authentication/backend availability. Keep the linked workspace screenshot in `public/marketing/` and verify it appears in the marketing build output.

## Implementation sequence (when approved)

1. **Inventory and deployment design**
   - Confirm current Workshop plan supports two custom domains and identify which projects will own them.
   - Decide whether to create a dedicated marketing Workshop project with a minimal FastAPI backend or host the splash as a static site elsewhere.
   - Define a shared source strategy that does not fork the editor or marketing content unnecessarily; keep the current app project intact during migration.
2. **Decouple marketing assets**
   - Pre-render the starter-part artwork as static files and remove splash runtime calls to `/api/catalog` and `/api/drawings`.
   - Test all splash sections, screenshots, responsive layouts, and calls to action with API access disabled.
3. **Prepare the editor origin**
   - Publish the editor app as its own project and assign `app.bricklabelstudio.com` in Workshop's Publish UI.
   - Verify account sign-in/sign-out, Neon Auth callbacks and trusted-origin handling, session cookies, member artwork sync, API routes, and file-storage redirects on the custom hostname.
   - Decide whether the editor should load at `/` on the app subdomain or retain `/app`; favor `/` for a dedicated app host while retaining a compatibility redirect from `/app` if practical.
4. **Prepare the marketing origin**
   - Publish the splash deployment separately and assign `bricklabelstudio.com` in Workshop's Publish UI (or configure the chosen static host).
   - Set the marketing CTA destination through a build-time `VITE_APP_URL` or equivalent, defaulting to the current `/app` in the unsplit app and to `https://app.bricklabelstudio.com/` only in the split marketing build.
   - Check the app link, external stock links, privacy/about links, and all static assets on the production hostname.
5. **DNS and cutover**
   - Add the exact CNAME record Workshop shows for `app.bricklabelstudio.com`.
   - Complete apex TXT ownership verification and add the exact A/AAAA records Workshop shows for `bricklabelstudio.com`.
   - Wait for both custom domains to report Active and confirm valid HTTPS before sharing or redirecting traffic.
   - Keep the existing combined deployment and `/app` route available during a rollback window. Remove or redirect old routes only after both hosts pass smoke tests.
6. **Verification and rollback readiness**
   - Test anonymous and signed-in editor flows, export, uploads/artwork, account pages, and return navigation from splash to app.
   - Test direct loads and refreshes at both domains and mobile breakpoints; check for mixed-origin API or cookie failures.
   - Document the previous DNS/deployment values operationally outside the app if needed; do not store credentials or secret values in this plan.
   - Roll back by restoring the prior DNS routing and retaining the original single deployment until the new configuration is stable.

## Acceptance criteria

- `bricklabelstudio.com` loads the splash directly over HTTPS with no editor API dependency and no missing artwork/screenshots.
- Every “Start labeling”/“Open the Studio” link reaches the editor on `app.bricklabelstudio.com`.
- The editor works at its chosen app-domain route with guest and authenticated flows, account sync, exports, uploads, and private asset serving intact.
- Both custom domains show Active in Workshop, and the original combined app remains available until cutover is accepted.
