# Tracker analytics rulebook (revamp preview)

This is the shared specification used by every analytics surface in the revamp:
Reporting Analytics, Dashboard, HUB Performance, Team Performance, IR, Central
Sort, TNL and OPS-KAM. It is written for review before any production promotion.

## Cohort and scope

- The calendar selects issues by **raise time** (`submitted_at`, or `raised_at`
  for OPS-KAM) in Asia/Dhaka days. The start is inclusive and the end is exclusive.
- Counts use the same viewer visibility as the corresponding Tracker list. They
  are not capped at the list page size.
- Reporting Analytics never includes OPS-KAM. OPS-KAM keeps its own source pages.
- All-time trend charts keep the existing 14-day view; a selected range covers
  that range (capped at 366 days by the existing date helper).

## Rate denominator

Every SLA rate is shown as **met / decided** and as a percentage:

```
on-time % = met / (met + late + overdue)
```

- **Met**: completed inside the target.
- **Late**: completed after the target.
- **Overdue**: still open and past the target now.
- **Pending**: still open and inside the target.
- **Not applicable**: the rule does not apply to the issue.
- **Unknown**: a required timestamp is missing or invalid.
- **Closed without comment**: separately reported for the first-comment rule.

Pending, not-applicable and unknown rows are always visible and are never treated
as compliant. A rate with no decided rows displays `—`, not 0% or 100%.

## Tracker rules

| Rule | Target | Clock / completion evidence |
|---|---|---|
| First comment | 2 hours from raise | `issue_response_datetime` |
| Business pick | 4 hours from raise | `business_pick_time`; non-CM issues are auto-picked at raise |
| Resolution | Category SLA days for the issue zone; 3 days when unset | Completed At, otherwise the stored completion/update time |
| KAM feedback | 24 hours, with up to two justifications | `feedback_due_at`, `feedback_given_at`, `feedback_justifications` |
| CM pick | P1 10 min, P2 15 min, P3/P4 20 min | `pick_due_at`, `business_pick_time`, pick justification phase |
| KAM follow-up | Not scored as a required SLA | Optional before 2.5 hours while unpicked |
| CM follow-ups 1–3 | Pick + 2.5h, then +2h, then +2h | `followups` levels 1–3, for CM-assigned issues |

Completion means any canonical completion field is present: issue `Closed`, Ops
`Resolved`, Ops `Completed`, or `completed_at`. This keeps the list cards and
analytics from disagreeing about division-synced rows.

The historical breach spark on Reporting/Dashboard remains the existing
first-comment + resolution trend. The full current-overdue KPI includes every
rule above.

## IR rules

- Pick target: 24 hours by default, overridable by `IR_PICK_SLA_HOURS`.
- Resolve target: the issue's IR category days, then `IR_RESOLVE_SLA_HOURS` when
  no category value exists. No target is guessed when both are absent.
- A status that moved on without a Picked stamp is shown as **Picked skipped**
  and excluded from pick compliance, matching the IR sheet's Pending SLA.

## Central Sort and TNL rules

- Route membership remains `route_central_sort` / `route_tnl`.
- Operational KPIs use the same Tracker rulebook as Reporting Analytics.
- Sheet-row coverage is reported separately as sync health, not as an SLA.

## OPS-KAM rules

- Pick within 30 minutes of raise.
- Close within 24 hours of raise.
- Live overdue uses the same `dueState()` predicate as the OPS-KAM list.
- Validation and KAM Feedback are locked while status is `Raised`. Coverage uses
  only picked-or-later issues, so locked issues are not counted as missing.
- Closed issues without a close timestamp are unknown, never automatically on time.

## Presentation rules

- No composite hub grade and no invented SLA target is shown.
- Dashboard team guidance is labelled as guidance; its score is not an SLA.
- Daily flow charts count events on the day they happened, not only on the day the
  issue was raised.
- Every table keeps the viewer's scope and every percentage keeps its denominator.
