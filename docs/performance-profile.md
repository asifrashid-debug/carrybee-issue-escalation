# Tracker `/` performance profile

**Profile date:** 2026-12-02
**Target:** `/`, local optimized production build (`next build` + `next start`)
**Method:** mobile Lighthouse profiles at 412×915, using the local profile harness. Queue-chart rendering was compared inline versus a dynamically imported `QueueCharts` component, with three runs per version. These local measurements are noisy and are not production timings.

## Inline charts vs. split `QueueCharts`

| Metric | Inline (3 runs) | Split (3 runs) | Result |
|---|---:|---:|---|
| CLS | 0.198 / 0.198 / 0.198 | 0.198 / 0.198 / 0.198 | No measurable change |
| LCP | 3.60 / 3.77 / 3.75 s | 3.28 / 3.66 / 4.22 s | Mixed; no reliable improvement |
| TBT | 7,194 / 6,078 / 6,506 ms | 6,383 / 7,255 / 6,116 ms | Mixed; remains high |

The split did not demonstrate a CLS improvement. TBT remains high (about 6.1–7.3 seconds in these runs), and these results do not identify its cause. Based on the neutral CLS results and lack of a reliable LCP/TBT gain, the charts have been returned inline in `app/page.js`; no benefit was demonstrated for the added split.

## Bundle analyzer and Chrome trace

`@next/bundle-analyzer` is available through `ANALYZE=true`; reports were generated under `.next/analyze/`. Largest client chunks included:

| Chunk | Stat size | Parsed | Gzip |
|---|---:|---:|---:|
| `3794-5f961eeeccc20c84.js` (Next segment cache) | 998.4 KiB | 236.1 KiB | 65.5 KiB |
| Framework chunk | 649.4 KiB | 213.8 KiB | 67.1 KiB |
| `417-6567df7c6ac74964.js` (Supabase auth, login entry) | 631.7 KiB | 156.4 KiB | 43.1 KiB |
| React DOM chunk | 611.4 KiB | 198.9 KiB | 62.4 KiB |
| Main chunk | 400.0 KiB | 134.4 KiB | 39.5 KiB |

The Chrome sampling profile's top sampled scripts were `25gqng1951q3t.js` (204 ms), `25s5uv8dk-ye5.js` (53 ms), `137i6mloq5gqc.js` (47 ms), `turbopack-2u1d16houkiyo.js` (37 ms), and `3oznc2qnhkwo7.js` (22 ms). Top sampled function entries were inline `fetch` (66 ms), `I` in the Turbopack runtime (32 ms), an anonymous function in `25gqng1951q3t.js` (29 ms), `up` in that script (28 ms), and `e` in `137i6mloq5gqc.js` (22 ms).

These are sampled attribution totals, with mostly minified/runtime names; they do not explain the multi-second Lighthouse TBT. The trace also contained overlapping compositor/GPU `RunTask` events, which are not renderer main-thread execution. **No reliable TBT root cause or fix has been established.** Do not treat these profile results as a confirmed diagnosis.

The analyzer identified `417-6567df7c6ac74964.js` as an initial chunk for `app/login/page`, not for `/`. Its import chain is `app/login/page.js` → `createBrowserClient` from `@supabase/ssr` → `@supabase/supabase-js` (including Supabase auth modules). The analyzer marks this chunk `isInitialByEntrypoint: { "app/login/page": true }`; it is not loaded by the Tracker `/` entrypoint. No Supabase browser-client import needs to be removed from the tracker route. The Edge warning is likewise from middleware's server-side `@supabase/ssr` import chain, not the root page client bundle.

The analyzer reports and raw local trace artifacts are generated outputs under `.next/analyze/` and `/tmp/perf/`; they are not source deliverables.

## Other implementation and validation notes

- Tracker page memoization is retained. `VirtualizedList` and `@tanstack/react-virtual` are removed; `CopyButton`, `EscalateButton`, `RetrySheetButton`, and `HiveStatus` are statically imported.
- Queue chart rendering is inline in `app/page.js` again; the measured dynamic split had no observable CLS improvement.
- `/api/web-vitals` is public in middleware; the callback is module-scoped and the client accepts only the six approved metric names.
- The bundle budget check is CI-only (`.github/workflows/bundle-size.yml`), not part of `npm run build`.
- `docs/performance-index-explain.sql` contains runnable `EXPLAIN (ANALYZE, BUFFERS)` statements. Migration 038 remains unapplied; do not apply it without authorization.
- Real-DB badge-filter validation remains pending. Use the SQL in the performance report against the intended populated Supabase project; the user will run it.
