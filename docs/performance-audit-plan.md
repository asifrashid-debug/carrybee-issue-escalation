# CarryBee performance audit — baseline and plan

Branch: `arena/2c92348c-carrybee-issue-escalation` (base `8a8aebd`)
Date: 2026-12-02
Status: **awaiting approval of the plan before implementation**. No optimization commits yet.

## 1. Stack and measurement setup

Next.js 16.4.6 App Router, React 19.3.1, Supabase/PostgREST, Vercel `sin1` plus OpenNext/Cloudflare config. Google Sheets/Gmail/Drive, nodemailer and Web Push. No Redis or dedicated worker; an existing Supabase-backed leased sheet queue runs from cron.

Production build/tests are green (926/926 tests). A local-only harness serves 12,000 escalations and 3,000 Ops Issues through a Supabase-compatible mock, with the real production Next server. This makes query/payload measurements repeatable but is **not** production latency. Lighthouse mobile emulation (412×823, default simulated throttling) measures the browser; API times measure the local server plus mock and should be read as relative costs, not Vercel+Supabase timings.

## 2. Baseline evidence

### Lighthouse (mobile, production build)

| Route | Score | FCP | LCP | TBT | CLS | Transfer |
|---|---:|---:|---:|---:|---:|---:|
| `/` | 59 | 1.0 s | 3.3 s | 5,540 ms | 0.013 | 418 KiB |
| `/analytics` | 84 | 1.0 s | 1.0 s | 300 ms | 0.192 | 388 KiB |
| `/dashboard` | 54 | 1.0 s | 1.0 s | 2,210 ms | 0.355 | 341 KiB |
| `/ir` | 66 | 1.0 s | 3.3 s | 1,140 ms | 0.096 | 406 KiB |
| `/kam/issues` | 63 | 1.0 s | 3.3 s | 2,310 ms | 0 | 361 KiB |
| `/login` | 73–74 | 0.9 s | 0.9 s | 1,640–1,690 ms | 0.038 | 249 KiB |

### JavaScript first-load (uncompressed / measured transfer)

| Route | Uncompressed first-load JS | JS transfer (gzip/br) | Total transfer |
|---|---:|---:|---:|
| `/` | 787,951 B | 300.5 KiB | 417.9 KiB |
| `/analytics` | 792,439 B | — | 388 KiB |
| `/dashboard` | 768,512 B | — | 341 KiB |
| `/login` | ~713 KiB | 214.9 KiB | 249 KiB |

The same 242,825-byte chunk (`3-rwjsbv4sd6j.js`, 62.6 KiB transfer on `/`) is on **every route including login**. It contains the Supabase JS/SSR browser client. `AppHeader` (root layout) imports `createBrowserClient` only to sign out. Lighthouse attributes 60,396 unused bytes to this chunk on `/login`. `25gqng1951q3t.js` (234,538 B) is React DOM and is a genuine framework cost; `25s5uv8dk-ye5.js` (159,587 B) is Next.js runtime.

### API timings (local production server + mock; relative only)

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

`/api/tracker-badge` reads every matching MX row before exact in-memory filtering (highest non-analytics API). `/api/analytics` pages the whole escalations table in 1,000-row pages and computes in memory, with a 30-second per-instance cache. The tracker list uses `select('*')`, which pulls long text fields such as `issue_details`, layer responses and remarks for 20-row cards.

### Database

Only 6 explicit secondary indexes exist beyond the base schema. Base indexes are single-column on `zone`, `channel`, `issue_status`, `ops_issue_status`, `created_at`, etc. Hot list queries combine route flags + visibility + date range + sort, and views filter `issue_pick_time`, `issue_response_datetime`, `ops_issue_status + updated_at`, `feedback_due_at`, `pick_justify_due_at`, `cm_owner_email`, `kam_name` and `is_archived` without matching composite/partial indexes.

### Other findings

- Root HTML loads Google Fonts (Inter + JetBrains Mono) through two preconnects and a render-blocking stylesheet, and preloads `/logo-light.png`.
- `logo-light.png`/`logo-dark.png` are 1415×361 but render at 20–24 px high; both header and side nav download them (26.8 + 25.6 KiB).
- Tracker search fires a request on every keystroke; badge hooks use `setInterval` even in hidden tabs; the tracker already uses visibility-aware polling for its list.
- Service worker is intentionally network-only for live data and has an empty `fetch` handler; static build assets are not explicitly cached.
- No browser RUM/Web Vitals, API timing or bundle-budget instrumentation.
- `IssueDrawer` dynamically loads, but imports four pill components from `demo.js`, which imports `charts.js` (Spark). Worth decoupling, but lower impact because the drawer is already lazy.
- Existing good patterns to preserve: lazy `googleapis`/JSZip, dynamic drawer, `/api/me` dedupe, 30s analytics micro-cache, debounced merchant/Ops searches, visibility-aware list polling, bounded notifications/health reads, batched/settled push, leased/retrying sheet queue with idempotent writes.

## 3. Applicability of the 31-item checklist

**Important:** the original numbered 31-item checklist was not in the repository or any file I can access. I reconstructed 31 items from the five categories in your brief. Please confirm this mapping or paste your original numbering; I will keep item numbers stable in commits and the final report.

Legend: **applies** = worth doing; **already done** = implemented well, no change; **N/A** = not applicable with reason.

| # | Area | Item | Class | Reason / evidence |
|---:|---|---|---|---|
| 1 | Frontend | Remove global Supabase browser SDK from `AppHeader`; use a small sign-out route | **applies** | 242.8 KB shared chunk on every route; ~60 KB unused on `/login`. Highest-confidence quick win. |
| 2 | Frontend | Self-host/subset fonts with `next/font`; remove render-blocking Google CSS | **applies** | Third-party CSS on every route; layout/paint risk. Keep Inter/JetBrains appearance. |
| 3 | Frontend | Serve correctly sized logos with explicit dimensions | **applies** | 1415×361 images for 20–24 px slots; two copies downloaded. |
| 4 | Frontend | Route-level loading skeletons for tracker/analytics/IR/KAM | **applies** | Current empty/“Loading…” states contribute to perceived latency; design unchanged except loaders. |
| 5 | Frontend | Memoize tracker card/charts and reduce per-render work | applies | `/` TBT 5.5 s under throttling; verify with trace before/after. Do not change UI. |
| 6 | Frontend | Decouple `IssueDrawer` pills from `demo.js`/`charts.js` | applies | Avoids pulling chart helpers into the lazy drawer chunk. Small win. |
| 7 | Frontend | Debounce tracker search; pause badge polling in hidden tabs | applies | One request per keystroke; two 60 s timers run in background tabs. |
| 8 | Frontend | Service-worker cache for fingerprinted static assets | applies | `fetch` handler is empty; network-only is correct for API, but immutable JS/CSS/images can be cache-first. |
| 9 | Network | Project only card-needed columns in `/api/escalations` | **applies** | 41.7 KiB for 20 rows; `select('*')` pulls long text. Preserve detail endpoint for full fields. |
| 10 | Network | Keep list + count + category requests parallel | already done | `Promise.all` already used in the GET route. |
| 11 | Network | Parallel/batched route and IR analytics page reads | applies | Both page sequentially by 1,000; can request first page/count then parallel pages like `escalationsPaging`. |
| 12 | Network | Narrow `/api/tracker-badge` query to useful columns/rows | **applies** | 113 ms and reads all matching MX rows; consider DB-side response filter and limit/count. |
| 13 | Network | Batch bulk-feedback writes | applies | Up to 50 rows × 5 sequential operations. Higher risk: preserve audit/idempotency/single-writer semantics. Phase 2. |
| 14 | Network | `/api/me` request dedupe | already done | 60 s shared cache/in-flight promise in `meClient`. |
| 15 | Network | Parallelize tracker exports | applies | Up to 10 sequential page requests. Small, safe concurrency cap after page 1. |
| 16 | Backend/DB | Add composite/partial indexes for hot list/badge queries | **applies** | Requires a new migration and production `EXPLAIN`/deployment; cannot apply to your live DB from here. |
| 17 | Backend/DB | Replace hot `select('*')` reads with explicit projections | **applies** | Same as #9 but across other list/badge routes; measure per endpoint. |
| 18 | Backend/DB | Push analytics aggregation to SQL/RPC for large ranges | applies | `/api/analytics` 510–638 ms locally and grows with table. Larger refactor; show separate design first. |
| 19 | Backend/DB | Avoid repeated full-array passes in `computeAnalytics` | applies | Several `.filter/.map` passes; only after profiling confirms. Lower priority than #18. |
| 20 | Backend/DB | Keep 30 s analytics cache and bounded reads | already done | Per-instance cache, max 8 windows; notifications 30/health 100. Preserve. |
| 21 | Backend/DB | Avoid per-row category lookups / preserve batched sheet writes | already done | `category_master` is loaded once per list; sheet queue batches/leases. No new queue/Redis. |
| 22 | Infra | Use Next/Image or pre-resized static assets and long-cache headers | **applies** | Complements #3; verify Vercel/Cloudflare behavior. No CDN service addition. |
| 23 | Infra | Keep hosting/cron/queue configuration | already done | Vercel `sin1`, crons and DB-backed queue already fit the app; Redis/queues/CDN not justified. |
| 24 | Infra | Compression, HTTP/2, security headers | already done | Next/Vercel supplies compression; security headers exist. No change needed. |
| 25 | Observability | Add browser Web Vitals reporting and server timing | **applies** | No RUM today. Prefer a first-party endpoint/console-safe implementation; env-gated if external. |
| 26 | Observability | Add API/DB timing logs for slow requests and query counts | applies | Needed to prove production effect of index/projection work. Keep overhead low. |
| 27 | Testing | Add bundle-size budgets and route JS checks | **applies** | Prevents the shared-SDK regression. Runs locally/CI without a service. |
| 28 | Testing | Add Lighthouse CI/Web Vitals budget | applies | Uses the same local harness; thresholds set from post-fix baseline to avoid flakiness. |
| 29 | Testing | Unit/regression tests for changed query builders and badges | **applies** | Existing Node test suite; required for projection/index-safe query changes. |
| 30 | Testing | Loading/error boundaries | already done | `app/error.js`, `global-error.js`, `ErrorBoundary` and dynamic drawer fallback exist; #4 adds route skeletons. |
| 31 | Maintenance | Remove `.orig/.rej` artifacts and temporary diagnostics | applies | Three dead patch artifacts outside runtime; temporary `app/api/debug-fetch` must be deleted. Low risk. |

## 4. Impact / effort order (quick wins first)

### Phase A — low risk, high confidence
1. **#31** Delete temporary `app/api/debug-fetch` and dead `.orig/.rej` artifacts. (minutes)
2. **#1** Move sign-out to `app/api/auth/signout/route.js`; dynamically import Supabase only on click, or call the server route. Remove `@supabase/ssr` from `AppHeader`. Expected: eliminate 62.6 KiB shared JS from every route; `/login` TBT improvement. Tests/build + browser sign-out check.
3. **#3 + #22** Generate 96–192 px logo assets, add width/height and preload only the active logo; optionally use `next/image`. Expected ~45 KiB image savings and less layout risk.
4. **#2** `next/font/google` self-hosted Inter/JetBrains with only used weights; remove external stylesheet/preconnects. Expected: one less third-party origin and render-blocking request; offline-safe font build needs network at build time only.
5. **#7** 350 ms tracker search debounce and visibility-aware badge hooks. Expected fewer API calls; no design change.

### Phase B — measured medium wins
6. **#9 + #17** Explicit card projection for `/api/escalations`; return `issue_details` only from detail endpoint. Expected payload drop from ~2 KiB/row; test route response contract.
7. **#12** Tracker badge query narrowing/DB-side layer-response filter. Expected lower 113 ms endpoint and fewer rows.
8. **#11 + #15** Parallel page reads for route/IR analytics and export. Preserve stable ordering and the 1,000-row export cap.
9. **#4 + #6** Route skeletons and drawer pill decoupling.

### Phase C — needs production access or a larger design
10. **#16** New migration with composite/partial indexes; needs `EXPLAIN (ANALYZE, BUFFERS)` on a production copy and then `supabase db push`/SQL editor. **No live DB changes from this workspace.**
11. **#18/#19** SQL/RPC analytics aggregation; design review required before implementation.
12. **#13** Bulk-feedback batching; design review required to preserve idempotency/audit semantics.
13. **#25–#29** Web Vitals/API timing, budgets and tests, added alongside the fixes above rather than as a separate large refactor.

## 5. Expected measurable outcomes

- Shared first-load JS: remove ~243 KB raw / ~63 KiB transfer from every route that does not need Supabase auth.
- `/login`: TBT 1.64–1.69 s and unused JS should fall sharply; this is the control page for #1/#2.
- `/`: target lower LCP/TBT and ~45 KiB fewer image bytes, plus smaller list payloads after #9.
- API: `/api/escalations` 20-row payload reduction; `/api/tracker-badge` row/time reduction; route/IR analytics fewer sequential round trips.
- DB: indexes only claimed after production `EXPLAIN`; no fabricated DB timing.

## 6. Verification and delivery rules

- One item per small commit; run `npm test`, `npm run build`, and targeted manual checks after each.
- Re-run Lighthouse on `/`, `/login`, `/analytics`, `/dashboard`, `/ir`, `/kam/issues`; re-run API timing with the same mock seed.
- Final table: item, status (`done` / `skipped` / `needs my action`), files changed, measured impact; then next-best improvements.
- Any env var, migration or infrastructure step is called out with exact commands. No Redis, queue, CDN or paid service will be added.