# CarryBee performance work — status and validation notes

**Updated:** 2 December 2026
**Branch:** `arena/2c92348c-carrybee-issue-escalation`
**Pull request:** [#62](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/62)

Measurements below come from local development/profiling environments, not production Vercel or production database timings. Treat performance results as local evidence only.

## Current implementation and scope

- Tracker badge keeps the DB-side candidate count plus exact fallback for up to 500 candidates, wildcard KAM-name matching, the shared tracker route predicate, and a newest-200 seen map. Same-fixture tests cover whitespace-only response text, multi-word KAM names, aliases, and changed fingerprints. Real-data validation is still pending.
- The escalation list projection is defined in `lib/escalationCardColumns.mjs` and tested against card/CSV/IR consumers; drawers load detail-only fields from the per-issue endpoint.
- Route and IR analytics request exact counts only after a full first page and bound later reads to four concurrent requests.
- Login has a route-specific neutral loading state.
- Shared `components/demo.js` / `TrackerPills` maps match `main`: P1 → Critical (`p-crit`), P2 → Urgent (`p-urg`), P3/P4 → Regular (`p-reg`). `app/page.js` keeps its own local `PRI_PILL` map for that tracker's existing card styling; it does not import or redefine the shared semantic labels.
- Logo CSS preserves intrinsic ratios. The bundle budget checker is run in CI after the production build; it is **not** part of `npm run build`.
- `/api/web-vitals` reports approved first-party metrics. Migration `038_analytics_route_indexes.sql` is present but unapplied; do not apply it without authorization.
- User-facing outbound calls default to 15 seconds (`OUTBOUND_API_TIMEOUT_MS`); background cron, import, sheet-sync, and Drive/Gmail attachment work defaults to 60 seconds (`BACKGROUND_API_TIMEOUT_MS`). Both are environment-configurable. Middleware role lookup failures return 503.
- Service worker policy is cache-first for `/_next/static/` without background refetch; non-fingerprinted cached resources revalidate, old `cb-static-*` caches are removed at activation, and the current static cache is capped at 100 Next static entries with pruning on activation and each cache write.
- `VirtualizedList` and `@tanstack/react-virtual` are removed. `CopyButton`, `EscalateButton`, `RetrySheetButton`, and `HiveStatus` are statically imported. Memoization is retained. Queue charts have been restored inline after the measured split showed no CLS benefit; the comparison is documented in [performance-profile.md](./performance-profile.md).

## Queue chart CLS comparison and TBT investigation

Three Lighthouse runs per version measured CLS at **0.198 in every run**, both with inline charts and with the split `QueueCharts` component. There is no measured CLS improvement. LCP and TBT varied in both directions; no reliable win was demonstrated.

The bundle analyzer is enabled with `ANALYZE=true`; reports are under `.next/analyze/`. A Chrome Performance trace and sampling profile were captured for `/`. Largest client chunks and top sampled scripts/functions are recorded in [performance-profile.md](./performance-profile.md). The sampled work does not account for the approximately 6.1–7.3 second Lighthouse TBT, and the trace did not establish a reliable root cause. **TBT diagnosis and a validated fix remain outstanding.**

## Real-DB badge-filter validation (run in the intended Supabase SQL Editor)

Select the populated project whose `public.escalations` table is the one used by the deployed tracker. Do not apply migration 038 as part of this check. Replace the email, display name, and aliases in the `viewer` CTE with the account being validated; the query compares the DB filter's wildcard candidate superset against the exact normalized-name rule and returns the sample row IDs for inspection.

```sql
WITH viewer AS (
  SELECT
    lower(btrim('REPLACE_WITH_VIEWER_EMAIL')) AS email,
    'REPLACE_WITH_DISPLAY_NAME'::text AS display_name,
    ARRAY['REPLACE_WITH_ALIAS']::text[] AS aliases,
    'requester'::text AS role
),
names AS (
  SELECT
    lower(regexp_replace(btrim(alias_name), '[[:space:]]+', ' ', 'g')) AS exact_name,
    '%' || regexp_replace(btrim(alias_name), '[[:space:]]+', '%', 'g') || '%' AS wildcard_pattern
  FROM viewer v
  CROSS JOIN LATERAL unnest(ARRAY[v.display_name] || v.aliases) AS x(alias_name)
  WHERE btrim(alias_name) <> '' AND lower(btrim(alias_name)) <> 'cm'
),
candidates AS (
  SELECT
    e.issue_id,
    e.email,
    e.cm_owner_email,
    e.kam_name,
    EXISTS (
      SELECT 1 FROM names n
      WHERE lower(regexp_replace(btrim(coalesce(e.kam_name, '')), '[[:space:]]+', ' ', 'g')) = n.exact_name
    ) AS exact_kam_match,
    EXISTS (
      SELECT 1 FROM names n
      WHERE e.kam_name ILIKE n.wildcard_pattern
    ) AS wildcard_kam_match
  FROM public.escalations e
  CROSS JOIN viewer v
  WHERE e.channel = 'MX'
    AND e.is_archived = false
    AND (e.route_hub = true OR e.route_ir = true OR e.route_central_sort = true OR e.route_tnl = true)
    AND (
      lower(btrim(coalesce(e.email, ''))) = v.email
      OR lower(btrim(coalesce(e.cm_owner_email, ''))) = v.email
      OR (v.role IN ('requester', 'team_lead', 'mx') AND EXISTS (
        SELECT 1 FROM names n WHERE e.kam_name ILIKE n.wildcard_pattern
      ))
    )
    AND (
      nullif(btrim(coalesce(e.layer1_response, '')), '') IS NOT NULL
      OR nullif(btrim(coalesce(e.layer2_response, '')), '') IS NOT NULL
      OR nullif(btrim(coalesce(e.layer3_response, '')), '') IS NOT NULL
    )
)
SELECT
  count(*) AS wildcard_candidate_count,
  count(*) FILTER (
    WHERE lower(btrim(coalesce(email, ''))) = (SELECT email FROM viewer)
       OR lower(btrim(coalesce(cm_owner_email, ''))) = (SELECT email FROM viewer)
       OR ((SELECT role FROM viewer) IN ('requester', 'team_lead', 'mx') AND exact_kam_match)
  ) AS exact_rule_count,
  count(*) FILTER (WHERE wildcard_kam_match AND NOT exact_kam_match) AS wildcard_only_kam_candidates,
  array_agg(issue_id ORDER BY issue_id) FILTER (WHERE wildcard_kam_match AND NOT exact_kam_match) AS wildcard_only_issue_ids
FROM candidates;
```

`wildcard_candidate_count` should be greater than or equal to `exact_rule_count`; inspect any wildcard-only rows to confirm expected behavior for that viewer's name/aliases. This SQL does not model browser `seen` fingerprints; it validates candidate filtering and exact KAM matching against live rows. If the table/columns are absent, stop and use the correct populated project/schema rather than applying the migration or substituting an empty test database.

## Build and tests

Verification after restoring inline charts: `npm test` passed **939/939**, `npm run build` passed, `npm run check:bundle` passed at **1,295.6 KiB raw / 395.9 KiB gzip across 32 chunks** (largest chunk 229.0 KiB), and `git diff --check` passed. The bundle budget check is CI-only, not part of the build.

PR #62 remains open. Migration 038 has not been applied. No merge or database action is authorized by this report.
