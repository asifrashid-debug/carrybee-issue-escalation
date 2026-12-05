-- Re-escalation tracking columns on escalations
alter table public.escalations
  add column if not exists times_issue_escalated integer not null default 0,
  add column if not exists reference_issue_id text,
  add column if not exists reescalation_reason text;

create index if not exists escalations_reference_issue_id_idx
  on public.escalations (reference_issue_id)
  where reference_issue_id is not null;
