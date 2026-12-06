# Sheet → DB catch-up (backfill) for the hub response columns

When the zone spreadsheet's `onEdit` webhook stops firing (broken trigger, revoked
authorization, bad secret), Layer 1–3 and Final Response cells typed into the sheet
never reach the tracker. This catch-up function re-posts every non-empty response
cell so the database catches up.

The webhook is **idempotent**: a value the database already holds is skipped
(`{ ok: true, unchanged: true }`) — no audit row, no notification, no row-version
bump. Re-running the function is always safe; it only writes real changes.

## When to use it

- After fixing/recreating the `onEdit` trigger in a zone spreadsheet (ISD / CTG / OSD).
- Any time `sync_log` shows `sheet_to_db` events for a zone have gone quiet while
  teams keep typing responses.

## How to run

1. Open the zone spreadsheet → **Extensions → Apps Script**.
2. Paste the function below into a new file (e.g. `Backfill.gs`) and save.
3. In **Project Settings → Script Properties**, make sure `WEBHOOK_SECRET` exists
   with the same value as Vercel's `WEBHOOK_SECRET` (the onEdit script's property
   name may differ — if so, change `getProperty('WEBHOOK_SECRET')` to match).
4. Select `backfillLayerResponses` in the function dropdown → **Run**.
5. Open **Executions** (or View → Logs): each run pauses before the 6-minute Apps
   Script limit and stores its cursor in the `backfillRowStart` Script Property.
   **Run it again and again until the log says `backfill complete`.**
6. When finished, the cursor property is cleared automatically.

Typical runs post only cells the database is missing; a fully synced sheet finishes
in one or two runs with everything reported as `unchanged`.

## Verify

Afterwards, confirm in the tracker (or ask ops to run a check): `sync_log` shows
fresh `sheet_to_db` successes for the zone, and the issue drawer shows the typed
layer responses instead of "Late / Awaiting Final Response".

## The function

```js
/**
 * Catch-up: re-post every non-empty Layer 1-3 / Final Response cell (Q,R,S,T)
 * of the Active tab to the tracker webhook. The webhook skips values the DB
 * already holds, so re-running is safe and only real changes are written.
 *
 * Resumable: stores its row cursor in the `backfillRowStart` Script Property
 * and pauses before the Apps Script execution limit. Re-run until it logs
 * "backfill complete".
 */
function backfillLayerResponses() {
  const URL_ = 'https://carrybee-escalation-tracker.vercel.app/api/webhook/sheet';
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('WEBHOOK_SECRET');
  if (!secret) throw new Error('Set the WEBHOOK_SECRET Script Property (same value as Vercel).');

  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Active');
  if (!sheet) throw new Error('Active tab not found');
  const values = sheet.getDataRange().getValues();

  // 0-based column indexes: Q=Layer 1, R=Layer 2, S=Layer 3, T=Final Response.
  const cols = [
    [16, 'layer1_response'],
    [17, 'layer2_response'],
    [18, 'layer3_response'],
    [19, 'final_response'],
  ];

  let row = Math.max(1, Number(props.getProperty('backfillRowStart') || 1));
  let sent = 0, unchanged = 0, failed = 0;
  const failures = [];
  const t0 = Date.now();
  const BUDGET_MS = 4.5 * 60 * 1000; // pause before the 6-minute limit

  for (; row < values.length; row++) {
    if (Date.now() - t0 > BUDGET_MS) {
      props.setProperty('backfillRowStart', String(row));
      Logger.log('paused at row %s (sent=%s unchanged=%s failed=%s) — run again to resume',
        row, sent, unchanged, failed);
      return;
    }
    const issueId = String(values[row][0] || '').trim();
    if (!issueId) continue;
    for (const [col, field] of cols) {
      const v = values[row][col];
      if (typeof v !== 'string' || !v.trim()) continue; // nothing typed
      const res = UrlFetchApp.fetch(URL_, {
        method: 'post',
        contentType: 'application/json',
        muteHttpExceptions: true,
        payload: JSON.stringify({
          issue_id: issueId,
          field: field,
          new_value: v,
          editor_email: 'sheet-backfill',
          secret: secret,
        }),
      });
      const code = res.getResponseCode();
      if (code !== 200) {
        failed++;
        failures.push(issueId + ' ' + field + ' -> ' + code + ' ' + String(res.getContentText()).slice(0, 160));
      } else if (String(res.getContentText()).indexOf('"unchanged"') >= 0) {
        unchanged++;
      } else {
        sent++;
      }
      Utilities.sleep(50); // gentle on quotas; the webhook does the heavy lifting
    }
  }

  props.deleteProperty('backfillRowStart');
  Logger.log('backfill complete: written=%s unchanged=%s failed=%s', sent, unchanged, failed);
  if (failures.length) Logger.log('failures:\n' + failures.slice(0, 30).join('\n'));
}
```
