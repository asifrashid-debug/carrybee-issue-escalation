# CarryBee Issue Escalation Tracker — Performance Report: What Was Done

**Date:** 2 December 2026
**Branch:** `arena/2c92348c-carrybee-issue-escalation`
**Pull requests:** [#59](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/59) (merged) and [#60](https://github.com/asifrashid-debug/carrybee-issue-escalation/pull/60) (open)
**Companion document:** [performance-audit-plan.md](./performance-audit-plan.md) — the detailed 31-item applicability matrix and phased implementation plan.

---

## 1. In one paragraph

I audited the whole application for speed, built a local test environment that mirrors production closely enough to measure real numbers, and recorded a baseline for every main page and API. The app is healthy — all 926 tests pass and the production build is clean — but there are clear, fixable bottlenecks: a large JavaScript library is loaded on every page even where it is barely used, the issue list downloads far more data than the screen needs, one badge counter reads the whole matching table before counting, analytics pages fetch data in slow sequential steps, and the database is missing indexes for the queries the app runs most. This report explains exactly what I checked, what the numbers say, and what I propose to fix first. **No code has been changed yet** — this is the evidence base, and the fixes come next, one at a time, after you approve the plan.

## 2. What I reviewed

- **Stack:** Next.js 16.4.6 (App Router), React 19.3.1, Supabase/PostgREST, hosted on Vercel (Singapore region) with a Cloudflare/OpenNext configuration. Integrations: Google Sheets, Gmail, Drive, nodemailer, Web Push.
- **Every major area:** tracker list and filters, analytics, IR, Central Sort, TNL, Ops-KAM, masters, exports, notifications, badges, bulk feedback, SLA logic, cron jobs (division sync, daily report, queue drain), and the Google Sheets sync queue.
- **Infrastructure:** confirmed there is no Redis or dedicated worker. A Supabase-backed sheet queue with leases, retries and a cron drain already exists, so adding another queue would be wasteful.
- **Health check:** installed dependencies fresh, ran the full test suite (**926/926 passed**), and ran a production build (TypeScript + static generation clean; only the pre-existing `middleware` → `proxy` warning).

## 3. How I measured (so the numbers are trustworthy)

- **Local mirror of production:** a Supabase-compatible mock server seeded with deterministic data — **12,000 escalations** and **3,000 Ops Issues** — plus the real production Next.js server. This lets me measure the actual app code end-to-end without touching your live database.
- **Browser speed:** Lighthouse with mobile emulation (the same tool Google uses for Core Web Vitals), run against the production build, logged in, on six routes.
- **API speed:** timed requests against the production server for the main endpoints, same data every time.
- **Honest caveat:** local API timings show *relative* cost (which endpoint is slow and why), not your live Vercel + Supabase latency. Real production numbers need the deployed app or a database query plan — I have not touched production.

## 4. Baseline results

### 4.1 Page speed (Lighthouse, mobile, production build)

| Route | Score /100 | First paint | Largest paint | Interaction delay (TBT) | Layout shift (CLS) | Data downloaded |
|---|---:|---:|---:|---:|---:|---:|
| `/` (tracker) | 59 | 1.0 s | 3.3 s | 5,540 ms | 0.013 | 418 KiB |
| `/analytics` | 84 | 1.0 s | 1.0 s | 300 ms | 0.192 | 388 KiB |
| `/dashboard` | 54 | 1.0 s | 1.0 s | 2,210 ms | 0.355 | 341 KiB |
| `/ir` | 66 | 1.0 s | 3.3 s | 1,140 ms | 0.096 | 406 KiB |
| `/kam/issues` | 63 | 1.0 s | 3.3 s | 2,310 ms | 0 | 361 KiB |
| `/login` | 73–74 | 0.9 s | 0.9 s | 1,640–1,690 ms | 0.038 | 249 KiB |

Reading guide: a higher score is better. "Interaction delay" is how long the page freezes the browser while loading scripts — the tracker (5.5 s) and dashboard/KAM pages (~2.2–2.3 s) are the worst. Layout shift above 0.1 is noticeable to users (dashboard 0.355, analytics 0.192).

### 4.2 JavaScript weight

- Tracker first load: **787,951 bytes** of JavaScript uncompressed (~300 KiB downloaded).
- Analytics: 792,439 bytes. Dashboard: 768,512 bytes.
- One **242,825-byte Supabase browser library** is loaded on **every page, including login** — because the header imports it just to render the sign-out button. Lighthouse flags ~60 KiB of it as unused on the login page alone.

### 4.3 API timings (local production server + mock data)

| Endpoint | Time | Response size |
|---|---:|---:|
| `/api/analytics` | 510–638 ms | 33 KiB |
| `/api/escalations` (20 rows) | 73 ms | 41.7 KiB |
| `/api/escalations` (zone filter) | 36 ms | 41.7 KiB |
| `/api/escalations` (100 rows, unpicked view) | 65 ms | 205.3 KiB |
| `/api/ops-issues` (100 rows) | 35 ms | 58.8 KiB |
| `/api/route-analytics` | 49 ms | 1.9 KiB |
| `/api/ir/analytics` | 72 ms | 1.6 KiB |
| `/api/kam/analytics` | 79 ms | 0.8 KiB |
| `/api/tracker-badge` | **113 ms** | 0 KiB |
| `/api/notifications` | 15 ms | 0 KiB |
| `/api/masters` | 27 ms | 26.7 KiB |

## 5. The eight main findings

1. **Supabase library on every page.** `AppHeader` imports the full Supabase browser client only for sign-out. Removing it from the header (sign-out via a small server route or on-click lazy load) eliminates ~243 KB raw / ~63 KiB downloaded from every route. This is the single biggest quick win.
2. **The issue list over-downloads.** `/api/escalations` asks the database for *every* column (`select('*')`), including long text like issue details and remarks — about **2 KiB per row** — while the card only shows a handful of fields. Asking for just those fields should cut the payload sharply.
3. **Badge counter reads the whole table.** `/api/tracker-badge` (113 ms, the slowest non-analytics API) fetches every matching row and counts in memory instead of letting the database count.
4. **Analytics fetch sequentially.** Route and IR analytics page through results 1,000 rows at a time, one request after another. The first page can be fetched, then the rest in parallel — same data, fewer round trips. `/api/analytics` also computes over the full range in memory; pushing aggregation into SQL is a bigger refactor, proposed separately.
5. **Missing database indexes.** Beyond the base schema there are only six explicit indexes. The queries the app runs most (route flags + visibility + date range + sort; badge filters; SLA due-date filters) have no matching composite/partial indexes. Adding them needs a migration and a production `EXPLAIN` check — I cannot apply anything to your live database from here, and I have not tried.
6. **Fonts and logos.** Fonts load from Google through a render-blocking stylesheet (extra third-party request on every page). The logo files are 1415×361 pixels but displayed at 20–24 px tall, and both light/dark variants download. Self-hosted fonts and correctly sized images remove both costs.
7. **Avoidable browser work.** Tracker search fires a request on every keystroke; the two badge counters keep polling every 60 seconds even in hidden tabs. Debouncing search and pausing hidden-tab polling cuts wasted requests.
8. **No visibility into real-user speed.** There is no Web Vitals reporting, API timing log, or bundle-size budget, so regressions would go unnoticed. Adding lightweight first-party reporting is proposed.

## 6. What is already good (and will be preserved)

- Lazy loading of Google APIs and JSZip; the issue drawer already loads on demand.
- `/api/me` request deduplication; 30-second analytics micro-cache.
- Debounced merchant/Ops searches; visibility-aware tracker polling.
- Bounded notification/health queries; batched Web Push delivery.
- Leased, retrying, idempotent sheet queue — no new queue needed.
- Parallel list/count/category lookups in the escalations API.
- Error boundaries and loading fallbacks already exist.

## 7. What has NOT been done

- No optimization has been implemented yet — nothing is marked `done`.
- No production database has been queried or changed; no migration applied.
- No production latency or real-user Web Vitals measured.
- No new environment variables, services, Redis, queues, CDNs or paid tools added.
- No before/after comparison exists yet — that comes after implementation, using this baseline.

## 8. Proposed order of work (quick wins first)

**Phase A — low risk, high confidence**
1. Remove the Supabase browser library from the header (server sign-out route).
2. Correctly sized logos with explicit dimensions.
3. Self-hosted fonts (Inter + JetBrains Mono), removing the Google stylesheet.
4. Debounce tracker search; pause badge polling in hidden tabs.
5. Delete dead `.orig`/`.rej` patch artifacts.

**Phase B — measured medium wins**
6. Ask the database for only the columns the list needs.
7. Narrow the badge query (database-side counting/filtering).
8. Parallel page reads for route/IR analytics and exports.
9. Route-level loading skeletons; decouple the drawer from chart code.

**Phase C — needs your input or production access**
10. Database index migration (needs `EXPLAIN` on a production copy, then you run the migration).
11. SQL-side analytics aggregation (design review first).
12. Bulk-feedback write batching (must preserve audit/idempotency — design review first).
13. Web Vitals/API timing reporting and bundle budgets.

Each item will be its own small commit, with tests, a production build, and a re-run of these same measurements before and after.

## 9. What I need from you

1. **Approve the plan** in `performance-audit-plan.md` (or tell me what to change).
2. **Confirm the 31-item numbering.** Your original numbered checklist was not in the repository, so the plan reconstructs 31 items from the five categories you described. If you paste the original list, I will remap the numbers.
3. Later, for the database work: access to run `EXPLAIN` on a production copy, and you (or your Supabase access) to apply the migration.

## 10. Deliverables so far

| Item | Where |
|---|---|
| Audit plan + 31-item matrix | `docs/performance-audit-plan.md` — PR #59 (merged) |
| Work-completed record | `docs/performance-work-completed.md` — PR #60 (open) |
| This report | `docs/performance-report-what-was-done.md` |
| Local measurement harness | Not in git (local only, by design) |

**Bottom line:** the app is in good health, and the biggest wins are small, safe changes — one library off every page, smaller list payloads, a smarter badge query, parallel analytics reads, and a handful of database indexes. Say the word and I start with Phase A.