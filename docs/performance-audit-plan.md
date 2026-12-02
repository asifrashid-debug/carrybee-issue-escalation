# CarryBee performance audit — implementation status

Date: 2026-12-02 · Branch: `arena/2c92348c-carrybee-issue-escalation` · PR #62

This document was the original audit/plan. Its baseline figures are historical measurements from before the Phase A/B work. The nine follow-up pre-merge requests are now implemented and verified; current and comparison measurements are in [performance-report-what-was-done.md](./performance-report-what-was-done.md).

## Requested pre-merge items

| # | Request | Status / implementation |
|---:|---|---|
| 1 | Tracker badge equivalence, KAM matching, seen cap | Done. Same-fixture test compares legacy `fetchAll` + `trackerItems` with DB count reconciliation; covers whitespace-only layer text, extra-space multi-word names, aliases and changed fingerprints. Uses wildcard KAM-name matching, shared `TRACKER_ROUTE_OR`, and a newest-200 seen map cap with browser localStorage pruning and server-side sanitization. |
| 2 | Audit escalation card projection consumers | Done. `git grep` audit recorded in `lib/escalationCardColumns.mjs`; regression tests require all tracker/CSV/IR card fields. `IssueDrawer` and `IrDrawer` load detail-only fields from `/api/escalations/[id]`, rather than relying on list projection fields. |
| 3 | Bound analytics page reads and exact counts | Done. Route and IR analytics select page 1 without an exact count, ask for exact count only if page 1 is full, and fetch later pages in batches capped at four concurrent reads. |
| 4 | Login loading fallback | Done. `app/login/loading.js` uses a neutral sign-in spinner, not the tracker skeleton. |
| 5 | Pill maps | Done. Shared `lib/trackerPillMaps.mjs` maps are used by `TrackerPills.js` and `demo.js`; the tracker page now maps P1 to `p-crit` and P2 to `p-urg`, matching the Critical/Urgent labels. |
| 6 | Logo sizing and font variables | Done. `.logo` and sidebar logo use `width:auto`; both WebP logos are 204×52 (3.92:1), and header/sidebar render at 24/26 px high without distorting that ratio. Current app font CSS uses the Next local-font variables. A `git grep -n 'Inter\|JetBrains'` audit was run; license text and archived references are not runtime font declarations. |
| 7 | Stale performance docs | Done. Existing Markdown performance documents were updated to distinguish historical baselines from the current implementation. The untracked PDF was left untouched and is not part of the change. |
| 8 | Index SQL, Web Vitals, bundle budget | Done. Added SQL-only route analytics indexes in `supabase/migrations/038_analytics_route_indexes.sql` (not applied); first-party Web Vitals POST reporting; and a production-build bundle check (`npm run check:bundle`, also run after `npm run build`). |
| 9 | Repeat Lighthouse/API timing runs | Done. Same local Supabase mock and authenticated Lighthouse harness were used. The before/after table and caveats are in the existing performance report; local results are noisy and are not production DB timings. |

## Verification

- `npm test`: **933/933 passed**.
- `npm run build`: passed, including the bundle budget check.
- Client JavaScript: **1,313.8 KiB raw / 401.3 KiB gzip**, 33 chunks; largest chunk 229.0 KiB. Budgets: 1,600 KiB raw total, 500 KiB gzip total, 300 KiB per chunk.
- Index migration was not run. Applying it and measuring production query plans remains an operator action.

## Historical scope notes

The original baseline/API measurements and preliminary applicability matrix were captured before the changes in PR #62. Do not use their statements about `select('*')`, sequential route reads, external fonts, missing Web Vitals, or no implementation as descriptions of current code. Current values and code state are maintained in the existing work-completed and performance-report documents.
