# LDraw refresh and member part submissions

## Outcome

Deliver two coordinated, separately permissioned catalog workflows:

1. Admins manually scan LDraw and can review/pull selected newly available parts. An opportunistic scheduled scan also runs on startup/while the app process is active, with Admin-configurable daily/weekly/monthly cadence (weekly default).
2. Signed-in members submit a part name, size, one or more part numbers, and an image. Submissions stay private and pending until an admin edits and approves, merges the artwork into an existing part, or rejects the submission. Approved new submissions appear in the shared member catalog; guest catalog remains unchanged.

## Confirmed decisions

- LDraw scans are both manual and scheduled. Candidate results require admin selection before pull.
- Cadence options: daily, weekly, monthly; default weekly.
- Scheduling is opportunistic: startup and while an app process is active. No exact execution guarantee while the service is idle.
- New Admin tab: **Submissions**.
- Submissions require admin approval; admins can edit fields first.
- Approved items become shared catalog content available to members.
- Duplicate IDs/numbers are resolved per submission by the admin: merge artwork into a matching existing part, or reject.
- Submission caps are separate from member artwork-sync caps and configurable in Admin.
- Submission cap defaults: 5 pending per member, 10 submissions per day, 5 MB/image; accepted source images: PNG/JPEG/WebP.
- Rejected submission metadata and image are retained for 30 days, then purged.

## Existing architecture findings

- `main.py` `LDrawSource` (`ZIP_PATH`, default `data/complete.zip`) indexes the open ZIP and caches part names, parsed files, redirect mappings, and colors. `Catalog` combines Rebrickable CSV entries with LDraw-only entries and caches a serialized catalog based on file stamps.
- `Catalog.drawing_for()` resolves against the currently loaded LDraw source. `_drawing_payload()` renders from that source and `DrawingCache` memoizes drawing JSON. Public catalog responses are cached separately for guest/member tiers and keyed by payload identity plus admin overlay digest.
- Replacing `complete.zip` in place is not enough: open ZIP handles and LDraw/Catalog memoized state need explicit invalidation. A runtime-local file is not durable across deployed app restarts.
- `admin.py` already has `part_overrides` (`is_new` drives member-only catalog additions), `catalog_artwork` and private-bucket artwork processing, `app_settings`, `admin_audit`, admin auth/write guards, and catalog invalidation helpers.
- `member_artwork.py` has member auth, upload validation, private storage patterns, and advisory-lock examples. New submissions must have a separate lifecycle, limits, and table; pending image bytes must not be exposed through the public catalog route.
- `.workshop/deploy.json` configures a FastAPI/uvicorn app plus a Vite build. There is no durable worker/cron configuration; scheduler behavior must be labelled opportunistic.

## Design proposal

### 1. LDraw scan, candidate review, and selected pull

**Scan:** Add a focused service (e.g. `ldraw_updates.py`) to fetch the official LDraw `complete.zip` referenced by `start.sh`, with strict timeout and maximum download size. Validate HTTP response, ZIP integrity, expected `ldraw/parts/` layout, and entry-count/expanded-size bounds before parsing. Compare the candidate archive's renderable top-level parts (reuse `LDrawSource` rules for moved stubs, aliases, helpers, categories and real parts) against the currently active source/catalog and prior scan state. Persist scan run status, library version, timestamps, errors, and candidate metadata in Postgres. A manual request starts one scan and returns a run ID; UI polls status rather than holding a request open for the download.

**Selection/pull:** Keep the shipped `data/complete.zip` immutable. Persist the validated official archive snapshot in the private bucket under a versioned, immutable object key when an admin pulls one or more candidates. Save the chosen candidate part IDs and source version in DB. Extend `LDrawSource` to lazily read from the active versioned overlay archive first and the shipped archive second, without replacing the shipped file. The selected IDs become member-only catalog entries through admin overrides (`is_new=true`); do not add them to `STARTER_IDS`. The active full archive snapshot preserves matching LDraw dependency references and enables `_drawing_payload()`/exports to render the part. On successful pull, atomically activate the saved archive version and selected IDs, invalidate affected drawing-cache keys plus LDraw/Catalog memoization, invalidate the admin overlay snapshot, and cause member catalog ETags to change. Guest catalog stays at its current tier.

**Admin UI:** Add a scan/pull panel to the existing Catalog tab: Scan now, current run/status, last success/version, candidate search/filter, select rows, and Pull selected. Add cadence/enable controls and last/next-due status to Features. Show a clear note that automatic scans occur only while the service is active or starting; they are not guaranteed at the exact due time while idle.

### 2. Scheduler / concurrency

Store cadence, enabled state, last attempt/success, and due timestamp durably. Use a lightweight startup/periodic due-check and a Postgres advisory lock around scan runs so multiple processes do not duplicate work. Manual scan and scheduled scan share the same single-flight guard. Failures preserve the previous active archive and do not advance last-success. Cadence changes recompute due time. Ensure no scheduler thread can mutate active state until ZIP validation and candidate diff both complete.

### 3. Member submission/moderation lifecycle

Create a dedicated `part_submissions` table. Preserve original submitted values and separate admin-edited values, submitter ID, state (`pending`, `approved`, `merged`, `rejected`), timestamps, admin/rejection details, canonical target ID where applicable, and image object keys. Do not overload `part_overrides` with pending records.

Member routes require `require_member` and same-origin write protection. Accept bounded multipart uploads; enforce 5 MB before decoding; validate actual image content via Pillow, whitelist PNG/JPEG/WebP, cap decoded dimensions/pixels, normalize image using the existing safe admin artwork pipeline, and store only files in the private bucket. Return identifiers/status/URLs, never image bytes or base64. Pending/rejected image retrieval is authorized to submitter/admin only. Enforce pending and rolling daily caps inside a transaction under a per-member advisory lock to prevent concurrent bypass.

Submission form fields: name, size as bounded free text (e.g. `2 x 4`, clarify help text), primary part number, optional alternate part numbers, and image. Members can see their own submissions and status. Rejected items retain metadata and image for 30 days; record a purge-after timestamp and delete DB/image objects in a bounded periodic cleanup that also runs at startup/while active. Approved catalog entries and their public artwork are not purged on account deletion; anonymize attribution. Pending/rejected submissions are purged with the member account when policy permits; otherwise retain only the required 30-day rejection audit record without personal identifiers.

### 4. Admin Submissions tab and outcomes

Add a new **Submissions** tab with pending/rejected filters, submission details and private image preview, edit-before-decision fields, and explicit actions:

- **Approve as new part:** check candidate primary/alternate IDs against Rebrickable, current LDraw catalog, existing overrides, pulled parts, and other submissions. If no collision, create member-only `part_overrides(is_new=true)` and active `catalog_artwork` using the existing normalizer/storage pipeline; audit; update state; invalidate catalog overlay/cache.
- **Merge artwork:** require an explicit existing target part. Apply existing artwork replacement semantics under the catalog-artwork advisory lock; if active art exists, show its current/new comparison and require clear confirmation before replacement. Preserve submitted identifiers/details in submission history and audit. Never silently overwrite admin-curated artwork.
- **Reject:** require optional/standard rejection reason, keep metadata/image for 30 days, audit, and set purge timestamp.

All admin writes use `require_admin_write`, existing Origin validation, transaction boundaries, and `_audit`. Storage writes need compensating cleanup on database failure; DB references should not point at failed/missing objects.

## Phases and implementation tasks

1. **Finalize backend interfaces and fixtures**
   - Confirm actual network response and archive size characteristics for the official update source; establish safe download/ZIP limits and test fixtures.
   - Define status/API response shapes, schema migrations, key namespaces, data retention, and archive activation rollback behavior.
2. **Implement LDraw service + APIs**
   - Add scan/diff/status/cadence/scheduled due-check/pull APIs, durable run records and advisory locking.
   - Implement versioned private archive storage and overlay-aware drawing reads; ensure full catalog response, admin drawing previews, rendering, and ETags refresh correctly.
3. **Implement submission backend**
   - Add schema, separate settings/caps, member multipart submit/list/image access, admin list/edit/approve/merge/reject, audit, storage compensation, purge workflow, account-deletion handling.
4. **Implement frontend workflows**
   - Extend `src/lib/admin.ts` types/API helpers; add Catalog scanning controls, Features cadence/limits controls, new Admin Submissions tab; add member submission and status UI.
5. **Test and verify**
   - Backend unit/API tests with fake LDraw archives, fake storage, and test DB; frontend unit/browser tests with mock endpoints; run guest/member cache regressions.
   - Checks: `uv run pytest -q`; node test suite; `npx tsc -b`; `npx eslint` for changed frontend; `uvx ruff check` changed backend files (ignore documented pre-existing FastAPI B008); production build. Do not run destructive tests against shared live DB/bucket.

## Likely files

- New: `ldraw_updates.py` (or equivalent isolated module), possibly focused LDraw/submissions tests.
- Backend: `main.py`, `admin.py`, `accounts.py` (account deletion cleanup), and `member_artwork.py` only if extracting a safe reusable image helper.
- Frontend: `src/components/AdminPanel.tsx`, `src/lib/admin.ts`, member submission UI (new component) integrated into `src/App.tsx` or an account view.
- Tests: `tests/test_admin.py`, new LDraw/submission API tests, existing catalog/API regression tests, `tests/browser_admin.py` plus a member browser flow.

## Risks and safeguards

- The official archive may be large; stream to a bounded temporary file, validate before bucket upload, and avoid unbounded memory reads. Temp files are staging only, not durable storage.
- A full versioned archive in bucket is the proposed durable source for newly pulled parts and their dependencies. Confirm its size/cost after measuring; if too large, switch to dependency-closure bundles with explicit overlay resolution before implementation.
- In-process schedules are opportunistic, not guaranteed while idle. UI/status must make this clear and manual scan must remain available.
- Snapshot activation and cache invalidation must be coordinated so processes never use mismatched catalog metadata and drawing archives. Use DB-stored active-version pointer and immutable versioned objects; never overwrite the active object in place.
- Keep public vs pending images distinct: only approval promotes an asset into `catalog_artwork`; pending image URLs must remain private/auth-gated.
- Duplicate detection has ambiguous alternate IDs: present all matches to the admin and require explicit target selection or rejection.
