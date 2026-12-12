// Team tabs (IR, Central Sort, TNL) use the same list controls as the main tracker.
// Pure helpers: query string, which views a role sees, filter count, and the CSV and Excel export.
// The main tracker (app/page.js) keeps its own copies. Keep these in step with it.
import { formatDhaka, hoursSince } from './time.js';
import { sla } from './trackerCard.mjs';
import { ESCALATED_VIEW } from './escalateTo.mjs';
import { consignmentView } from './reescalationIdentity.mjs';

export const TEAM_PAGE = 20;
export const TEAM_ZONES = ['ISD', 'OSD', 'CTG'];
export const TEAM_OPS_STATUSES = ['New', 'Picked', 'In Progress', 'On Hold', 'Resolved', 'Unresolved'];
export const TEAM_ROUTES = ['ir', 'central_sort', 'tnl'];
// Views the list endpoint handles directly (same as the main tracker's list views).
export const TEAM_LIST_VIEWS = ['mine', 'unpicked', 'awaiting', 'resolved_week', 'resolved', 'open', 'breaches', ESCALATED_VIEW];

// The view cards at the top of a team tab (redesign), in order. Same keys and counts as the tracker's cards.
export const TEAM_VIEW_CARDS = [
  { key: 'all', label: 'Active issues', icon: 'escalation', tone: 'blue' },
  { key: 'breaches', label: 'SLA overdue', icon: 'sla', tone: 'red', alert: true },
  { key: 'awaiting', label: 'No first comment', icon: 'feedback', tone: 'violet' },
  { key: 'unpicked', label: 'Unpicked', icon: 'pick', tone: 'amber' },
  { key: 'resolved', label: 'Resolved', icon: 'resolved', tone: 'green' },
];

// Query string for GET /api/escalations on a team tab. Empty values are left out.
export function buildTeamQuery(f, extra = {}) {
  const p = new URLSearchParams();
  if (TEAM_ROUTES.includes(f.route)) p.set('route', f.route);
  if (f.zone) p.set('zone', f.zone);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  const base = {
    view: f.view === 'failures' || f.view === 'pick_failures' ? '' : (TEAM_LIST_VIEWS.includes(f.view) ? f.view : ''),
    search: f.search,
    priority_scale: f.prio,
    channel: f.channel,
    issue_status: f.istat,
    ops_issue_status: f.ostat,
    feedback: f.view === 'failures' ? 'failure' : '',
    pick: f.view === 'pick_failures' ? 'failure' : '',
    page: f.page,
    pageSize: TEAM_PAGE,
  };
  Object.entries({ ...base, ...extra }).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
  return p.toString();
}

// Chips the signed-in role may see. Same roles as the main tracker.
export function teamViewChips(role) {
  const canFailures = ['team_lead', 'cm_lead', 'admin', 'management'].includes(role);
  const canPick = ['cm_lead', 'admin', 'management'].includes(role);
  return [
    { key: 'all', label: 'All issues' },
    { key: 'mine', label: 'My escalations' },
    { key: 'unpicked', label: 'Unpicked queue' },
    { key: 'awaiting', label: 'Awaiting 1st response' },
    { key: 'resolved_week', label: 'Resolved this week' },
    { key: ESCALATED_VIEW, label: 'Escalated' },
    ...(canPick ? [{ key: 'pick_failures', label: 'Pick failures' }] : []),
    ...(canFailures ? [{ key: 'failures', label: 'Feedback failures' }] : []),
  ];
}

// The Queue filter on a team tab: the role's views that are not already a view card.
export function teamQueueOptions(role) {
  const cards = new Set(TEAM_VIEW_CARDS.map((c) => c.key));
  return teamViewChips(role).filter((c) => !cards.has(c.key));
}

export function teamFilterCount(f) {
  return [f.prio, f.channel, f.istat, f.ostat].filter(Boolean).length;
}

// Export: the same columns as the main tracker.
export const EXPORT_HEAD = ['Issue ID', 'Timestamp (Dhaka)', 'Channel', 'Zone', 'Concern Hub', 'Consignment ID', 'Merchant', 'Category', 'Issue Status', 'Ops Status', 'Priority', 'Raised by', 'Age (h)', 'SLA'];

export function exportRow(e) {
  const consignment = consignmentView(e.consignment_id, e.concern_hub).value || '';
  return [e.issue_id, formatDhaka(e.submitted_at), e.channel || '', e.zone || '', e.concern_hub || '', consignment, e.merchant_name || '', e.issue_category || '', e.issue_status || '', e.ops_issue_status || '', e.priority_scale || '', e.email || '', hoursSince(e.submitted_at).toFixed(1), sla(e).text];
}

export function toCsv(rows) {
  return [EXPORT_HEAD, ...rows.map(exportRow)].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
}

export function toSpreadsheetML(rows) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
  const cell = (v) => `<Cell><Data ss:Type="String">${esc(v)}</Data></Cell>`;
  const body = [EXPORT_HEAD, ...rows.map(exportRow)].map((r) => `<Row>${r.map(cell).join('')}</Row>`).join('');
  return `<?xml version="1.0"?>\n<?mso-application progid="Excel.Sheet"?>\n<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Escalations"><Table>${body}</Table></Worksheet></Workbook>`;
}
