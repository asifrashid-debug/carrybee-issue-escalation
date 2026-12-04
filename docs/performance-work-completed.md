# Performance audit — work status

Updated: 2026-12-02
Branch: `arena/2c92348c-carrybee-issue-escalation`
Pull request: [#62](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/62)

## Current implementation

- Tracker badge uses DB-side candidate filtering, the shared route predicate, wildcard KAM-name matching, exact fallback for small candidate sets, and a capped newest-first seen map. Same-fixture tests cover whitespace-only layer responses, multi-word names, aliases, and changed fingerprints. Live validation remains pending; runnable SQL is in [performance-report-what-was-done.md](./performance-report-what-was-done.md).
- Escalation list projections are defined in `lib/escalationCardColumns.mjs` and tested against tracker/CSV/IR card consumers. Drawers fetch detail-only data from the per-issue endpoint.
- Route and IR analytics conditionally request exact counts and bound later page reads to four concurrent requests.
- Login uses a route-specific neutral loading state.
- Shared demo/`TrackerPills` maps match `main`: P1 → Critical (`p-crit`), P2 → Urgent (`p-urg`), P3/P4 → Regular (`p-reg`). `app/page.js` retains an independent local `PRI_PILL` map for its tracker card styling.
- Logo CSS preserves intrinsic ratios. Bundle budget checking is CI-only and runs after the production build; it is not integrated into `npm run build`.
- First-party Web Vitals reporting is implemented. Migration 038 contains SQL-only indexes and remains unapplied.
- User-facing outbound requests default to 15 seconds (`OUTBOUND_API_TIMEOUT_MS`); background cron/import/sheet-sync and Drive/Gmail attachment work defaults to 60 seconds (`BACKGROUND_API_TIMEOUT_MS`). Both durations are environment-configurable. Middleware role lookup failures return 503.
- The service worker serves `/_next/static/` cache-first without background refetch, revalidates non-fingerprinted cached resources, removes old `cb-static-*` caches on activation, and caps the current static cache at 100 Next static entries (pruned on activation and each cache write).
- Virtualization and `@tanstack/react-virtual` are removed. The named row/action components are statically imported; memoization remains. Queue charts were restored inline after the dynamic split produced no measurable CLS improvement.

## Verification and performance evidence

Verification after restoring inline charts: `npm test` passed 939/939, `npm run build` passed, `npm run check:bundle` passed at 1,295.6 KiB raw / 395.9 KiB gzip across 32 chunks (largest chunk 229.0 KiB), and `git diff --check` passed.

The analyzer reports and Chrome trace were collected, but do not diagnose Lighthouse TBT, which remains roughly 6.1–7.3 seconds in recent runs. The profile report records top sampled scripts/functions and explicitly treats them as attribution, not a confirmed root cause. Three inline-chart and three split-chart Lighthouse runs all had CLS 0.198; LCP and TBT varied in both directions.

## Scope and operator actions

No database migration was executed. Run the live badge-filter SQL in the intended populated project. Do not apply `supabase/migrations/038_analytics_route_indexes.sql` or merge PR #62 without authorization. The untracked PDF performance summary is not modified or included.
