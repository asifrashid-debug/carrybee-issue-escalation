# Performance audit — work completed

Updated: 2026-12-02
Branch: `arena/2c92348c-carrybee-issue-escalation`
Pull request: [#62](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/62)

This existing progress record is updated to match the current code. Earlier baseline figures in this file's prior version were measured before Phase A/B and are superseded by the current repeat measurements in [performance-report-what-was-done.md](./performance-report-what-was-done.md).

## Current implementation

- Tracker badge uses a DB-side count/filter, restored wildcard KAM-name matching, the shared tracker route predicate, and a 200-entry newest-first seen list. Browser localStorage is pruned on read; server input is sanitized and capped. A same-fixture test compares the count path with legacy `fetchAll` + `trackerItems` behavior, including whitespace-only layers, multi-word names, aliases and changed seen fingerprints.
- Escalation list projections are defined in `lib/escalationCardColumns.mjs` and tested against tracker cards, CSV export, and IR card consumers. Drawers fetch detail-only data from the per-issue endpoint.
- Route and IR analytics only request exact counts when the first page is full; page reads are bounded to four concurrent requests.
- Login has a route-specific loading state that does not use tracker skeleton markup.
- Tracker/demo priority, SLA and status maps are shared; the tracker priority classes now agree with P1 Critical / P2 Urgent.
- Logo CSS preserves intrinsic ratios with `width:auto`; font styling uses CSS variables/local font assets.
- First-party Web Vitals logging and a bundle-size budget were added.
- SQL-only partial indexes for route analytics were added as migration 038. The migration remains unapplied by design.

## Verification and measurement status

- `npm test`: **933/933 passed**.
- `npm run build`: passed, including the automated bundle check.
- Client JavaScript bundle: 1,313.8 KiB raw / 401.3 KiB gzip; largest chunk 229.0 KiB. All budgets pass.
- The six-route Lighthouse and same-mock API runs were repeated. Results are in the existing performance report, with an explicit before/after table and noise/production caveats.
- The local mock showed 12,000 escalation rows and 3,000 Ops-Issue rows. Local response times do not represent production Supabase/Vercel latency.

## Scope and operator actions

No database migration was executed. Before applying `supabase/migrations/038_analytics_route_indexes.sql`, review it and run appropriate query-plan checks on the target Supabase project. No production Web Vitals or production latency claims are made. The untracked `docs/performance-report-what-was-done.pdf` was not modified or included.
