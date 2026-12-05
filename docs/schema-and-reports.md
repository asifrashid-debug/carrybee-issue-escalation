# Database schema & reporting views — index

Companion to [`schema-and-reports.sql`](./schema-and-reports.sql): that file is
the runnable artifact, this document is the map. Generated 2026-12-05 from
`supabase/migrations/001–041` and the reporting code in `lib/`.

## How to run

```bash
psql "$DATABASE_URL" -f docs/schema-and-reports.sql
```

- **Part 1** is a faithful replay of every migration, in filename order, run
  once against a **fresh** database (it mirrors the migrations themselves, so
  it is not idempotent). It includes the migrations' own backfills and seeds.
- **Part 2** creates the reporting views (21 of them).

**Validation:** the file was executed end-to-end on 2026-12-05 against a
PostgreSQL instance (PGlite), all 21 views were queried, and seeded rows were
checked against hand-computed expected values (portfolio counts, metric
averages, SLA buckets, league floor, CM-owner grouping).

### Replay guards (the only deviations from verbatim migration text)

| Where | Why |
|---|---|
| `002` Comments → Layer 1 backfill | `comments_1`/`comments_2` predate migration 001 (live-only legacy columns). Wrapped in a `DO` block that skips the backfill when the columns don't exist. |
| `037` `GRANT … TO service_role` | `service_role` is Supabase-managed; skipped with a notice on plain PostgreSQL. |

### Caveats

- **`038_analytics_route_indexes.sql` is NOT applied to production** (its own
  header forbids applying without review). It is included in the replay so a
  fresh database matches the intended schema — remove those three indexes if
  you need to mirror production exactly today.
- The live database has a few columns created outside this repo's migrations
  (e.g. `escalations.business_pick_time`). Views read those through
  `to_jsonb(...)->>'…'` so they work on both a fresh replay and production.
- **Views are range-agnostic**: filter `submitted_at` (or the `day` column) at
  query time; they don't bake in a window.
- **The JS engine stays the authority** for feedback / CM-pick / follow-up rule
  scoring, attention kinds, and per-user segment scoping (`lib/analyticsRules.js`,
  `lib/teamScope.js`). The views mirror durations, counts and the three
  duration-rule buckets so reports can be queried directly in SQL.

---

## Part 1 — tables

### Core issue lifecycle
| Table | Purpose |
|---|---|
| `escalations` | The tracker itself — one row per escalation (requester block, ops block, SLA timestamps, routing flags, re-escalation columns). |
| `followups` | Level 0–3 follow-up rows per issue (KAM/CM1/CM2/CM3). |
| `issue_counter` | Day sequence for issue IDs (superseded by the `CB-DD-MM-XXXX` generator in `next_issue_id()`, kept for history). |

### Masters
| Table | Purpose |
|---|---|
| `hub_master` | Hubs with zone, division, regional/cluster leads, active flag. |
| `category_master` | Requester categories/sub-categories + per-zone resolution SLA days (`sla_isd/sla_osd/sla_ctg`) + routing. |
| `users_roles` | People: role (`admin`, `team_lead`, `cm_lead`, `cm_member`, `mx`, …), `teams TEXT[]`, KAM aliases, active flag. |
| `business_master` | Merchant → KAM funnel (MX intake defaults). |
| `ir_category_master` | IR-only category list with `issue_type` priority and IR resolve SLA days. |

### Ops-KAM workflow
| Table | Purpose |
|---|---|
| `ops_issues` | The OPS-KAM sheet rows (separate from `escalations`): lifecycle stamps (`raised_at/picked_at/closed_at`), hub, team-lead feedback, SLA text columns. |
| `kam_feedback_justifications` | Up to 2 justifications per issue for late KAM feedback. |
| `pick_justifications` | Up to 2 justifications per issue for late/missed CM picks. |

### Sync, sheets and config
| Table | Purpose |
|---|---|
| `sync_log` | Sheet ⇄ DB sync jobs, retries, dead letters. |
| `google_sheet_rows` | Mirror of raw sheet rows for reconciliation. |
| `app_config` | Keyed JSON settings (SLA defaults, sheet IDs, cron heartbeats). |
| `sla_settings` | Configurable SLA thresholds. |

### OSD division copies
| Table | Purpose |
|---|---|
| `osd_escalations` | OSD division-sheet projection of escalations. |
| `osd_ops_issues` | OSD division-sheet projection of ops issues. |

### Integrations
| Table | Purpose |
|---|---|
| `mx_api_requests` | MX API intake log. |
| `push_subscriptions` | Web-push subscriptions (VAPID). |
| `notifications` | In-app notification rows. |

### Audit
| Table | Purpose |
|---|---|
| `audit_log` | Append-only field-change log for escalations (excludes division-mirror receipts via `source`). |
| `masters_audit_log` | Admin & Masters adds/changes (hub, category, user, setting). |
| `business_upload_log` | KAM funnel upload runs. |
| `business_master_changes` | Per-merchant diffs from funnel uploads. |

Also in Part 1: `next_issue_id()` / `touch_updated_at()` functions, SLA triggers,
`updated_at` triggers, RLS enabled on every table **with no anon/authenticated
policies** (server routes use the service-role key), and migration 037's
Dhaka office-hours functions (`add_dhaka_office_hours`,
`get_escalation_response_within`, …) for the division "Response Within" sheet.

---

## Part 2 — reporting views

Base layers (used by the others):

| View | Grain | Purpose |
|---|---|---|
| `report_source` | issue | The report cohort: not archived, not an `OLD-` legacy import. |
| `report_rows` | issue | + derived columns: `is_complete`, `response/completion/resolve/kam_lag_hours` (NULL when missing or inverted), `pick_hours`, `resolution_done_at`, rule due times (2 h comment, 4 h pick, category-SLA resolution). |
| `report_eval` | issue | + open-state flags: `comment_overdue`, `pick_overdue`, `resolution_overdue`, `sla_breached`, `open_days`. |

Daily email report (8 PM cron, admin draft/send):

| View | Mirrors |
|---|---|
| `report_daily_portfolio` | `buildDailyReport → portfolio` (totals, resolved %, P1/P2 open, unpicked, awaiting first comment, breaches≈, today-new Dhaka, burning total, legacy backlog). |
| `report_team_sections` | Per-team rows in the email (lead, issues, open/resolved, P1, breaches≈, unpicked, response SLA %, today-new, burning count). |
| `report_burning_issues` | Burning list (open > 48 h, P1, or SLA breach) with reasons. JS uses rule-specific attention kinds for the top 8; SQL flags every breached issue as `SLA breach`. |
| `report_recipients` | `recipientPlan()` — admin/CM lead get `all`, team leads get `teams`. |

Dashboard six-metric cards:

| View | Metric |
|---|---|
| `report_metric_kam_resolve` | **#1** avg KAM resolve (feedback − submitted) + KAM lag; per raiser plus an `is_total` ALL row. |
| `report_metric_ops_kam_pick_close` | **#2** Ops-KAM avg pick (minutes) + avg close (hours) per KAM, from `ops_issues`; non-negative durations only. |
| `report_hub_performance` | **#3/#4** per hub: responded/avg/median response, completed/avg completion, first-comment SLA %. |
| `report_hub_league` | **#5/#6** qualified hubs (≥ 5 issues with a median) with `rank_fastest`/`rank_slowest` — top 10 = `rank_fastest ≤ 10`, worst 10 = `rank_slowest ≤ 10`. |
| `report_leaderboard_kam` | Leaderboard by raiser (All/KAM/MX segments). |
| `report_leaderboard_cm` | Leaderboard by CM owner (`cm_owner_email`, the CM segment). |

Analytics pages and other formats:

| View | Mirrors |
|---|---|
| `report_trend_daily` | Escalation-flow trend, one row per Asia/Dhaka day (submitted / picked / responded / completed by their own stamp). |
| `report_priority_mix` | Priority donut (open by P1–P4). |
| `report_category_volume` | Top categories by volume. |
| `report_zone_status` | Open/resolved/breaches per zone. |
| `report_ageing` | Open-issue buckets `0–1 day` / `2–4 days` / `5+ days`. |
| `report_sla_rule_health` | Met/late/overdue/pending + on-time % for first comment, business pick, resolution. Feedback/CM-pick/follow-up rules stay in JS. |
| `report_feedback_outcomes` | KAM feedback outcomes for closed issues (incl. `No feedback yet`). |
| `report_division_layer_response` | Per-issue layer 1–3 response times + hours — the grain the 15-minute division cron writes to the division sheets. |

### Example queries

```sql
-- Worst 10 hubs right now (all time)
SELECT hub, total, median_response_hours, avg_completion_hours, response_sla_pct
FROM report_hub_league ORDER BY rank_slowest LIMIT 10;

-- Metric #1 for the KAM segment, last 30 days
SELECT kam_email, resolved_by_kam, avg_resolve_hours
FROM report_metric_kam_resolve
WHERE NOT is_total;   -- add: AND submitted_at >= now() - interval '30 days' via a join if needed

-- Daily report portfolio as of now
SELECT * FROM report_daily_portfolio;

-- Dashboard trend for the last 14 days
SELECT * FROM report_trend_daily
WHERE day >= current_date - 13 ORDER BY day;
```
