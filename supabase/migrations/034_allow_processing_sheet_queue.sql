-- The sheet queue claims a job by moving it from queued to processing while a
-- worker holds the per-sheet lease. Keep the legacy sending status for existing
-- integrations, but allow the processing state used by lib/sheetQueue.mjs.
begin;

alter table public.sync_log
  drop constraint if exists sync_log_status_check;

alter table public.sync_log
  add constraint sync_log_status_check
  check (status in ('queued', 'sending', 'processing', 'success', 'failed', 'dead_letter'));

commit;
