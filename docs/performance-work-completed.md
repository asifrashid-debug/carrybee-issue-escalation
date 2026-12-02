# Performance audit — work completed

Date: 2026-12-02
Branch: `arena/2c92348c-carrybee-issue-escalation`
Pull request: [#59](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/59)

## Purpose

This document records what has been completed so far in the performance review of the CarryBee Issue Escalation Tracker. It is a progress record, not the final optimization report.

The detailed checklist assessment and implementation order are in [performance-audit-plan.md](./performance-audit-plan.md).

## Summary

The application has been audited and a repeatable local measurement setup has been created. Baseline browser, JavaScript, API and database evidence has been collected, and the findings have been converted into a phased plan.

**No production optimization has been implemented yet.** There are no runtime code changes, database migrations, environment-variable changes, or new services in this PR. The only repository change is documentation. Optimization work is waiting for approval of the plan and confirmation of the 31-item numbering.

## Work completed

### 1. Repository and stack review

- Confirmed Next.js 16.4.6 App Router, React 19.3.1 and Supabase/PostgREST.
- Reviewed Vercel `sin1`, Cloudflare/OpenNext configuration, cron schedules and security headers.
- Confirmed Google Sheets, Gmail, Drive, nodemailer and Web Push integrations.
- Confirmed there is no Redis or dedicated worker. An existing Supabase-backed sheet queue has leases, retries and a cron drain, so another queue is not justified.
- Reviewed the tracker, analytics, IR, Central Sort, TNL, Ops-KAM, masters, export, notification, badge, feedback, SLA, cron and sheet-sync paths.

### 2. Build and test verification

- Installed the locked dependencies with `npm ci`.
- Ran the test suite: **926/926 tests passed**.
- Ran production builds successfully, including TypeScript and static generation.
- The only build warning is the existing Next.js `middleware`-to-`proxy` deprecation warning.

### 3. Local measurement environment

A local-only harness was created outside the repository to make measurements repeatable:

- Supabase-compatible mock with deterministic data: **12,000 escalations** and **3,000 Ops Issues**.
- Real production Next.js server on port 3000.
- Chromium and Lighthouse mobile measurements.
- Authenticated browser sessions using a mock Supabase cookie.
- API timing scripts using the same data and production server.

This harness is not part of the PR. Its measurements are useful for before/after comparisons, but **local API timings are not production Vercel + Supabase latency**.

### 4. Baseline measurements

#### Lighthouse, mobile emulation, production build

| Route | Score | FCP | LCP | TBT | CLS | Transfer |
|---|---:|---:|---:|---:|---:|---:|
| `/` | 59 | 1.0 s | 3.3 s | 5,540 ms | 0.013 | 418 KiB |
| `/analytics` | 84 | 1.0 s | 1.0 s | 300 ms | 0.192 | 388 KiB |
| `/dashboard` | 54 | 1.0 s | 1.0 s | 2,210 ms | 0.355 | 341 KiB |
| `/ir` | 66 | 1.0 s | 3.3 s | 1,140 ms | 0.096 | 406 KiB |
| `/kam/issues` | 63 | 1.0 s | 3.3 s | 2,310 ms | 0 | 361 KiB |
| `/login` | 73–74 | 0.9 s | 0.9 s | 1,640–1,690 ms | 0.038 | 249 KiB |

#### JavaScript

- `/` first-load JavaScript: **787,951 bytes uncompressed**, approximately **300.5 KiB transferred**.
- `/analytics`: **792,439 bytes uncompressed**.
- `/dashboard`: **768,512 bytes uncompressed**.
- A **242,825-byte Supabase browser chunk** is loaded on every route, including `/login`.
- On `/login`, Lighthouse attributes approximately **60 KiB of unused JavaScript** to that chunk.

#### API timings, local production server and mock

| Endpoint | Time | Response |
|---|---:|---:|
| `/api/analytics` | 510–638 ms | 33 KiB |
| `/api/escalations?pageSize=20` | 73 ms | 41.7 KiB |
| `/api/escalations?pageSize=20&zone=ISD` | 36 ms | 41.7 KiB |
| `/api/escalations?pageSize=100&view=unpicked` | 65 ms | 205.3 KiB |
| `/api/ops-issues?size=100` | 35 ms | 58.8 KiB |
| `/api/route-analytics?route=central_sort` | 49 ms | 1.9 KiB |
| `/api/ir/analytics` | 72 ms | 1.6 KiB |
| `/api/kam/analytics?source=hub` | 79 ms | 0.8 KiB |
| `/api/tracker-badge` | 113 ms | 0 KiB |
| `/api/notifications` | 15 ms | 0 KiB |
| `/api/masters` | 27 ms | 26.7 KiB |

### 5. Main findings

1. **Shared Supabase JavaScript:** `AppHeader` imports `createBrowserClient` only to sign out. This places the Supabase browser SDK on every route.
2. **Large list payloads:** `/api/escalations` uses `select('*')`, returning long text fields that the card list does not need.
3. **Badge query cost:** `/api/tracker-badge` reads all matching MX rows before applying exact in-memory filtering.
4. **Sequential analytics reads:** route and IR analytics read 1,000-row pages sequentially; `/api/analytics` also computes over the full selected range.
5. **Index coverage:** only six explicit secondary indexes exist beyond the base schema. Hot filters and sorts do not have matching composite or partial indexes.
6. **Fonts and images:** Google Fonts are loaded through a render-blocking third-party stylesheet. Logos are 1415×361 but displayed at 20–24 px high, and both variants can be downloaded.
7. **Avoidable browser work:** tracker search requests on every keystroke; badge timers continue in hidden tabs.
8. **No browser observability:** no Web Vitals reporting, API timing instrumentation or bundle-size budget was found.

### 6. Existing good patterns confirmed

These should be preserved rather than replaced:

- Lazy `googleapis` and JSZip loading.
- Dynamic `IssueDrawer`.
- Shared `/api/me` request deduplication.
- 30-second analytics micro-cache with bounded windows.
- Debounced merchant and Ops-KAM searches.
- Visibility-aware tracker list polling.
- Bounded notification and sync-health reads.
- Batched/settled Web Push delivery.
- Leased, retrying and idempotent sheet queue behavior.
- Parallel list, resolved-count and category lookups in the escalations API.

### 7. Documentation and PR

- Created `docs/performance-audit-plan.md` with the applicability matrix and impact/effort order.
- Created this work-completed record.
- Removed the temporary untracked `app/api/debug-fetch` diagnostic route before committing.
- Opened PR [#59](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/59) from `arena/2c92348c-carrybee-issue-escalation` into `main`.

## What has not been done

- No optimization item has been implemented or marked `done` yet.
- No production database has been queried or changed.
- No index migration has been applied or validated with production `EXPLAIN` output.
- No production Vercel/Supabase latency or real-user Web Vitals have been measured.
- No environment variables, infrastructure, Redis, queues, CDN or paid services have been added.
- No final before/after optimization report exists yet; that requires implementation and re-measurement.

## Next steps

1. Confirm the 31-item numbering. The original numbered checklist was not available in the repository, so the plan uses a reconstructed mapping based on the five requested categories.
2. Approve the phased plan in `docs/performance-audit-plan.md`.
3. Implement approved items in small, separate commits, starting with:
   - removing the shared Supabase browser SDK from `AppHeader`;
   - correctly sizing logo assets;
   - self-hosting/subsetting fonts;
   - search debounce and visibility-aware badge polling;
   - explicit list-column projections.
4. Run tests, production builds and targeted manual verification for each item.
5. Re-run the same Lighthouse, bundle and API measurements and publish the before/after table.
6. Treat DB indexes and larger analytics/bulk-write changes as separate reviewed work, with exact migration steps and production query-plan evidence.