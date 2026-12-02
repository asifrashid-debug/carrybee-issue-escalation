# Division sheet sync — Apps Script (event-driven)

The event-driven half of the division sync. `docs/division-sync.md` covers the polling half (`/api/sync/divisions`); this document covers the Apps Script triggers, which need no Vercel cron and no Hobby-plan upgrade.

Both directions run on Google's own trigger scheduler:

| Direction | Trigger | What happens |
|---|---|---|
| Sheet → DB | `onDivisionEdit(e)` | On-edit trigger POSTs the edited Active row to `/api/webhook/division-sheet`. Sub-second. |
| Ops Issues | `divisionOpsIssuesOnEdit(e)` | Stamps B when Consignment ID or Merchant Name is first entered; keeps date + time format. N:P are DB-calculated static values and Q:R helpers are not used. |
| DB → Sheet | `syncDivisionFromDb()` | Time-driven trigger POSTs the sheet's existing Issue IDs to `/api/divisions/feed`, gets back the missing rows, appends them with `SpreadsheetApp`. Every 15 min. |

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
5. Run `installDivisionSync()` once and authorise it. This installs the Active webhook trigger, the Ops Issues raise-time trigger, the sync/refresh timers, and the owner-only column protections.
6. Run `formatOpsIssueTimestamps()` once. It changes existing Ops Issues B cells from date-only to date + time without changing their stored values.
7. On an existing install, run `installDivisionProtections()` once to apply only the protection rules without reinstalling triggers.

`checkDivisionSetup()` is the thing to run first whenever anything looks wrong. It prints the managed protection ranges. To undo triggers: `removeDivisionSync()`. To remove only the managed protections: `removeDivisionProtections()`.

## Endpoints

All division endpoints require `Authorization: Bearer $DIVISION_SYNC_SECRET`, or `{ secret }` in a POST body. `CRON_SECRET` is still used by the daily-report cron and is separate.

**`POST /api/divisions/feed`** — `{ division, tab, have: [...] }`
Returns `{ ok, division, tab, missing, count, rows }`, where `rows` are pre-built in the sheet layout (39 columns for `active`, 16 for `ops`: A:L issue fields, M Team Lead Feedback, N:P static DB-calculated values). Only rows whose Issue ID is not in `have` are returned. For missing Ops rows it also sets the DB forward-projection marker; it never marks or rewrites rows already on the sheet.

**`POST /api/divisions/refresh`** — read-only. `{ division, rows: [{ row, values: [32 cells A:AF] }] }`
Returns `{ ok, division, stamp, updates, differs, skipped }`. `updates` contains blank cells to fill and, only for rows with no differences, the AD/AE stamp to write. `differs` reports non-blank sheet values that disagree with the DB. DB values use the same dropdown mapping as the feed (`New` → `Raised`, `In progress` → `In Progress`).

A nonblank Layer 1/2/3 difference may be overwritten **only** when `audit_log` contains a newer change to that same field after the row's AE baseline; the update is marked `overwrite: true` and identifies the DB change timestamp. Final Response (T) is never overwritten, and any other nonblank difference is preserved and reported. A blank DB value never clears a nonblank sheet response. When planned cells are written, the script commits their audit receipts to `/api/divisions/refresh/commit`, then re-checks AD/AE before writing the new baseline.

**`POST /api/webhook/division-sheet`** — `{ division, row, values: [39 cells] }`
Plans the row with the same `planPullRow()` the polling path uses, applies the changes (guarded `row_version` update, `audit_log`, `sync_log`, notifications), then writes AD/AE back as the new conflict baseline. The whole row is sent, not just the edited cell, so a multi-cell paste is planned in one request.

## Owner-only column protections

`installDivisionProtections()` creates idempotent, non-warning protected ranges with the spreadsheet owner as the only editor:

- `Active`: **A:P**, **U:Z**, **AC:AM**
- `Ops Issues`: **A:B**, **I:R**

External editors therefore keep access only to `Active` **Q:T** and **AA:AB**, and `Ops Issues` **C:H**. The owner and owner-run sync scripts can still edit every cell. Existing protections created by this installer are updated in place; unrelated protections are left alone.

## Which columns trigger sheet → DB sync

When the owner edits `Active`, these columns trigger the webhook: **Q, R, S, T** (Layer 1/2/3, Final Response), **V, W** (ISSUE STATUS, Remarks), **AA, AB, AC** (Ops Status, Validation, Issue Category (Ops Type)). Protection does not block the owner or the owner-run trigger; it blocks external editors from changing those columns in the first place.

## Conflict rule

`AE` (Last Synced At) is the sheet baseline. A blank DB response field always accepts the sheet value. For non-empty DB values, the webhook and polling load `audit_log` changes after AE and conflict only when the same field changed in the DB. This prevents an unrelated DB edit (for example Ops Status) from blocking a new Layer 1 response. If audit history is unavailable, the conservative row-level rule remains.

Known dropdown equivalents are normalized before comparison: `Raised` → `New` and `In Progress` → `In progress`.

AD advances after every successful apply. AE advances only when no conflicts remain; otherwise the old AE is preserved so unresolved conflicts remain visible on the next edit. A clean no-op edit after a resolved partial conflict advances AE alone, preventing the earlier sheet-sourced audit entry from blocking the next response.

## Guarded refresh for existing rows

The feed only appends missing rows. `refreshDivisionFromDb()` handles the other case: an existing row has a blank response/status cell and the DB now has a value, or a nonblank Q/R/S value has newer same-field DB audit evidence.

- `previewDivisionRefresh()` calls the planner and writes nothing. It logs every fill, guarded overwrite, and protected difference.
- `refreshDivisionFromDb()` re-checks the issue ID, baseline value, and formula state immediately before each write. A nonblank Q/R/S cell is replaceable only when the planner returned `overwrite: true` for that cell; T and other protected differences are never overwritten.
- AD/AE are stamped only when every planned cell on that row was written and the row had no unresolved difference. Pending audit receipts are stored in document properties so a failed commit can be retried before the next plan; stale receipts are discarded and replanned.
- `installDivisionRefresh()` adds a separate 15-minute timer and is idempotent. It does not change the existing on-edit, feed, or Ops Issues triggers. `removeDivisionRefresh()` removes only this timer.

For a Preview test, set the **`REFRESH_API`** Script Property on Sylhet to the Preview deployment URL. Refresh and refresh-audit calls use that override; the existing feed and sheet → DB calls stay on production. Legacy `.workers.dev` values are ignored rather than used. If Vercel Deployment Protection is enabled, also set **`VERCEL_BYPASS`** to the project's Protection Bypass token; refresh calls send it as `x-vercel-protection-bypass`, and the token is never logged. Leave the other seven sheets unchanged.

After any authorized refresh, read back the complete Sylhet `Active!A2:AE301` range and compare all four response fields plus AD/AE by issue ID. A successful HTTP response alone is not verification.

## Initial load

The feed is incremental: it only returns rows that are missing. To load a division's existing issues, run `syncDivisionFromDb()` once by hand (or let the first trigger fire) — it will append everything the sheet does not have yet. 1,159 active OSD issues across the 8 divisions.

The `Ops Issues` tab is separate: `syncDivisionOpsFromDb()` remains an append-only DB feed, while the five-minute `/api/cron/ops-issues-sync` job owns sheet-to-DB ingestion, KAM routing, OSD projection, and column I enrichment. See `docs/ops-issues-sync.md`.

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
| `apps-script/division-sync.gs` | The triggers: `onDivisionEdit`, `syncDivisionFromDb`, `syncDivisionOpsFromDb`, blank-cell refresh, install/check |
| `app/api/divisions/feed/route.js` | Read-only feed of missing rows |
| `app/api/divisions/refresh/route.js` | Read-only blank-cell refresh planner |
| `app/api/webhook/division-sheet/route.js` | Sheet → DB write-back |
| `lib/divisionApply.mjs` | The guarded DB write, shared by the on-edit route |
| `lib/divisionConflicts.mjs` | Field-level audit history loader for webhook and polling conflicts |
| `lib/divisionRefresh.mjs` | Pure refresh planner plus the thin Supabase loader |
| `tests/divisionScript.test.mjs` | VM tests for the `.gs`, including refresh write guards |
| `tests/divisionRefresh.test.mjs` | Planner and fake-DB loader tests |
| `tests/divisionRefreshRoute.test.mjs` | Route/auth/middleware wiring checks |

## The Apps Script is tested, not just written

`tests/divisionScript.test.mjs` executes `apps-script/division-sync.gs` in a `vm` context with `SpreadsheetApp`, `UrlFetchApp`, `ScriptApp` and `PropertiesService` stubbed, and asserts on the real behaviour: which columns reach the webhook, that the whole row is sent, that a 4xx is not retried while a 5xx and a network throw are, that `insertRows` runs before `setValues`, that a ragged payload is refused, and that the division is detected correctly for all 8 names.

This exists because of a bug that shipped in the first version of the script: the file header comment was left unterminated, which makes the whole file one long comment. `node --check` passes on that, because a file containing only a comment is valid — so the script defined **zero functions** and nothing noticed. The first test in the file guards against exactly that, and the second checks that block comments are balanced. Reintroducing the bug now fails the VM suite.

One trap worth knowing if you extend these tests: the `.gs` runs in its own realm, so its `JSON.parse` builds arrays on the VM's `Array.prototype`. `deepStrictEqual` compares prototypes, so the sandbox is handed the Node realm's `JSON` — otherwise every payload crossing out of the VM fails to compare.

`lib/divisionPull.js` keeps its own inline copy of the apply step for the polling path. It was deliberately left alone; the two copies are 20 lines apart and should be merged on a future cleanup.
