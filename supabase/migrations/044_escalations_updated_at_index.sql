-- API 2 (Inbound CRM read-only, docs/CRM-API-2-Escalations-Read.md): the list and sync endpoint
-- GET /api/crm/escalations orders by (updated_at, issue_id) and pages with a keyset cursor on the same pair
-- (updated_at > x, or updated_at = x and issue_id > y). This index serves both the order and the
-- updated_since / cursor filters, so each page is an index range read instead of a sort of the whole table.
-- Idempotent and additive: safe to re-run. On ~4,100 rows the build takes well under a second.
CREATE INDEX IF NOT EXISTS escalations_updated_at_issue_idx
  ON public.escalations (updated_at, issue_id);
