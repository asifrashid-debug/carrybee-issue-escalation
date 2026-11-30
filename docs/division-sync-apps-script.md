# Division sheet sync — Apps Script (event-driven)

The event-driven half of the division sync. `docs/division-sync.md` covers the polling half (`/api/sync/divisions`); this document covers the Apps Script triggers, which need no Vercel cron and no Hobby-plan upgrade.

Both directions run on Google's own trigger scheduler:

| Direction | Trigger | What happens |
|---|---|---|
| Sheet → DB | `onDivisionEdit(e)` | On-edit trigger POSTs the edited Active row to `/api/webhook/division-sheet`. Sub-second. |
| DB → Sheet | `syncDivisionFromDb()` | Time-driven trigger POSTs the sheet's existing Issue IDs to `/api/divisions/feed`, gets back the missing rows, appends them with `SpreadsheetApp`. Every 15 min. |

## Why Apps Script instead of the poll

- **No Vercel cron.** Google schedules the triggers. Vercel Hobby caps cron at once per day, so a 15-minute poll cannot run there without Pro.
- **No Sheets API quota.** `SpreadsheetApp` is the internal Apps Script service; it does not count against the Sheets API v4 limit. The poll reads `Active!A2:AF` (32 columns × ~272 rows × 8 divisions ≈ 70k cells) every run.
- **No OAuth service account.** The script runs as whoever installs it, bound to that spreadsheet. The `GOOGLE_OAUTH_*` variables and the sheet-sharing requirement do not apply to these 8 sheets.
- **Lower latency.** Sheet → DB is sub-second rather than up to 15 minutes.

## Install, once per division sheet

1. Open the division spreadsheet → **Extensions → Apps Script**.
2. Paste `apps-script/division-sync.gs`.
3. Set `DIVISION` at the top to this sheet's division (`Sylhet`, `Rangpur`, `Rajshahi`, `Mymensingh`, `Khulna`, `Meghna`, `Barishal`, `Dhaka`).
4. **Project Settings → Script Properties → Add property**: `DIVISION_SYNC_SECRET` = the `CRON_SECRET` value from Vercel.
5. Run `installDivisionSync()` once and authorise it.

Run `checkDivisionSetup()` at any time to see what is configured and whether `Active!A1` is really `Issue ID`.

To undo: `removeDivisionSync()`.

## Endpoints

Both require `Authorization: Bearer $CRON_SECRET`, or `{ secret }` in a POST body (the same shape `apps-script/Code.gs` already uses).

**`POST /api/divisions/feed`** — read-only. `{ division, tab, have: [...] }`
Returns `{ ok, division, tab, missing, count, rows }`, where `rows` are pre-built in the sheet layout (39 columns for `active`, 12 for `ops`). Only rows whose Issue ID is not in `have` are returned. Writes nothing.

**`POST /api/webhook/division-sheet`** — `{ division, row, values: [39 cells] }`
Plans the row with the same `planPullRow()` the polling path uses, applies the changes (guarded `row_version` update, `audit_log`, `sync_log`, notifications), then writes AD/AE back as the new conflict baseline. The whole row is sent, not just the edited cell, so a multi-cell paste is planned in one request.

## Which columns the sheet may edit

`Active`: **Q, R, S, T** (Layer 1/2/3, Final Response), **V, W** (ISSUE STATUS, Remarks), **AA, AB, AC** (Ops Status, Validation, Issue Category (Ops Type)).

Everything else is read-only and is ignored by the on-edit trigger. Edits to a read-only column are logged and dropped — the poll does not revert them either. The requester block (A:P), Division (Z), Row Version (AD), Last Synced At (AE), Response Within (U) and AG:AM are never written from the sheet.

## Conflict rule

`AE` (Last Synced At) is the time the DB last wrote the row to the sheet. If the DB row changed after that (`updated_at`, compared to the minute, because AE has minute precision), the sheet edit is **not** applied — the DB keeps its value and the conflict is reported in the response. Otherwise the sheet value wins.

AE is only stamped on a successful apply. A conflicted row keeps its stale AE on purpose, so it keeps reporting the conflict until someone resolves it.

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
| `apps-script/division-sync.gs` | The triggers: `onDivisionEdit`, `syncDivisionFromDb`, `syncDivisionOpsFromDb`, install/check |
| `app/api/divisions/feed/route.js` | Read-only feed of missing rows |
| `app/api/webhook/division-sheet/route.js` | Sheet → DB write-back |
| `lib/divisionApply.mjs` | The guarded DB write, shared by the on-edit route |

`lib/divisionPull.js` keeps its own inline copy of the apply step for the polling path. It was deliberately left alone so the shipped 655/655 suite stays untouched; the two copies are 20 lines apart and should be merged on a future cleanup.
