# Division sheets <-> DB (OSD sub-sheets, one per division)

Route: `GET|POST /api/sync/divisions`. Each run, per division: **pull** (sheet responses -> DB), then **push** (new DB issues -> sheet).
The event-driven half is `POST /api/webhook/division-sheet` (Active tab) and `POST /api/webhook/division-ops` (Ops Issues tab), both fired by Apps Script triggers.
Files: `lib/divisionRows.mjs` and `lib/divisionSync.js` (push), `lib/divisionPull.mjs` and `lib/divisionPull.js` (pull), `app/api/sync/divisions/route.js`, `lib/divisionOpsWrite.mjs` and `lib/divisionOpsIo.js` (Ops Issues write-back).

## Routing
An OSD escalation belongs to a division when its `concern_hub` is an active OSD hub with that `hub_master.division`.
`escalations.division` is not used (mostly empty for OSD).

## Push: DB -> division sheet
- Appends issues not yet on the sheet, to `Active` (A:T and V:AF) and to `Ops Issues` (A:L, from `ops_issues`).
- Never overwrites an existing row. This append path does not write U or AG:AM.
- Writes RAW, so issue text such as `=...` stays text. Reads back each new row to confirm its position.

## Response Within mirror (DB -> Active!U)

`GET|POST /api/cron/division-response-times` runs every 15 minutes. In addition to the `AK:AM` timestamp mirror, it calls the Postgres RPC `get_escalation_response_within(issue_ids[], now())` and writes the returned text to `Active!U` for every matching row.

The DB calculation uses Asia/Dhaka office hours **12:00 PM–8:00 PM, Sunday through Saturday**, chained Layer 1/2/3 durations of **1/2/2 office hours**, and these display rules:

- no response: active `Layer 1/2/3 - <deadline>`, then `Overdue`;
- highest answered layer on/before its deadline: `Responded`;
- highest answered layer after its deadline: `Responded late`;
- response text without a reliable timestamp: `Responded`.

The mirror writes plain text with `RAW`, replaces stale static values or formulas, skips rows that cannot be tied back to the DB, preserves U when the DB cannot calculate a value, and verifies every written cell. Use `?division=Sylhet&dry=1` to preview one division.

## Pull: division sheet -> DB (response write-back)
Editable on the division sheet (Active tab):

| Column | Field |
|---|---|
| Q Layer 1 Response | layer1_response |
| R Layer 2 Response | layer2_response |
| S Layer 3 Response | layer3_response |
| T Final Response | final_response |
| V ISSUE STATUS | ops_issue_status |
| W Remarks | remarks |
| AA Ops Status | ops_status |
| AB Validation | validation |
| AC Issue Category (Ops Type) | ops_category |

Read-only from the sheet: requester fields (A:P), Division (Z), Row Version (AD), Last Synced At (AE), Response Within (U), AG:AM. Edits to these are ignored; U is owned by the DB response-within mirror.

Rules (same as `app/api/webhook/sheet/route.js`):
- Each applied change: `row_version + 1`, `updated_at` now, `completed_at` when Ops Status is Completed (first time kept, cleared otherwise), `issue_response_datetime` on the first layer response.
- Writes an `audit_log` row (source `sheet`, actor `division:<Name>`), a `sync_log` row (`sheet_to_db`), and a bell notification. The bell rings only for a Layer 1/2/3 response and for Ops Status reaching `Completed`; Final Response, ISSUE STATUS and Validation edits are silent (`lib/notify.js`).
- Guarded update: only applies if `row_version` is still the one read. Otherwise counted as `raced` and picked up next run.
- A cleared sheet cell clears the DB field (stored as null). Sheet is the source of truth for these columns.
- After a write, AD (Row Version) is written back. AE (Last Synced At) is also advanced when no conflicts remain; otherwise the old AE is kept so unresolved conflicts stay visible.

**Conflict rule.** The Apps Script trigger reports which cells the edit touched, and that splits the rule in two:

- An edited **response column** (Q, R, S, T, AA, AB) wins even when the DB row is newer. That cell is the division's own answer, so it is never dropped because OSD touched the row.
- An edited **other column** (V, W, AC) keeps newest-wins.
- A cell the edit did not touch is never written back, so a wide paste cannot resurrect a stale value.

The polling path (`/api/sync/divisions`) sends no touched-column list, so it compares every editable column and applies newest-wins to all of them.

A blank DB field never blocks a sheet response: the sheet value is accepted because there is no DB value to preserve. For a non-empty DB value, the pull loads `audit_log` changes after the sheet's Last Synced At and conflicts only when that same field changed in the DB. An unrelated DB edit no longer blocks every response. If audit history cannot be loaded, the conservative row-level rule remains: a newer DB row blocks non-empty sheet changes. Known dropdown equivalents (`Raised` → `New`, `In Progress` → `In progress`) are normalized before comparison.

AD always advances after a successful apply. AE advances only when no conflicts remain; otherwise the old AE is kept so unresolved field-level conflicts stay visible on the next edit. When a resolved conflict leaves the sheet and DB equal, a clean no-op sync advances AE alone so the earlier partial apply cannot block the next response.

## Ops Issues write-back (division sheet -> OSD master + mirror DB)

A team lead edits **J** (Issue Status), **K** (Validation), **L** (KAM Feedback) or **M** (Team Lead Feedback) on their division's `Ops Issues` tab. `onDivisionOpsEdit` POSTs the row (A:M) plus the touched columns to `/api/webhook/division-ops`, which writes:

1. the same cells on the **OSD master sheet** row, found by Issue ID (`writeOpsCells` in `lib/opsIssueSync.js`). The master sheet is the mirror's source of truth, and its formulas recalculate the SLA helpers from the new J value;
2. the mirrored row in **`osd_ops_issues`** in the dedicated OSD project, so the change shows in the app at once instead of after the next mirror snapshot.

The app database copy (`public.ops_issues`) is deliberately **not** written: `/api/ops-issues` excludes OSD-master rows there, so writing them would create a second, stale source of truth for the same issue. `audit_log` and `sync_log` are recorded in the app database, like the Active webhook.

Refused and reverted on the division sheet: a J value outside `Raised, Picked, In Progress, Resolved, Not Resolved`, a K value outside `Valid, Invalid, Duplicate, No proper info`, a cleared J or K, or feedback over 2000 characters. L and M may be cleared. HTTP 422, with the reasons in `blocked`.

## Existing-row refresh (blank fills + guarded OSD Layer 1/2/3 propagation)

`POST /api/divisions/refresh` is the read-only planner used by `refreshDivisionFromDb()` in `apps-script/division-sync.gs`. It accepts the current Active A:AF rows and returns:

- blank editable cells to fill from non-blank DB values;
- **Q/R/S only** non-blank overwrites when `audit_log` proves that the same `layer1_response`, `layer2_response` or `layer3_response` changed after that row's AE baseline;
- every other non-blank difference as a protected conflict.

Blank DB values never erase sheet responses. Missing/invalid AE, missing audit history, same-minute audit entries, formulas, stale plans and concurrent sheet edits block the affected row. Immediately before writing, Apps Script re-checks the Issue ID, Division, AD, AE, formula state and expected old cell value. A row is all-or-nothing.

After a guarded overwrite, Apps Script calls `POST /api/divisions/refresh/commit`. That endpoint re-checks the DB `row_version` and current field value, then records both the old division value and the new OSD value in `audit_log` (source `division_refresh`) and `sync_log`. Receipts are idempotent and persisted in the sheet's document properties until committed. **AD/AE advance only after the receipt is recorded and the row has no unresolved differences.** Final Response, Ops Status, Remarks, Validation, Category, requester fields and every other non-blank column remain protected.

See `docs/division-sync-apps-script.md` for the Preview override and idempotent trigger commands.

## Env vars (Vercel project, not in code)
| Division | Variable | Sheet ID |
|---|---|---|
| Sylhet | `SHEET_OSD_SYLHET` | 1sDDQvHBdTW3wrG8QApf8bVXzXNxWr1wlEZpznskD_d4 |
| Rangpur | `SHEET_OSD_RANGPUR` | 1-pULNlg_oCqdulmZ4IWkpWappTwKYMSD1Y3oxkfxLHA |
| Rajshahi | `SHEET_OSD_RAJSHAHI` | 14mhobddJa3wKthF8ke81L8gVCDyjtShLUczICCpCyFM |
| Mymensingh | `SHEET_OSD_MYMENSINGH` | 1p9FDmhRcftofl6b7ReprJsM2Qbq_7U2UvCyKtKCLMc8 |
| Khulna | `SHEET_OSD_KHULNA` | 1qyJ5PQkeM6jNuJsz3-b-yq5xLi84fH12ZIgsh1YeLUw |
| Meghna | `SHEET_OSD_MEGHNA` | 1Tmo-GVNJUNxGH_BsTMPIzowMheScSoPUDZIuWus0x4k |
| Barishal | `SHEET_OSD_BARISHAL` | 1W4I_lqr0IQ8uWjcsdNNxspyWgl1rTAw9dVvQ9nlIlpc |
| Dhaka | `SHEET_OSD_DHAKA` | 1Kf5s3xtZ8dxdBKclbwj9RAISt-q8qiSF_tbzMwFzWmQ |

A division with no variable set is skipped and reported. Division routes use `DIVISION_SYNC_SECRET`; the response-time/Response Within cron accepts `CRON_SECRET` or `DIVISION_SYNC_SECRET`; the daily-report cron keeps `CRON_SECRET`. Other existing vars: `GOOGLE_OAUTH_*`, `SUPABASE_SERVICE_ROLE_KEY`.

## Check before the schedule runs
```
curl -H "Authorization: Bearer $DIVISION_SYNC_SECRET" "https://<app-domain>/api/sync/divisions?dry=1&division=Sylhet"
```
`dry=1` writes nothing. It returns the planned changes, conflicts and append counts. Use `&mode=pull` or `&mode=push` to test one direction.

## Schedule (every 5 minutes): add to vercel.json
```json
"crons": [
  { "path": "/api/sync/divisions", "schedule": "*/5 * * * *" }
]
```
Not added here: Vercel trigger changes are made by the project owner. Hobby plans limit cron frequency, so check the plan first.

## Response mirror cron heartbeat

Scheduled `/api/cron/division-response-times` runs record their start and finish in `app_config` under `cron:division-response-times:last`. The heartbeat includes the spreadsheet ID used for every division plus the AK:AM and U comparison/write/verification totals, so a missing environment variable, Sheets error, or failed read-back is visible without exposing sheet contents. The route allows 300 seconds so all eight divisions can complete in one invocation.

## Known gaps
1. **Conflicts can wait.** A sheet edit blocked by a conflict is not retried automatically. The DB value stays and the sheet keeps the typed value until someone fixes it. Watch the `conflicts` output.
2. **Non-layer conflicts remain protected.** `/api/divisions/refresh` propagates audited OSD changes to Q/R/S, but Final Response, Ops Status, Remarks, Validation, Category and other non-blank differences are still reported and left alone.
3. **Column U is DB-owned.** Do not replace it with a sheet formula or write `issue_pick_time` into it. The response-within cron is the only writer for division U; the zone writer leaves U untouched.
4. **Historical timestamp gaps remain.** `AK:AM` only contains timestamps supported by the DB/audit evidence; missing Layer 2/3 times are not fabricated.
5. **Timestamp mirror verification.** The cron rereads written `AK:AM` and `U` cells and reports any failed rows.
6. **Ops Issues triggers are installed per sheet by hand.** Until `installDivisionOpsEdit()` has been run on a division sheet, that division's J/K/L/M edits stay on the sheet. Sylhet first, then the other seven.
7. **`ops_issues.team_lead_feedback`** is added by `supabase/migrations/034_ops_issues_team_lead_feedback.sql`. It was applied by hand to the live project on 1 Dec 2026; the migration is idempotent, so re-running it is a no-op.
