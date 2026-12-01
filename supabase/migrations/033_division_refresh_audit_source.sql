-- OSD -> division sheet mirror receipts audit the sheet write, not a DB mutation.
-- Keep them in audit_log for traceability while excluding them from field-change conflict evidence.
ALTER TABLE public.audit_log DROP CONSTRAINT IF EXISTS audit_log_source_check;
ALTER TABLE public.audit_log ADD CONSTRAINT audit_log_source_check
  CHECK (source IN ('form', 'tracker', 'sheet', 'system', 'admin', 'reconciliation', 'division_refresh'));
