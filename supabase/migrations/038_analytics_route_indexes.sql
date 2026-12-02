-- Indexes for the paged route analytics reads. This file is SQL-only: do not apply it
-- until the migration is reviewed and approved for the target Supabase project.
CREATE INDEX IF NOT EXISTS escalations_route_ir_analytics_idx
  ON public.escalations (submitted_at, issue_id)
  WHERE route_ir = true;

CREATE INDEX IF NOT EXISTS escalations_route_central_sort_analytics_idx
  ON public.escalations (submitted_at, issue_id)
  WHERE route_central_sort = true;

CREATE INDEX IF NOT EXISTS escalations_route_tnl_analytics_idx
  ON public.escalations (submitted_at, issue_id)
  WHERE route_tnl = true;
