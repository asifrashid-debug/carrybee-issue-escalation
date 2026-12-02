-- Division Ops Issues column M is the source for Team Lead Feedback. The
-- division N:P values are calculated from this field plus the lifecycle data,
-- stored on the DB record, and written to the sheet as static text.
alter table public.ops_issues
  add column if not exists team_lead_feedback text,
  add column if not exists response_within text,
  add column if not exists issue_pick_sla text,
  add column if not exists issue_resolution_sla text;

comment on column public.ops_issues.team_lead_feedback is
  'Team Lead Feedback from the origin Ops Issues sheet (division column M).';
comment on column public.ops_issues.response_within is
  'DB-calculated division Ops Issues Response Within value (sheet column N).';
comment on column public.ops_issues.issue_pick_sla is
  'DB-calculated division Ops Issues Issue Pick SLA value (sheet column O).';
comment on column public.ops_issues.issue_resolution_sla is
  'DB-calculated division Ops Issues Issue Resolution SLA value (sheet column P).';
