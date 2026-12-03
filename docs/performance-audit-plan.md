# CarryBee performance audit — implementation status

Date: 2026-12-02 · Branch: `arena/2c92348c-carrybee-issue-escalation` · PR #62

This was the original audit plan. Historical baseline measurements are not descriptions of the current implementation. Current profiling evidence is in [performance-profile.md](./performance-profile.md), and the badge acceptance SQL is in [performance-report-what-was-done.md](./performance-report-what-was-done.md).

## Requested work status

| # | Request | Current status |
|---:|---|---|
| 1 | Tracker badge equivalence, KAM matching, seen cap | Implemented with same-fixture regression coverage. Real-data validation remains pending; user will run the documented SQL against the intended populated project. |
| 2 | Audit escalation card projection consumers | Implemented. `lib/escalationCardColumns.mjs` and tests record the summary-field contract; drawers load detail-only fields from the per-issue endpoint. |
| 3 | Bound analytics page reads and exact counts | Implemented. Route and IR analytics request exact counts only if page 1 is full and bound later reads to at most four concurrent requests. |
| 4 | Login loading fallback | Implemented in `app/login/loading.js`. |
| 5 | Pill maps | Shared maps match `main`: P1 → Critical (`p-crit`), P2 → Urgent (`p-urg`), P3/P4 → Regular (`p-reg`). `app/page.js` keeps a separate local `PRI_PILL` for its existing tracker card styles. |
| 6 | Logo sizing and font variables | CSS sizing preserves intrinsic logo ratios. Font styling uses the app's configured local-font variables. |
| 7 | Stale performance docs | Updated to separate historical measurements from current code and to remove the obsolete project-specific profile narrative. |
| 8 | Index SQL, Web Vitals, bundle budget | SQL-only migration 038 and first-party Web Vitals reporting are present. Bundle-size enforcement runs in CI after build, not in `npm run build`. Migration 038 remains unapplied. |
| 9 | Repeat performance runs and TBT diagnosis | QueueCharts inline/split CLS comparison completed: all six runs measured 0.198. The split was reverted because no CLS, LCP, or TBT win was established. Analyzer and Chrome trace collected, but they did not establish the cause of high TBT. Root cause and validated fix remain outstanding. |

## Verification state

Verification after reverting the chart split: `npm test` passed 939/939, `npm run build` passed, `npm run check:bundle` passed, and `git diff --check` passed. The bundle check is CI-only.

The analyzer is run with `ANALYZE=true`. It is a profiling tool and not part of normal build or CI budget enforcement. Analyzer and local Chrome artifacts are generated outputs, not source deliverables.

## Operator actions and restrictions

- Run the real-DB badge query in the intended populated Supabase project's SQL Editor. No credentials or project identifiers are recorded here.
- Review migration 038 and query plans only when authorized. It has not been applied.
- PR #62 remains open. Do not merge or apply migration 038 without authorization.
