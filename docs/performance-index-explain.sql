-- After the proposed 038 indexes have been reviewed/applied, run these one at a time
-- against the target project. They mirror the analytics list query's flag, time range,
-- stable ORDER BY issue_id, and page size. Compare plans and shared-buffer reads before
-- and after index application; do not run the migration as part of this verification.

EXPLAIN (ANALYZE, BUFFERS)
SELECT issue_id, email, zone, concern_hub, issue_category, issue_sub_category,
       submitted_at, issue_status, ops_issue_status, ops_status, validation,
       route_central_sort, route_tnl, central_sort_sheet_row, tnl_sheet_row
FROM public.escalations
WHERE route_central_sort = true
  AND submitted_at >= now() - interval '30 days'
  AND submitted_at < now()
ORDER BY issue_id ASC
LIMIT 1000;

EXPLAIN (ANALYZE, BUFFERS)
SELECT issue_id, email, zone, concern_hub, issue_category, submitted_at,
       ir_status, ir_kam_status, ir_assigned_member, ir_picked_at,
       ir_resolved_at, ir_resolve_sla_days
FROM public.escalations
WHERE route_ir = true
  AND submitted_at >= now() - interval '30 days'
  AND submitted_at < now()
ORDER BY issue_id ASC
LIMIT 1000;

EXPLAIN (ANALYZE, BUFFERS)
SELECT issue_id, email, zone, concern_hub, issue_category, issue_sub_category,
       submitted_at, issue_status, ops_issue_status, ops_status, validation,
       route_central_sort, route_tnl, central_sort_sheet_row, tnl_sheet_row
FROM public.escalations
WHERE route_tnl = true
  AND submitted_at >= now() - interval '30 days'
  AND submitted_at < now()
ORDER BY issue_id ASC
LIMIT 1000;
