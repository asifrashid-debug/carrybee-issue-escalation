# CRM API — read access to the escalations table

Read-only REST endpoint for an external CRM to read the tracker's issues. Same integration model
as the MX write API (`docs/MX-API.md`): the CRM calls the tracker over HTTPS with a bearer API
key; it never touches the database directly.

- **Base URL:** `https://carrybee-escalation-tracker.vercel.app`
- **Endpoint:** `GET /api/crm/issues`
- **Auth:** `Authorization: Bearer <CRM_API_KEY>`
- **Format:** JSON only. Request bodies are not accepted (GET is the only method; anything else gets `405`).
- **Scope:** the curated field set in [Response fields](#response-fields) — internal plumbing
  (sheet row numbers, route flags, mail/drive references, sync metadata) is never returned.

## 1. Authentication

Every request carries the API key in the `Authorization` header:

```
Authorization: Bearer <CRM_API_KEY>
```

- The key is stored as the `CRM_API_KEY` environment variable on the tracker's Vercel project.
  Ask the tracker owner for the value; it is not in the code or this document.
- Missing, malformed or wrong key → `401` with `{"error": "Invalid or missing API key", "code": "unauthorized"}`.
- While no key is configured on the server, **every** request gets `401` (nothing is accepted without a key).
- Rotation: the owner changes `CRM_API_KEY` in Vercel and the old key stops working on the next deploy.

The key travels over HTTPS only. Do not put it in URLs or query strings.

## 2. Parameters

All parameters are optional; combining them picks the read pattern (Section 3).

| Parameter | Type | Default | Meaning |
| --- | --- | --- | --- |
| `issue_id` | string | — | Single lookup by issue ID (e.g. `F1116BWQ5VR`). 4–80 letters, digits, dashes. |
| `consignment_id` | string | — | Single lookup by consignment: returns the **most recent** issue for that consignment. Same character rule. |
| `updated_since` | ISO 8601 datetime | — | Incremental sync: only rows with `updated_at ≥` this moment. Send UTC (`...Z`) or an offset (`+06:00` — URL-encode the `+` as `%2B`). A datetime without a timezone is read as UTC. |
| `limit` | integer 1–200 | `100` | Page size for list responses. Values above 200 are clamped to 200. |
| `cursor` | string | — | Opaque pagination token: `next_cursor` from the previous response. |
| `include_archived` | `true`/`false` | `false` | Archived issues are hidden unless this is `true`. |

Unknown or repeated parameters are rejected with `400` — the full allowed set is echoed in the error.

## 3. Read patterns

### 3a. Single issue

```
GET /api/crm/issues?issue_id=F1116BWQ5VR
GET /api/crm/issues?consignment_id=CB-2026110845
```

`200` with the issue object (Section 4). `404` when the ID is unknown — or when the issue is
archived and `include_archived` was not set. For `consignment_id`, the most recent issue for that
consignment wins (a parcel can have several issues over its life).

### 3b. Paged list

```
GET /api/crm/issues?limit=100
```

Returns up to `limit` issues in stable `(updated_at, issue_id)` ascending order, plus a cursor.
When `has_more` is `true`, fetch the next page with `cursor=<next_cursor>`; keep going until
`has_more` is `false`. The cursor is opaque — do not build or modify it.

```json
{
  "issues": [ { ... }, { ... } ],
  "page": { "limit": 100, "count": 100, "has_more": true, "next_cursor": "MjAyNi0xMi0wOFQxMjo0NTozMC4xMjNafEYxMTE2QldRNVZS" }
}
```

The read is keyset-paginated (it resumes strictly after the last row of the previous page), so no
rows are skipped or repeated when issues are created or updated while you page.

### 3c. Incremental sync (recommended)

Sync every N minutes by asking for everything changed since the last successful run:

```
GET /api/crm/issues?updated_since=2026-12-08T00:00:00Z&limit=200
```

- Page through with `cursor` exactly as in 3b.
- Store the highest `updated_at` you received; use it as the next run's `updated_since`.
- `updated_at` changes on any edit to the issue (status, feedback, responses, escalation), so a
  re-synced row should **replace** the previous copy of the same `issue_id` in the CRM.
- Newly created issues appear automatically — their `updated_at` is their creation time.
- Archived issues are excluded unless asked for; if the CRM keeps previously synced issues and an
  issue disappears from the default view, it was archived (fetch it once with
  `issue_id=...&include_archived=true` to confirm and mark it in the CRM).
- First full load: call without `updated_since` and page through (3b), or start from
  `updated_since=2020-01-01T00:00:00Z`.

### Example (curl)

```bash
curl -sS -H "Authorization: Bearer $CRM_API_KEY" \
  "https://carrybee-escalation-tracker.vercel.app/api/crm/issues?updated_since=2026-12-08T00:00:00Z&limit=200"
```

## 4. Response fields

One JSON object per issue. Field names are snake_case, exactly as below, in this order.
Timestamps are ISO 8601 UTC strings (e.g. `2026-12-08T12:45:30.123Z`); `null` means "not set".

**Identity**

| Field | Type | Description |
| --- | --- | --- |
| `issue_id` | string | Unique issue ID (F-prefixed), as shown on the tracker card. |
| `consignment_id` | string · null | Hive consignment ID, or null when the issue was raised without one. |
| `merchant_name` | string · null | Merchant name, or null. |
| `channel` | string | Where the issue came from (for example KAM, MX, Hub). |
| `email` | string | Tracker account email of the person who raised the issue. |

**Routing**

| Field | Type | Description |
| --- | --- | --- |
| `zone` | string | Delivery zone (ISD, OSD, CTG). |
| `concern_hub` | string | Hub the issue is assigned to. |
| `division` | string · null | OSD division when known. |
| `regional_lead` | string · null | Regional lead for the zone, when known. |
| `kam_name` | string · null | Key account manager for the merchant, when known. |

**Classification**

| Field | Type | Description |
| --- | --- | --- |
| `issue_category` | string | Issue category (from the Category Master). |
| `issue_sub_category` | string | Issue sub category (from the Category Master). |
| `priority_scale` | string | `Regular`, `Urgent` or `Critical`. |
| `issue_details` | string | Free-text description written when the issue was raised. |
| `remarks` | string · null | Optional closing/summary remark. |

**Statuses**

| Field | Type | Description |
| --- | --- | --- |
| `issue_status` | string | `Open`, `Closed` or `Reopened`. |
| `kam_feedback_status` | string | KAM feedback state (Pending, Resolved, Not Resolved, ...). |
| `ops_issue_status` | string | Ops issue state (Pending, In progress, Completed, Critical). |
| `ops_status` | string | Overall ops status of the issue. |
| `ops_category` | string · null | Ops-side classification, when set. |

**Timestamps**

| Field | Type | Description |
| --- | --- | --- |
| `submitted_at` | string | When the issue was raised. |
| `issue_pick_time` | string · null | When a responder first picked it. |
| `issue_response_datetime` | string · null | First hub response. |
| `feedback_given_at` | string · null | When KAM feedback was given. |
| `completed_at` | string · null | When the issue was completed. |
| `created_at` | string | Row creation time. |
| `updated_at` | string | Row last-change time — the incremental-sync cursor. |

**Responses**

| Field | Type | Description |
| --- | --- | --- |
| `layer1_response` | string · null | First-layer response text. |
| `layer2_response` | string · null | Second-layer response text. |
| `layer3_response` | string · null | Third-layer response text. |
| `final_response` | string · null | Final response text. |

**Escalation**

| Field | Type | Description |
| --- | --- | --- |
| `escalated_to` | string · null | Where the issue was escalated to, when it was. |
| `times_issue_escalated` | integer | How many times the issue was escalated (0 = never). |

Deliberately **not** exposed: sheet row numbers and spreadsheet IDs, route flags
(`route_hub`/`route_ir`/`route_central_sort`/`route_tnl`), mail subjects, drive links, attachment
names, sync/version columns, justification counters, CM owner, duplicate/reference links, IR team
internals, and the archive flag itself.

## 5. Errors

| Status | `code` | When |
| --- | --- | --- |
| `401` | `unauthorized` | API key missing, malformed or wrong. |
| `400` | `validation` | Bad parameter (unknown param, bad datetime, bad ID, bad cursor). `errors[]` lists each problem as `{field, message}`. |
| `404` | `not_found` | Single lookup: unknown ID, or the issue is archived and not included. |
| `405` | — | Any method other than `GET`. |
| `500` | `server_error` | Tracker/DB problem. Read-only — safe to retry as-is. |

Error body shape: `{ "error": "...", "code": "...", ... }`.

## 6. Behaviour notes

- **Read-only.** The CRM cannot create or change issues through this API. (Writing is the MX
  API's job: `docs/MX-API.md`.)
- **Archived issues** are hidden by default. Archived issues are historical rows the tracker
  retired from its boards.
- **Consistency:** each request reads the live database; there is no server-side cache. Page
  reads are keyset-stable, so concurrent edits cannot skip or repeat rows across pages.
- **Volume:** at most 200 rows per page; page through for more. A full first load of ~2–3k issues
  is roughly a dozen pages.
- **Clock:** all datetimes are UTC. Dhaka is UTC+6.

## 7. Changelog

- **1.0.0 — 8 Dec 2026.** Initial release: single lookup (`issue_id`, `consignment_id`), paged
  list, incremental sync (`updated_since` + keyset `cursor`), `include_archived`, 33-field
  response schema.
