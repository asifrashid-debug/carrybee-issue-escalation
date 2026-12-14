# Ops Issues: division sheets <-> DB <-> KAM tracker and OSD

## Scope

All eight divisional `Ops Issues` tabs are now sources of `public.ops_issues`, alongside ISD, CTG, OSD, and the three KAM tracker tabs. This is separate from the division `Active` response pull in `docs/division-sync.md`.

The shared ingestion model remains A:L. On division sheets, M (`Team Lead Feedback`) is also read into `public.ops_issues.team_lead_feedback`. N:P (`Response Within`, `Issue Pick SLA`, `Issue Resolution SLA`) are calculated from the DB lifecycle record and stored in `response_within`, `issue_pick_sla` and `issue_resolution_sla`. Forward-enabled rows receive those results on the sheet as static text values. The calculation mirrors the former sheet formulas, including Dhaka office-hours deadlines, but uses `raised_at`, `picked_at`, `closed_at`, status, KAM feedback and Team Lead Feedback from the DB. Division Q:R helper timestamps are not read, backfilled or written.

Division Ops rows retain a raise-time backstop: when B is blank but C or D is filled, the sync writes the DB `raised_at` (or the new row's lifecycle time). Every division sync applies a date + time number format to B. The Apps Script `divisionOpsIssuesOnEdit` trigger provides the same B stamp immediately on manual entry; it does not create Q:R helpers.

New division rows appended through either the Apps Script feed or `lib/divisionSync.js` receive A:P in one `RAW` write: A:L issue fields, M Team Lead Feedback, and N:P calculated values. Those appends set `sla_projection_enabled_at`, so later syncs refresh N:P as lifecycle/time changes. Historical division rows keep their existing N:P formulas or values: a null `sla_projection_enabled_at` is a forward-only cutover marker, and no historical sheet cell is backfilled. A historical row opts in only after a real post-deploy lifecycle or feedback change. The OSD master mirror keeps its separate formula/helper behavior.

## Data flow

1. The Ops sync reads ISD, CTG, all eight division tabs, OSD, then the KAM tracker tabs. Division sources run before the OSD master.
2. Each issue has one canonical DB row keyed by `issue_id`. `sheet_spreadsheet_id` and `sheet_row_number` continue to identify the origin row, not every destination.
3. A tracker tab or the OSD master cannot overwrite a row already owned by a division. A division may claim a legacy row previously seen only through OSD. Once claimed, its origin remains that division.
4. When a division claims a legacy OSD row, a valid division status and validation are adopted (for example `Not Resolved` instead of resetting an active issue to `Raised`). Existing pick/close timestamps are preserved; a missing timestamp for the adopted status is filled. Later syncs keep the DB status and validation authoritative.
5. New rows start as `Raised`. Merchant Name is matched against active `business_master` rows; an unambiguous match fills column I (KAM Name). Matching order: a Business ID in the cell (`43892`, `Shokher Bazar (22135)`, `22135 - Shokher Bazar`; the name must fit the ID's merchant), then the exact name (case and spacing ignored), then the name with punctuation ignored (`Bright Future/Poron` = `Bright Future/ poron`). Unknown or ambiguous merchants leave I unchanged and are counted in the report; typing the Business ID resolves a same-name merchant.
   `business_master` is refreshed from the KAM funnel every day at 10:00 AM Dhaka time (`/api/cron/kam-funnel-refresh`, `0 4 * * *` UTC in `vercel.json`; an admin can still upload by hand at any time; sheet and tab from `KAM_FUNNEL_SHEET`/`KAM_FUNNEL_TAB` or the last admin sheet upload). A run that would deactivate more than 10% of active merchants is refused and left for an admin upload; the heartbeat is `app_config` key `cron:kam-funnel-refresh:last`.
   Header row: case and spacing differences are accepted, and a blank header cell is written back; any other difference skips that source and the error names the cell.
6. The DB row appears in the Ops-KAM app. A KAM action writes the origin sheet and immediately mirrors that issue to the OSD master `Ops Issues` tab. Scheduled reconciliation retries any mirror failure.
7. The scheduled run also mirrors every division-owned issue, and every issue routed to an active OSD hub, into OSD `Ops Issues`. The mirror matches by Issue ID: missing IDs append, changed A:L values update, and existing column B/M and N:R cells are preserved. New OSD rows receive copied N:P formulas when a formula template exists, plus available Q:R lifecycle timestamps.

There is no division Ops webhook requirement: polling runs every five minutes. The Active-only webhook and Apps Script on-edit trigger are unchanged.

## Schedules and manual runs

`vercel.json` registers `GET /api/cron/ops-issues-sync` every five minutes. It uses the existing `CRON_SECRET`, has a 300-second function timeout, and records its last invocation in `app_config` under `cron:ops-issues-sync:last`.

Dry run (no DB or sheet writes):

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<app-domain>/api/cron/ops-issues-sync?dry=1"
```

Admin-only targeted run:

```bash
curl -X POST "https://<app-domain>/api/sync/ops-issues" \
  -H "Authorization: Bearer <session>" \
  -H "Content-Type: application/json" \
  -d '{"zones":["DIVISION_SYLHET"],"dry":true}'
```

The response includes per-source counts (`rows`, `raised`, `adopted`, `mirrorRows`, `slaWriteBacks`, `kamFilled`, `upserted`, `notified`) plus `osdMirror` (`appended`, `updated`, `unchanged`, `duplicates`, `written`). Any per-source failure is reported in `errors`; a scheduled run with errors returns HTTP 207 and records heartbeat status `error` without stopping the other sources.

## Column H dropdown

`scripts/sync-ops-category-dropdowns.mjs` now also installs the existing E:F dropdowns and a strict HUB Name dropdown in H2:H5000 (or the current grid height, whichever is larger). The H list contains only active `hub_master` rows with `zone = OSD` and `hub_master.division` equal to the selected division.

```bash
node scripts/sync-ops-category-dropdowns.mjs --dry
node scripts/sync-ops-category-dropdowns.mjs
```

The script reads Supabase through `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, and Sheets through `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, and `GOOGLE_OAUTH_REFRESH_TOKEN`. Values may come from the process environment or a local `.env.local` file. Credentials are never printed. A division with no active OSD hubs fails closed rather than installing an empty dropdown. The dropdown affects manual entry; it does not rewrite historical H values. A live run reads back the H2 and final-row validations and reports an error unless both match the requested strict hub list.

## Deployment order

1. Apply migration `033_ops_issue_sla_values.sql` before deploying the app.
2. Deploy the app and ensure all `SHEET_OSD_<DIVISION>` variables are configured.
3. Confirm the `ops-issues-sync` schedule is registered.
4. Run the cron dry run and review source errors, duplicate IDs, KAM misses, and the OSD mirror plan. Historical rows must report zero N:P write-backs.
5. Install/verify the H dropdown with the dropdown script.
6. Run the live sync and verify that a new division row reaches DB, Ops-KAM, and OSD without a duplicate Issue ID, while an existing historical N:P formula remains unchanged.

## Tests

```bash
node --test tests/opsIssues.test.mjs tests/opsLifecycle.test.mjs tests/opsSla.test.mjs tests/opsIssueSync.test.mjs \
  tests/opsMirror.test.mjs tests/opsFormulaRows.test.mjs \
  tests/opsHubDropdowns.test.mjs tests/cronMiddleware.test.mjs
```
