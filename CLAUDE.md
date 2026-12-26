# Roshan Gym Ops — project context for Claude Code

Ops/POS app for Roshan Gym (branches: Manila, Malabon). This file is the running
handoff; keep it updated.

## Stack & deploy
- Next.js + Supabase (Postgres), hosted on Vercel. Repo `RoshanGym/roshan-gym-ops`,
  branch `main`, Vercel project `roshan-gym-ops-stq3`.
- Front end is a single vanilla-JS SPA at `public/app.js` (no framework/build): global
  scope, a `SECTIONS` array drives the Admin nav, a global `state`, and `renderContent()`
  / `renderModal()` dispatch by `state.section` / `state.modal.type`. It talks ONLY to
  `/api/*` routes.
- API routes under `/api/*` hold the Supabase **service-role** key server-side
  (`lib/supabase.js`). The browser never gets a Supabase key.

## Working conventions (important)
- Ship code via **real git commits**. Never use Vercel "Redeploy" to pick up changes.
- SQL is run in the **Supabase SQL Editor**. The editor truncates large pastes silently,
  so keep import files under ~30 KB, split by month, and end every file with a
  `select count(*)` so a truncated paste is caught immediately.
- Only ever have ONE destructive `delete` per import group, isolated in a `*-00-RESET`
  file. Month/chunk files must be append-only. (A `delete` living inside a month file
  once wiped Feb–Jul when it re-ran — don't repeat that.)
- After any deploy, smoke-test a write.

## Data model notes
- `sales` table rows carry an `import_batch` + `source` tag:
  - `historical-monthly-2026` / `pos-monthly` — core monthly POS aggregates (Jan–Jul, 677 rows).
  - `historical-merch-2026` — drinks/merch (verified 345 rows / ₱435,921).
  - `admin-tracker-2026` / `admin-tracker` — per-transaction admin tracker.
  - `POS-2026-08-*` — live current-month entries (leave alone).
  The "Actual vs Target by month" view sums `sales.amount` by month; it reads core to the peso.
- `trial_bookings` table backs the Free Trial Booking feature (see below).
- `members` table backs the Membership Tracker (see below). Historical rows carry
  `created_by = 'Historical import'` and a deterministic `HIST-####` id (distinct from the
  app's own `M-<n>` runtime id sequence, so there's no collision).

## Current status
- Sales reload: core Jan–Jul loaded (677). **Merch**: table currently holds a *different*
  320-row set (₱447,221) vs the verified 345/₱435,921 — decide which is authoritative before
  overwriting. **Admin**: NOT loaded; the only source found is 4,896 per-transaction rows,
  but the original brief expected 219 — needs a decision on which dataset is correct.
- Free Trial Booking: fully built, pending deploy (steps below).
- Membership Tracker: rebuilt (see below), historical backfill SQL generated and ready to run
  in Supabase.

## Feature: FREE Trial Booking
Online free-trial registration via a Google Form ("Roshan Gym - Free Trial Booking Form").
Architecture: **app = control panel; Apps Script = receives the form + sends Gmail.**
- Intake: Form submit -> intake Apps Script (`onTrialFormSubmit`) -> `POST /api/trial-intake`
  (secret-protected) -> insert `trial_bookings` row (status `Pending`). Field matching in
  `handleIntake` (`lib/trial.js`) is title-*prefix*-based (`findAnswer`), not exact-match — the
  live form's actual question titles carry embedded notes ("Preferred Time\n\nNote: ...") that
  don't equal the plain labels, confirmed from an actual response export.
- The "form received" auto-email (point #2 of the original spec) is **not** custom code — it's
  the Google Form's own built-in "Send respondents a copy of their response" toggle
  (Form Settings > Responses). Zero backend involvement.
- Dashboard: "FREE Trial Booking" section under Admin in `public/app.js` (metrics, filterable
  table, Details/Approve/Reject/Reschedule/Send-day-pass modals, an inline Outcome dropdown per
  row). A red "N new" badge appears next to the section title in the topbar whenever there's a
  Pending booking. Class services (HIIT/Circuit, Boxing, MuayThai, Taekwondo) must land on a
  real class slot from the branch schedule (embedded in app.js; source of truth
  `trial-class-schedule.json`); Personal training and Gym Access take a free date/time.
- Actions: `POST /api/trial-bookings/:id/action` — no role restriction beyond being signed in
  (any staff can approve/reject), matching the "any user can approve/reject" requirement:
  - `approve` / `reschedule` / `daypass` — as before, each calls the send Apps Script (Gmail).
  - `reject` (`{reason}`, required) — sets status `Rejected`. No email is sent for this one.
  - `outcome` (`{outcome: 'Converted'|'For follow up'|null}`) — settable on a booking at any
    status, tracks trial-to-membership conversion. Not stage-gated like the others.
- Day-pass QR: uploaded once from the "Free Trial Booking" dashboard section (`POST
  /api/trial-qr`), stored in the Supabase `attachments` bucket under `trial/`, and read back
  server-side in `lib/trial.js` (`getDaypassQr`) to send as a base64 attachment (`qrBase64` +
  `qrContentType`) in the `daypass` payload to the send Apps Script. No Google Drive file ID —
  re-uploading from the dashboard replaces it in place. `handleAction` returns a 400 if a
  `daypass` action is attempted before one's been uploaded.
- Files: `supabase/trial-bookings-schema.sql` + `supabase/migration-trial-bookings-2.sql`
  (adds `Rejected` to the status check, `rejected_at`/`rejected_reason`, and `outcome`/
  `outcome_at`), `lib/trial.js`, the four `/api/trial-*` routes, `roshan-trial-intake.gs`,
  `roshan-trial-send.gs` (both written from scratch this round — they didn't actually exist in
  the repo despite being referenced here; the owner confirmed neither was deployed yet either).
  Both `.gs` files have their own setup instructions in a header comment (Script Properties,
  trigger, Web app deployment). `roshan-trial-send.gs`'s `daypass` branch already attaches
  `qrBase64`/`qrContentType` via `Utilities.newBlob(...)` — no `DriveApp`/`QR_FILE_ID` involved.

### Deploy checklist (remaining)
1. Run `trial-bookings-schema.sql` in Supabase. ✅ done.
2. Run `migration-trial-bookings-2.sql` in Supabase (Reject/Outcome columns). **Not yet run.**
3. `public/app.js`, `lib/trial.js`, and the `/api/trial-*` routes are committed. Admin session
   guard is `requireSession()` in the `trial-bookings` routes (same check `/api/auth/me` uses,
   any signed-in staff — no role gate); `trial-intake` stays public/secret-only.
4. Vercel env: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (already set), plus
   `TRIAL_INTAKE_SECRET`, `APPS_SCRIPT_SEND_URL`, `APPS_SCRIPT_SEND_SECRET` — **unconfirmed
   whether these are actually set in Vercel yet.**
5. Send Apps Script (`roshan-trial-send.gs`, standalone, under `fitnessroshan@gmail.com`) —
   **not yet created in Google.** Paste the file in, set Script Property `SEND_SECRET` (=
   `APPS_SCRIPT_SEND_SECRET`), deploy as Web app (Execute as: Me, Who has access: Anyone),
   copy the Web app URL into `APPS_SCRIPT_SEND_URL`.
6. Intake Apps Script (`roshan-trial-intake.gs`, bound to the Form, under
   `fitnessroshan@gmail.com`) — **not yet created in Google.** Paste in, set Script Properties
   `API_URL` + `SHARED_SECRET` (= `TRIAL_INTAKE_SECRET`), add an On-form-submit trigger.
7. Form Settings > Responses > "Send responders a copy of their response" = Always. ✅ done.
8. Upload the day-pass QR from the dashboard's "Free Trial Booking" section (Upload QR code
   button) — required before any day-pass email can send.
9. Smoke test: submit form -> received-copy email -> Pending row (with the new-request badge)
   -> Approve (pick slot) -> confirmation email -> Send day pass -> QR email. Test Reject and
   Reschedule too, and setting an Outcome.
Secret pairs must match: `SHARED_SECRET` = `TRIAL_INTAKE_SECRET`; send `SEND_SECRET` = `APPS_SCRIPT_SEND_SECRET`.

## Feature: Membership Tracker
Active/expiring/expired dashboard for gym memberships. Every membership is Annual, flat ₱600,
expiry = start date + 1 year (confirmed by the owner — no other plan/pricing exists today).
- Dashboard: "Membership tracker" section in `public/app.js` (`renderMembership`). Metrics +
  filter include Active / Expiring within 2 weeks / Expired / **Needs review** (historical rows
  the import couldn't cleanly reconcile — ambiguous name match, unreadable date, etc.) /
  Missing membership form (informational only, not required).
- **Adding members has one path now: "Upload New Member"** (`renderNewMemberModal` in
  `public/app.js`, despite the old name). No more scanned-form/OCR step — that was removed
  entirely (the OCR endpoint `app/api/members/scan/route.js` is deleted) since scans, if kept,
  live on a separate drive and the POS report is the source of truth going forward. Flow: pick
  the day's POS report (xlsx/csv, parsed client-side via the `XLSX` global already loaded in
  `public/app.html`) -> match its columns to Name/Branch/Date/Amount/etc (auto-guessed,
  overridable — no fixed POS report schema assumed) -> editable per-row grid for the fields a
  POS report won't carry (t-shirt size, t-shirt released date, keyfob released date for Malabon
  only, source) -> `POST /api/members/check-duplicates` (member no. first, then name+branch) ->
  skip/import-anyway per duplicate -> `POST /api/members/bulk-import` commits the batch (one row
  behaves the same as fifty) and returns a same-day cross-check against the Sales Tracker's
  Annual Membership total (`sales.item ilike '%annual%'`, sum/600 = expected count) as a
  non-blocking warning banner.
- Required before a row can upload: t-shirt size, source, amount > 0, t-shirt released date, and
  (Malabon only) keyfob released date — enforced client-side (`memberRowMissingFields` in
  `public/app.js`) and again server-side (`validateMemberRow` in `lib/members.js`, shared by both
  `/api/members` and `/api/members/bulk-import`).
- Schema: `supabase/migration-members-form.sql` (base fields) +
  `supabase/migration-membership-tracker-3.sql` (`tshirt_released_date`, `keyfob_released_date`,
  `member_no`, `needs_review`). Both already run.
- **Historical backfill (2025 Members List, New Members 2026, Client Information Sheet from the
  owner's Excel tracker)**: reconciled offline (see this repo's chat history for the full
  methodology — no Node/Python on this machine, so it was done via a one-off PowerShell XLSX
  parser, not checked into the repo) into 2,788 member rows, deduped by name (owner's call: a
  repeated name is the same person, most recent 2026 date wins — not two different people).
  1 record (no date anywhere in the source) was intentionally skipped, not imported. SQL files
  are ready in `supabase/`: `import-members-00-reset.sql` (the one delete, isolated per
  convention) + `import-members-01.sql` … `import-members-34.sql` (append-only chunks, each
  ending in `select count(*)`). **Not yet run in Supabase** — run the reset file once, then all
  34 chunk files in order, in the SQL Editor.

## Feature: Retention Tracker
Subscription retention dashboard (new top-level section **below "Sales"**) built on
monthly/daily "subscription availment" exports from the gym POS ("Gears", the
"Sales Module Report"). Phase 1 = manual two-button import; Phase 2 (future, agreed) =
a scheduled GitHub Action driving Gears via browser automation that POSTs to the same
import endpoint.

### Why two import buttons
The Gears export carries **no branch column** — it's company-wide, and the Manila vs
Malabon files export byte-identical (proven: same content hash, same member rows). So
the branch is chosen at import time: **"Import Manila file" / "Import Malabon file"**
each tag every row in the chosen file with that branch. Branch-via-members-table lookup
was tested and found unreliable; rejected.

### Source-data quirks (all handled in `lib/retention.js`)
- Member + service + duration are embedded in the **Membership/Class** text, e.g.
  `"GYM ACCESS - 1 month -  Member: Waren Dela Cruz"` (parsed via `indexOf('Member:')`).
- Martial-arts session plans carry only `"Member: Name"` in Membership/Class with the
  real plan in the **Item** column + a paired ₱0 "Membership Fee" line → `parseRow`
  falls back to Item and skips the ₱0/non-subscription lines.
- **November dates are corrupted**: the day is encoded as the datetime *year* (2001=Nov 1
  … 2029=Nov 29, always month 10). `decodeDate` maps year-2000 → Nov day (flag
  `nov-decoded`); undecodable rows (e.g. year 1930) get flag `undecodable` and are shown
  as a review count on the dashboard.
- Installments arrive as multiple partial-payment rows per enrollment → `buildSubscriptions`
  collapses them into **one** subscription (earliest date, summed amount).

### Business rules (confirmed with owner)
- Match members by Member ID → **name+branch** (no Member ID in this data).
- Group by **service** (GYM / HIIT / Taekwondo / Muay Thai / Boxing / Personal Training);
  **duration tracked separately**.
- **Renewed** = paid again within **31 days** (`GRACE_DAYS`) of expiry. **Upgrade** =
  higher value (longer duration OR higher-value service, detected by higher amount).
- Longer plans are "not due" until they expire. Renewed/Upgraded are **auto-computed**,
  never manual.

### Files
- `supabase/migration-retention.sql` — additive, creates the `availments` table
  (branch check Manila/Malabon, member_norm, service, plan_raw, duration_months,
  is_installment, amount, txn_date, date_flag, unique `dedup_key`, import_batch,
  `source default 'gears-availments'`) + indexes. Ends in `select count(*)`.
  **Not yet run in Supabase** — run it once in the SQL Editor.
- `lib/retention.js` — the engine (ESM): `parseImport(rows, branch)` → records with an
  occurrence-aware `dedup_key`; `buildSubscriptions`/`tagSubscriptions` (renewal/upgrade/
  winback tagging); `computeRetention(records)` → `{branches, services, months, dueMonths,
  subscribed[month][branch][service]={count,amount,newCount,renewalCount,upgradeCount},
  due[dueMonth][branch][service]={due,renewed,upgrades,churn}, totals}`. Validated against
  real Oct–Dec data (518 records, 455 subs, 325 members; Nov ~60%, Dec ~42% — Dec partial).
- `app/api/retention/import/route.js` — POST, `requireSession` + Admin/SuperAdmin; body
  `{branch, rows}`; chunked upsert (500/chunk) `onConflict:'dedup_key', ignoreDuplicates`.
- `app/api/retention/summary/route.js` — GET, `requireSession`; paginates `availments`
  (1000/page) → `computeRetention` → `{...summary, rowCount, dataFlags}`.
- `public/app.js` — `{key:'retention'}` SECTIONS entry below Sales; `renderRetention`
  (two import buttons → client XLSX parse → `retentionImport` confirm modal → POST import;
  then due-month + branch selectors, retention KPI, per-service table + Chart.js bar, and a
  subscriptions-by-month table).

### Deploy checklist
1. Run `supabase/migration-retention.sql` in the Supabase SQL Editor. **Not yet run.**
2. `public/app.js`, `lib/retention.js`, both `/api/retention/*` routes committed on branch
   `retention-tracker` (PR open; never commit to `main`).
3. No new Vercel env vars needed (reuses `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`).
4. After merge+deploy, smoke test: Import Manila file → confirm modal → dashboard shows
   subscriptions + retention; repeat for Malabon; switch branch/month selectors.
