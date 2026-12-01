# Division sheet sync — Apps Script (event-driven)

The event-driven half of the division sync. `docs/division-sync.md` covers the polling half (`/api/sync/divisions`); this document covers the Apps Script triggers, which need no Vercel cron and no Hobby-plan upgrade.

Both directions run on Google's own trigger scheduler:

| Direction | Trigger | What happens |
|---|---|---|
| Sheet → DB | `onDivisionEdit(e)` | On-edit trigger POSTs the edited Active row, plus the indexes of the cells the edit touched, to `/api/webhook/division-sheet`. Sub-second. |
| Sheet → DB | `onDivisionOpsEdit(e)` | On-edit trigger POSTs the edited `Ops Issues` row (A:M) to `/api/webhook/division-ops`. Sub-second. |
| DB → Sheet | `syncDivisionFromDb()` | Time-driven trigger POSTs the sheet's existing Issue IDs to `/api/divisions/feed`, gets back the missing rows, appends them with `SpreadsheetApp`. Every 15 min. |
| DB → Sheet | `refreshDivisionFromDb()` | Time-driven trigger fills blanks and propagates audited OSD Layer 1/2/3 changes into existing Q/R/S cells. Every 15 min. |

## Why Apps Script instead of the poll

- **No Vercel cron.** Google schedules the triggers. Vercel Hobby caps cron at once per day, so a 15-minute poll cannot run there without Pro.
- **No Sheets API quota.** `SpreadsheetApp` is the internal Apps Script service; it does not count against the Sheets API v4 limit. The poll reads `Active!A2:AF` (32 columns × ~272 rows × 8 divisions ≈ 70k cells) every run.
- **No OAuth service account.** The script runs as whoever installs it, bound to that spreadsheet. The `GOOGLE_OAUTH_*` variables and the sheet-sharing requirement do not apply to these 8 sheets.
- **Lower latency.** Sheet → DB is sub-second rather than up to 15 minutes.

## Install, once per division sheet

**The same file works on all 8 division sheets unchanged** — the division is read off the spreadsheet's file name. If the name contains no division (e.g. it is just "Escalation Tracker"), set `DIVISION` at the top of the script or add a `DIVISION` script property; both override the name.

1. Open the division spreadsheet → **Extensions → Apps Script**.
2. Paste `apps-script/division-sync.gs`.
3. **Project Settings → Script Properties → Add property**: `DIVISION_SYNC_SECRET` = the `DIVISION_SYNC_SECRET` value from Vercel.
4. Run `checkDivisionSetup()` — it prints the detected division **and where it came from**, warns if the division is not one of the 8, and warns if `Active!A1` is not `Issue ID`.
5. Run `installDivisionSync()` once and authorise it. It installs the on-edit trigger plus the feed, Ops Issues and guarded-refresh timers. It is idempotent, so running it again does not duplicate triggers.
6. Run `installDivisionOpsEdit()` once for the `Ops Issues` write-back trigger. Do **Sylhet first** and check **Apps Script → Executions** for a clean `SYNCED Ops Issues row …` before installing it on the other seven sheets. To undo: `removeDivisionOpsEdit()`, which leaves the Active sync running.

`checkDivisionSetup()` is the thing to run first whenever anything looks wrong; its `Triggers` line lists what is installed. To undo everything: `removeDivisionSync()`.

## Endpoints

All division endpoints require `Authorization: Bearer $DIVISION_SYNC_SECRET`, or `{ secret }` in a POST body. `CRON_SECRET` is still used by the daily-report cron and is separate.

**`POST /api/divisions/feed`** — read-only. `{ division, tab, have: [...] }`
Returns `{ ok, division, tab, missing, count, rows }`, where `rows` are pre-built in the sheet layout (39 columns for `active`, 12 for `ops`). Only rows whose Issue ID is not in `have` are returned. Writes nothing.

**`POST /api/divisions/refresh`** — read-only. `{ division, rows: [{ row, values: [32 cells A:AF] }] }`
Returns `{ ok, division, stamp, updates, differs, overwrites, skipped }`. `updates` contains blank cells to fill and guarded Q/R/S overwrites. A non-blank Q/R/S overwrite is included only when that exact field has an `audit_log` change after the row's AE baseline. `differs` reports every other non-blank disagreement; those cells are never overwritten. DB values use the same dropdown mapping as the feed (`New` → `Raised`, `In progress` → `In Progress`).

**`POST /api/divisions/refresh/commit`** — audit only. `{ division, receipts: [{ issue_id, row, field, old_value, new_value, row_version }] }`
Called after Apps Script writes a guarded overwrite. Re-checks the DB version/value, records old and new values in `audit_log` and `sync_log`, and is idempotent. It never updates `escalations`.

**`POST /api/webhook/division-sheet`** — `{ division, row, values: [39 cells], changed: [0-based indexes] }`
Plans the row with the same `planPullRow()` the polling path uses, applies the changes (guarded `row_version` update, `audit_log`, `sync_log`, notifications), then writes AD/AE back as the new conflict baseline. The whole row is sent, not just the edited cell, so a multi-cell paste is planned in one request. `changed` is the span the edit covered, reduced to the editable columns: only those cells are written back, and an edited response column wins over a newer DB value (see Conflict rule).

**`POST /api/webhook/division-ops`** — `{ division, row, values: [13 cells A:M], changed: [0-based indexes] }`
Writes a team lead's `Ops Issues` edit to the **OSD master sheet row** (J/K/L/M, through `writeOpsCells`) and then to the mirrored `osd_ops_issues` row in the dedicated OSD project, so the change shows in the app at once instead of after the next mirror snapshot. The app database copy of `ops_issues` is deliberately not written — `/api/ops-issues` excludes OSD-master rows there. Records `audit_log` and `sync_log` in the app database. A J or K value outside the lifecycle vocabulary, a cleared J or K, or feedback over 2000 characters is refused with HTTP 422 and reverted on the division sheet.

## Which columns the sheet may edit

`Active`: **Q, R, S, T** (Layer 1/2/3, Final Response), **V, W** (ISSUE STATUS, Remarks), **AA, AB, AC** (Ops Status, Validation, Issue Category (Ops Type)).

`Ops Issues`: **J** (Issue Status), **K** (Validation), **L** (KAM Feedback), **M** (Team Lead Feedback). N (Response Within), O and P (SLA) are formulas and Q, R are hidden helpers; they are never sent and never written.

Everything else is read-only and is ignored by the on-edit trigger. Edits to a read-only column are logged and dropped — the poll does not revert them either. The requester block (A:P), Division (Z), Row Version (AD), Last Synced At (AE), Response Within (U) and AG:AM are never written from the sheet.

## Conflict rule

`AE` (Last Synced At) is the sheet baseline. A blank DB response field always accepts the sheet value. For non-empty DB values, the webhook and polling load `audit_log` changes after AE and conflict only when the same field changed in the DB. This prevents an unrelated DB edit (for example Ops Status) from blocking a new Layer 1 response. If audit history is unavailable, the conservative row-level rule remains.

**Split rule for an on-edit event.** When the script reports which cells the edit touched, a touched **response column** — Q, R, S, T, AA, AB — wins even if the DB row is newer: that cell is the division's own answer, and it is never dropped because OSD touched the row. The other editable columns (V, W, AC) keep newest-wins. Cells the edit did not touch are never written back, so a paste that happens to cover a stale cell cannot resurrect it. The polling path sends no indexes, so its rule is unchanged: every editable column is compared and newest-wins applies to all of them.

Known dropdown equivalents are normalized before comparison: `Raised` → `New` and `In Progress` → `In progress`.

AD advances after every successful apply. AE advances only when no conflicts remain; otherwise the old AE is preserved so unresolved conflicts remain visible on the next edit. A clean no-op edit after a resolved partial conflict advances AE alone, preventing the earlier sheet-sourced audit entry from blocking the next response.

## Guarded refresh for existing rows

The feed only appends missing rows. `refreshDivisionFromDb()` handles existing rows: it fills blank editable cells and propagates newer OSD Layer 1/2/3 values into Q/R/S.

- `previewDivisionRefresh()` calls the planner and writes nothing. It logs blank fills, each proposed Q/R/S overwrite with `old -> new`, and every protected difference.
- A non-blank overwrite requires field-level `audit_log` evidence after that row's AE baseline. Missing history, same-minute changes and blank DB values never overwrite.
- Apps Script re-checks Issue ID, Division, AD, AE, formula state and the expected old cell immediately before writing. A stale row is skipped in full. A document lock prevents overlapping refreshes.
- Only Q/R/S can overwrite non-blank cells. Final Response, Ops Status, Remarks, Validation, Category, requester fields and all other non-blank cells stay protected.
- After an overwrite, the old/new values are committed to `/api/divisions/refresh/commit`. Pending receipts survive in document properties and are retried. AD/AE advance only after the audit commit and only when no unresolved differences remain.
- `installDivisionRefresh()` idempotently ensures the 15-minute refresh timer exists. `installDivisionSync()` also installs it. `removeDivisionRefresh()` removes only this timer.

For a Preview dry-run, set the **`REFRESH_API`** Script Property on Sylhet to the Preview deployment URL, run `previewDivisionRefresh()`, and inspect the logged overwrite list before running `refreshDivisionFromDb()`. Only refresh/audit calls use that override.

To test the **webhooks** against a Preview deployment, set **`API_URL`** instead: it covers every call, including `onDivisionEdit` and `onDivisionOpsEdit`, which `REFRESH_API` does not. `checkDivisionSetup()` prints `API : … (OVERRIDE - API_URL is set)` while it is active, and each call logs the override. Delete the property when the test is over, or the sheet keeps posting to a deployment Vercel will retire. A `.workers.dev` value is ignored (the retired Cloudflare Worker). If Vercel Deployment Protection is enabled, also set **`VERCEL_BYPASS`** to the project's Protection Bypass token; every app call sends it as `x-vercel-protection-bypass` (webhooks included, which also send `Authorization: Bearer <secret>`), and the token is never logged. Leave the other seven sheets unchanged during the dry-run.

## Initial load

The feed is incremental: it only returns rows that are missing. To load a division's existing issues, run `syncDivisionFromDb()` once by hand (or let the first trigger fire) — it will append everything the sheet does not have yet. 1,159 active OSD issues across the 8 divisions.

The `Ops Issues` tab is separate: `syncDivisionOpsFromDb()` handles it, and the install creates its own timer.

## Caveats

- **One-time manual install per sheet.** Triggers cannot be installed remotely. Eight sheets.
- **`insertRows` before `setValues`.** `getRange()` past the current grid throws "Range not found". This is what bites on the first real run when the sheet is still empty; `appendRows()` guards for it.
- **Time-driven triggers are best-effort** and can lag a few minutes under load. Fine at 15 minutes, not sub-minute.
- **on-edit fires per cell.** A paste of 50 cells fires 50 events. Each sends the whole row, so the result converges, but expect a burst of requests.
- **Failures are logged, not raised.** A down endpoint retries 3 times and then gives up. Check the execution log after the first few runs.
- **Apps Script caps** — 6 minutes per execution on consumer accounts, 30 on Workspace. Appending ~13 rows takes seconds.

## Files

| File | Role |
|---|---|
| `apps-script/division-sync.gs` | The triggers: `onDivisionEdit`, `onDivisionOpsEdit`, `syncDivisionFromDb`, `syncDivisionOpsFromDb`, guarded refresh, install/check |
| `app/api/divisions/feed/route.js` | Read-only feed of missing rows |
| `app/api/divisions/refresh/route.js` | Read-only blank-fill / guarded Q/R/S refresh planner |
| `app/api/divisions/refresh/commit/route.js` | Idempotent audit receipt endpoint for applied Q/R/S overwrites |
| `app/api/webhook/division-sheet/route.js` | Active sheet → DB write-back |
| `app/api/webhook/division-ops/route.js` | Ops Issues sheet → master sheet + `osd_ops_issues` write-back |
| `lib/divisionOpsWrite.mjs` | Pure rules for an Ops Issues edit (which cells may change, what is refused) |
| `lib/divisionOpsIo.js` | The Ops Issues write: master sheet cell, mirror row, audit and sync log |
| `lib/divisionApply.mjs` | The guarded DB write, shared by the on-edit route |
| `lib/divisionConflicts.mjs` | Field-level audit history loader for webhook and polling conflicts |
| `lib/divisionRefresh.mjs` | Pure refresh planner plus the thin Supabase loader |
| `lib/divisionRefreshCommit.mjs` | Guarded, idempotent old/new overwrite audit helper |
| `tests/divisionScript.test.mjs` | VM tests for the `.gs`, including refresh write guards |
| `tests/divisionRefresh.test.mjs` | Planner and fake-DB loader tests |
| `tests/divisionRefreshRoute.test.mjs` | Route/auth/middleware wiring checks |

## The Apps Script is tested, not just written

`tests/divisionScript.test.mjs` executes `apps-script/division-sync.gs` in a `vm` context with `SpreadsheetApp`, `UrlFetchApp`, `ScriptApp` and `PropertiesService` stubbed, and asserts on the real behaviour: which columns reach the webhook, that the whole row is sent, that a paste reports every editable column it covered, that an `Ops Issues` edit posts A:M to the ops webhook, that a 4xx is not retried while a 5xx and a network throw are, that `insertRows` runs before `setValues`, that a ragged payload is refused, and that the division is detected correctly for all 8 names.

This exists because of a bug that shipped in the first version of the script: the file header comment was left unterminated, which makes the whole file one long comment. `node --check` passes on that, because a file containing only a comment is valid — so the script defined **zero functions** and nothing noticed. The first test in the file guards against exactly that, and the second checks that block comments are balanced. Reintroducing the bug now fails the VM suite.

One trap worth knowing if you extend these tests: the `.gs` runs in its own realm, so its `JSON.parse` builds arrays on the VM's `Array.prototype`. `deepStrictEqual` compares prototypes, so the sandbox is handed the Node realm's `JSON` — otherwise every payload crossing out of the VM fails to compare.

`lib/divisionPull.js` keeps its own inline copy of the apply step for the polling path. It was deliberately left alone; the two copies are 20 lines apart and should be merged on a future cleanup.
