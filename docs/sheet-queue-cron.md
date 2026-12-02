# Sheet queue cron (DB → OSD master and other sheets)

The OSD spreadsheet is the master projection of Supabase for OSD issues and responses. New issues are queued in `sync_log` by the escalation API; division response webhooks update the DB and push the changed fields to OSD directly.

The browser may call `POST /api/sync/drain` after a submit, but that is not a reliable worker: the browser can close, the request can fail, or a backlog can remain after the original submitter leaves. A Vercel Schedule therefore calls:

- `GET /api/cron/drain-sheet-queue`
- every minute (`* * * * *` in `vercel.json`, with a one-minute jitter window)
- authenticated with `Authorization: Bearer $CRON_SECRET`

The cron drain:

1. Finds sheets with `queued` jobs or stale `processing` jobs.
2. Prioritizes OSD, then ISD and CTG.
3. Drains at most two batches of ten jobs per sheet per run.
4. Uses the existing per-sheet lease, so the browser drain and cron cannot write the same sheet concurrently.
5. Leaves remaining work queued for the next minute.

The route sets `maxDuration = 300` so a full multi-sheet batch can finish on the current Vercel Pro plan. A 60-second limit was observed to terminate the drain mid-batch; do not lower it without re-testing a full backlog.

`/api/cron/*` bypasses session middleware before the Supabase auth client is created; each route still enforces its own bearer secret. Scheduled drain invocations also write a heartbeat to `app_config` at `cron:drain-sheet-queue:last`, including `started`, `unauthorized`, `done`, or `error` status.

The `sync_log_status_check` constraint must allow `processing`; migration `034_allow_processing_sheet_queue.sql` adds that state while retaining the legacy `sending` value.

## Verify

In Supabase:

```sql
select spreadsheet_id, status, count(*)
from sync_log
where direction = 'db_to_sheet'
  and status in ('queued', 'processing')
group by spreadsheet_id, status
order by spreadsheet_id, status;
```

The OSD master should contain the newest OSD Issue IDs from `escalations`. A healthy queue has no old `queued` rows; transient `queued` rows are normal while a cron batch is working.

To inspect the latest scheduled invocation:

```sql
select key, value, updated_at
from app_config
where key = 'cron:drain-sheet-queue:last';
```

## Manual invocation

Use the same `CRON_SECRET` configured in Vercel. Do not paste the secret into logs, tickets, or chat.

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  https://carrybee-escalation-tracker.vercel.app/api/cron/drain-sheet-queue
```
