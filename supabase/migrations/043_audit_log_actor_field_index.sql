-- Index for the CM "picked by me" lookup in lib/visibility.js (loadScope), which runs on every
-- tracker list, analytics and badge request for cm_member / cm_lead viewers:
--   select issue_id from audit_log where field_name in (...) and actor_email = $1
-- Without it Postgres scans audit_log (~28k rows and growing); Supabase Query Performance showed
-- this query at up to 2.2 s. issue_id is the last key column so the lookup is index-only.
-- Idempotent and additive: safe to re-run. On a table this size the build takes well under a second.
CREATE INDEX IF NOT EXISTS audit_log_actor_field_issue_idx
  ON public.audit_log (actor_email, field_name, issue_id);
