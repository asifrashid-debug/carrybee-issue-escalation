# Zone sheets <-> DB (ISD & CTG hub sheets)

The two non-OSD hub sheets sync with the database under the five-point zone spec. The OSD master
sheet and the 8 OSD division sheets keep their existing pipelines (`/api/webhook/sheet`,
`/api/webhook/division-sheet`, `/api/divisions/*`) - nothing there changes.

| # | Spec | Where it lives |
|---|------|----------------|
| 1 | tracker -> DB -> DB pushes row values into the sheet | `POST /api/zones/feed` + `apps-script/zone-sync.gs` `syncZoneFromDb()` (15 min); raise-time `pushToSheet` writes new rows immediately |
| 2 | sheet supplies **Q,R,S,T,AA,AB** -> DB -> tracker | `POST /api/webhook/zone-sheet` (on-edit, sub-second) via `planPullRow()` zone mode; V, W, AC also sync (accepted default) |
| 3 | **AG-AI calculated in DB** -> pushed to the sheet | refresh planner `derived` cells + `pushFields`/`applyWrites` after every edit |
| 4 | **AK-AM from DB layer1/2/3 times** -> sheet | cron `/api/cron/zone-response-times` (15 min), refresh `derived.layer_times`, webhook `cellPlan` on a layer edit, raise-time row write |
| 5 | **U calculated in DB** -> sheet | cron `/api/cron/zone-response-times` via RPC `get_escalation_response_within` |

Sheet side: `apps-script/zone-sync.gs` (one file, pasted into the ISD and CTG sheets).
Server side:

| File | Role |
|------|------|
| `lib/zoneSync.mjs` | `ZONE_SYNC_ZONES = ['ISD','CTG']`, `zoneSheetId()`, `ZONE_SLA_COL` |
| `lib/divisionPull.mjs` | `planPullRow()` - zone mode identifies rows by `dbRow.zone` (column Z is blank on hub rows) |
| `lib/divisionApply.mjs` | `applyRowChanges()` - audit actor `zone:<zone>` when called with `zone` |
| `lib/divisionRefresh.mjs` | `planRefreshRows()`/`loadRefreshPlan()` - zone mode: fills + stamps only, **never** overwrites a non-blank response cell (the sheet owns Q/R/S) |
| `lib/sheets.js` | `cellPlan` adds AK:AM on layer edits for OSD/ISD/CTG; `pushToSheet` includes layer times for the same hubs |
| `app/api/webhook/zone-sheet/route.js` | sheet -> DB event webhook |
| `app/api/zones/feed/route.js` | missing-rows feed (rows pre-built with `escToRow`, incl. AG:AI + AK:AM) |
| `app/api/zones/refresh/route.js` | read-only planner: blank fills + AD/AE stamp + derived write plan |
| `app/api/cron/zone-response-times/route.js` | U + AK:AM mirror every 15 min (Vercel cron) |

Auth for every zone route is `DIVISION_SYNC_SECRET` - the same secret the division sheets use
(Bearer header or `secret` in the body). All three Apps Script routes are on the middleware
public list; `/api/cron/*` already was.

## Direction rules (sheet -> DB)

Editable on the zone sheet (Active tab): Q, R, S, T, V, W, AA, AB, AC - identical field map to
the division sheets (`PULL_FIELDS` in `lib/divisionPull.mjs`).

- An edited **response column** (Q, R, S, T, AA, AB) wins even when the DB row is newer; the
  touched-column list from the Apps Script trigger guarantees a wide paste cannot resurrect a
  stale value into a cell it did not touch.
- V, W, AC keep newest-wins. Everything else (A:P requester fields, Z, AD, AE, U, AG:AM) is
  read-only from the sheet.
- Same DB rules as OSD: `row_version + 1`, `completed_at` on Completed (first time kept),
  `issue_response_datetime` on the first layer response, cleared cells stored as null,
  guarded by `row_version` (a concurrent DB write reports `raced` instead of overwriting).
- Final Response guard: Ops Status cannot become Completed without Final Response, and Final
  Response cannot be cleared while Completed. A blocked cell is reverted on the sheet.
- Conflict baseline: AD/AE written back after every apply; AE advances only when no conflicts
  remain, so unresolved conflicts stay visible on the next edit.
- After the DB write: the changed cells + AD:AI (stamps and derived AG:AI) + Y-when-blank are
  pushed back to the row, and AK:AM ride along when a layer response changed (point 4).

## Direction rules (DB -> sheet)

- **Raise**: `pushToSheet` appends/updates the full row, including AD/AE stamps and AK:AM.
- **Feed (15 min)**: rows present in the DB but missing from the sheet are appended complete
  (39 cells, derived AG:AI and layer times included).
- **Refresh (15 min)**: blank editable cells are filled from the DB; AD/AE are stamped when the
  row had writes and no differences; Y is filled only where blank; AG:AI are always recalculated
  from the DB; AK:AM are always rewritten from `escalations.layerN_response_time`. A non-blank
  difference is **reported, never overwritten** - the sheet owns the response columns. Stale
  baselines (Issue ID / AD / AE moved since planning) block the whole row before any write.
- **Cron (15 min)**: `Active!U` from the DB RPC (replacing any legacy U formula by design) and
  `Active!AK:AM` drift repair, with read-back verification. `?zone=ISD&dry=1` previews.

## Install (once per sheet: ISD, then CTG)

1. Paste `apps-script/zone-sync.gs` into the sheet's Apps Script editor (Extensions > Apps Script).
2. Project Settings > Script Properties: `DIVISION_SYNC_SECRET` = the Vercel
   `DIVISION_SYNC_SECRET` (same value the division sheets use).
3. If the spreadsheet name contains neither `ISD` nor `CTG`, set the `ZONE` script property.
4. Run `checkZoneSetup()` - confirm zone, secret, triggers, and that Active has >= 39 columns
   (it warns otherwise: AK:AM cannot be written on a narrower grid).
5. Run `installZoneSync()` once and authorise it (on-edit trigger + feed/refresh timers, idempotent).
6. Run `previewZoneRefresh()` once to see the first plan without writing.

Optional Preview testing: `API_URL` + `VERCEL_BYPASS` script properties on that one sheet
(delete afterwards). Rollback: run `removeZoneSync()`.

## Test matrix (after install)

1. **Raise an issue for the zone** -> row appears on the sheet within 15 min (feed), stamped AD/AE.
2. **Edit Q/R/S/T/AA/AB on the sheet** -> tracker updated in seconds; A:P untouched; AD/AE move.
   Edit a read-only column -> nothing sent.
3. **Edit an ops field in the tracker** -> AG:AI on that row refresh (webhook write-back, then
   refresh/cron as backstop).
4. **Answer a layer (sheet or tracker)** -> `layerN_response_time` lands in AK/AL/AM within 15 min
   (cron) or immediately (edit path).
5. **Response Within (U)** -> DB-calculated value on the sheet within 15 min of the cron run.

Watch `sync_log` (direction `sheet_to_db` / `db_to_sheet`, actor `zone:*`) and Apps Script
Executions for the first 24 h.

## Out of scope (unchanged)

- The zone sheets' **Ops Issues** tabs keep their existing sync (`lib/opsIssues.mjs` routes).
- The **OSD** master sheet and division sheets: untouched pipelines.
- Owner-only column protections (division-only feature) are not ported.
