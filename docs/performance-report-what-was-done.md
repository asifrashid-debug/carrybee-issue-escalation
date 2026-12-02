# CarryBee performance work — current status and repeat measurements

**Updated:** 2 December 2026
**Branch:** `arena/2c92348c-carrybee-issue-escalation`
**Pull request:** [#62](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/62)
**Related existing plan:** [performance-audit-plan.md](./performance-audit-plan.md)

This updates the existing performance report to reflect the current code and the nine ordered pre-merge requests. Measurements are from the local Supabase-compatible mock and local production Next.js server, not from Vercel or the production database.

## Delivered changes

1. **Tracker badge:** same-fixture count-path versus legacy `fetchAll` + `trackerItems` equivalence coverage for whitespace-only response text, extra spaces in multi-word KAM names, aliases, and a seen issue whose response fingerprint changes. Restored wildcard KAM name matching, used `TRACKER_ROUTE_OR`, and capped seen IDs at the newest 200 with localStorage pruning and server sanitization.
2. **Escalation list projection:** audited consumers with `git grep`; the field contract lives in `lib/escalationCardColumns.mjs` and is enforced by tests. The tracker/CSV/IR cards get summary fields only. `IssueDrawer` and `IrDrawer` fetch detail-only fields from the per-issue endpoint. IR feedback text is no longer selected for list rows.
3. **Analytics pagination:** route and IR analytics request `count: 'exact'` only after a full first page. Remaining page reads run in ordered batches of at most four; page 2 overlaps the count-only request.
4. **Login loading:** `app/login/loading.js` displays a small neutral sign-in spinner, not the tracker skeleton.
5. **Pill maps:** `TrackerPills.js` and `demo.js` share the same priority/SLA/status maps. The main tracker now uses P1 → `p-crit`, P2 → `p-urg` in line with Critical/Urgent labels.
6. **Logo and font CSS:** header and sidebar logo sizing preserves the source 204×52 aspect ratio; `.logo` and sidebar CSS use `width:auto`. Current font CSS uses Next local-font variables. The requested `git grep -n 'Inter\|JetBrains'` audit was run; remaining matches are license/archived text or generated variable identifiers, not active literal font-family declarations.
7. **Existing performance docs:** updated to describe the current implementation and mark old numbers as historical. No new report was added. The untracked `docs/performance-report-what-was-done.pdf` was left untouched and must not be committed.
8. **Instrumentation/index proposal:** added SQL-only indexes for the three route analytics filters, first-party Web Vitals reporting to `/api/web-vitals`, and a bundle budget that runs after the production build. **The SQL migration was not run.**
9. **Repeat measurements:** repeated the same six-route Lighthouse run and API harness against the same local mock seed.

## Lighthouse repeat — before vs. after

“Before” is the previous recorded post-Phase-B run (`/tmp/perf/after-item9-lighthouse.log`); “After” is the repeat run on the current PR code (`/tmp/perf/final-lh-*.json`). Each cell is `score / FCP / LCP / TBT / CLS / transferred`.

| Route | Before | After |
|---|---|---|
| `/` | 0.48 / 1.0 s / 3.6 s / 4,640 ms / 0.198 / 415 KiB | 0.50 / 1.0 s / 3.4 s / 4,900 ms / 0.198 / 421 KiB |
| `/analytics` | 0.71 / 1.0 s / 1.0 s / 480 ms / 0.304 / 389 KiB | 0.54 / 1.0 s / 1.0 s / 2,710 ms / 0.341 / 393 KiB |
| `/dashboard` | 0.65 / 0.9 s / 0.9 s / 690 ms / 0.371 / 341 KiB | 0.67 / 1.0 s / 1.0 s / 590 ms / 0.371 / 345 KiB |
| `/ir` | 0.61 / 1.0 s / 3.5 s / 1,600 ms / 0.113 / 406 KiB | 0.64 / 1.0 s / 3.5 s / 1,780 ms / 0.009 / 411 KiB |
| `/kam/issues` | 0.58 / 0.9 s / 3.4 s / 1,030 ms / 0.229 / 362 KiB | 0.64 / 1.0 s / 3.4 s / 1,950 ms / 0.037 / 366 KiB |
| `/login` | 0.72 / 0.9 s / 0.9 s / 1,990 ms / 0.038 / 337 KiB | 0.72 / 0.9 s / 0.9 s / 2,110 ms / 0.038 / 342 KiB |

These Lighthouse runs vary materially under mobile CPU/network throttling. There is no consistent across-route score/TBT improvement to claim; the small bundle/CSS/Web Vitals additions account for a few KiB. The dedicated login fallback avoids showing tracker cards but is not expected to alter loaded-page Lighthouse metrics.

## API timing repeat — previous recorded vs. current

The same local harness was used; times vary from run to run. This is a relative local comparison, not a production latency claim.

| Endpoint | Previous | Current repeat | Payload |
|---|---:|---:|---:|
| `/api/analytics` | 798 ms | 896 ms | 33.3 KiB |
| `/api/escalations?pageSize=20` | 76 ms | 80 ms | 21.5 KiB |
| `/api/escalations?pageSize=100&view=unpicked` | 56 ms | 58 ms | 105.9 KiB |
| `/api/route-analytics?route=central_sort` | 50 ms | 47 ms | 1.9 KiB |
| `/api/ir/analytics` | 47 ms | 83 ms | 1.6 KiB |
| `/api/tracker-badge` | 181 ms (prior harness run) | 50 ms | 0 KiB |

The analytics timing differences are noisy and not uniformly faster. The route/IR changes guarantee the requested concurrency bound and conditional exact count; production query plans are needed to assess DB impact. The earlier list projection remains about **48% smaller** than its original pre-projection baseline (20 rows: 41.7 → 21.5 KiB; 100 rows: 205.3 → 105.9 KiB).

## Verification

- `npm test`: **933/933 passed**.
- `npm run build`: passed.
- The integrated bundle check reports **1,313.8 KiB raw / 401.3 KiB gzip** across 33 JS chunks; the largest is 229.0 KiB. All configured budgets pass (1,600 KiB raw total, 500 KiB gzip total, 300 KiB/chunk).
- Web Vitals reports accepted during local Lighthouse runs were visible in the server log; the endpoint validates metric names, values, ratings, navigation type and pathname.
- `supabase/migrations/038_analytics_route_indexes.sql` is present but unapplied. Production DB validation and migration execution remain intentionally out of scope.
