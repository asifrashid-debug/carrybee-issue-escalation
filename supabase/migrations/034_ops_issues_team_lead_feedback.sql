-- Ops Issues tab column M (Team Lead Feedback), written by the division Ops Issues webhook
-- (/api/webhook/division-ops, lib/divisionOpsWrite.mjs).
--
-- This column was added by hand to the live project kssypfibhlmoxucabhdu on 1 Dec 2026; the file records it for
-- the repo. It is idempotent, so re-running it on a database that already has the column is a no-op.
-- The OSD mirror table (osd_ops_issues, migration 032, in the dedicated OSD project) already has this column.

alter table public.ops_issues add column if not exists team_lead_feedback text;
