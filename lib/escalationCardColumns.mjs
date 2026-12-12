// Summary fields consumed by app/page.js, TrackerCard, the existing CSV export, and IR card extras.
// Detail-only fields are fetched from GET /api/escalations/[id] by the drawers.
export const CARD_COLUMNS = [
  'issue_id', 'submitted_at', 'email', 'consignment_id', 'merchant_name', 'channel', 'zone', 'concern_hub',
  'issue_status', 'ops_issue_status', 'ops_status', 'issue_category', 'issue_sub_category', 'priority_scale',
  'kam_feedback_status', 'feedback_due_at', 'feedback_justifications', 'feedback_escalated_at',
  'feedback_given_at', // KAM SLA breached filter: feedback given after its window counts as late
  'issue_response_datetime', 'business_pick_time', 'cm_assigned', 'pick_due_at', 'pick_missed',
  'pick_justifications', 'pick_justify_due_at', 'pick_escalated_at',
  'kam_name', 'cm_owner_email', // CM picked button on the row (lib/roles.js canPick)
  'layer1_response', 'layer2_response', 'layer3_response', 'escalated_to',
  'ir_sheet_row', 'central_sort_sheet_row', 'tnl_sheet_row',
  'times_issue_escalated', 'reference_issue_id', 'reescalation_reason',
];

// Additional raw fields consumed by components/IrIssues.js and irSlaCells.
export const IR_CARD_COLUMNS = [
  'mail_subject', 'drive_link', 'ir_kam_status', 'ir_status', 'ir_assigned_member',
  'ir_picked_at', 'ir_resolved_at', 'ir_resolve_sla_days',
];

// Keep these consumer contracts explicit. Computed list values such as pick_phase,
// feedback_phase, and resolution_* are added in the route after selecting their raw inputs.
export const CARD_CONSUMER_FIELDS = [
  // Main tracker cards and page-level card UI
  'issue_id', 'submitted_at', 'email', 'consignment_id', 'merchant_name', 'channel', 'zone', 'concern_hub',
  'issue_status', 'ops_issue_status', 'ops_status', 'issue_category', 'issue_sub_category', 'priority_scale',
  'kam_feedback_status', 'feedback_due_at', 'feedback_justifications', 'feedback_escalated_at',
  'issue_response_datetime', 'business_pick_time', 'cm_assigned', 'pick_due_at', 'pick_missed',
  'pick_justifications', 'pick_justify_due_at', 'pick_escalated_at',
  'kam_name', 'cm_owner_email',
  'layer1_response', 'layer2_response', 'layer3_response', 'escalated_to',
  'ir_sheet_row', 'central_sort_sheet_row', 'tnl_sheet_row',
  'times_issue_escalated', 'reference_issue_id', 'reescalation_reason',
  // CSV export
  'issue_id', 'submitted_at', 'channel', 'zone', 'concern_hub', 'consignment_id', 'merchant_name',
  'issue_category', 'issue_status', 'ops_issue_status', 'priority_scale', 'email',
];
export const IR_CARD_CONSUMER_FIELDS = [
  ...CARD_CONSUMER_FIELDS,
  'mail_subject', 'drive_link', 'ir_kam_status', 'ir_status', 'ir_assigned_member',
  'ir_picked_at', 'ir_resolved_at', 'ir_resolve_sla_days',
];
