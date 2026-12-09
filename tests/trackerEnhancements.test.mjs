// Source pins for the four tracker updates: clickable KPI tiles, the seen-glow, KAM/CM segment
// tabs, the OPS-KAM CSV download, and the Admin date-range archive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('tracker view cards open their list views', () => {
  const page = read('app/page.js');
  // The view cards (redesign) carry the list view keys and route through chooseView.
  assert.match(page, /\{ key: 'breaches', label: 'SLA overdue', n: k\?\.breaches \}/);
  assert.match(page, /\{ key: 'awaiting', label: 'No first comment', n: k\?\.awaitingResponse \}/);
  assert.match(page, /\{ key: 'unpicked', label: 'Unpicked', n: k\?\.unpicked \}/);
  assert.match(page, /<ViewCards items=\{viewCards\} value=\{cardKey\} onChange=\{\(key\) => chooseView\(key\)\}/);
  // Open escalations and the other views stay reachable from the Queue filter.
  assert.match(page, /\{ value: 'open', label: 'Open escalations' \}/);
  assert.match(page, /onChange=\{\(v\) => chooseView\(v \|\| 'all'\)\}/);
  // Icons render as real SVG elements through the sprite; the chartlib ic() helper returns an HTML string that React escapes.
  const cards = read('components/cw/ViewCards.js');
  assert.match(cards, /<Tile icon=\{v\.icon\}/);
  assert.match(read('components/cw/Tile.js'), /<use href=\{`#i-\$\{icon\}`\} \/>/);
  assert.doesNotMatch(page, /\{ic\(kpi\.icon\)\}/);
  // Both views pass through buildQuery and render the list.
  assert.match(page, /const LIST_VIEWS = \[[^\]]*'open', 'breaches'/);
  assert.match(page, /'open', 'breaches', ESCALATED_VIEW/);
  // The table keeps the cards' inline KAM feedback control and the drawer open path.
  assert.match(page, /<TrackerTable\b[\s\S]*?onOpen=\{openIssue\}/);
  assert.match(page, /<KamFeedbackAction issueId=\{e\.issue_id\}/);
});

test('escalations API serves the open and breaches KPI views', () => {
  const route = read('app/api/escalations/route.js');
  assert.match(route, /view === 'open'/);
  assert.match(route, /view === 'breaches'/);
  // Breaches: SQL candidate prefilter + exact dashboard-rule evaluation + JS paging.
  assert.match(route, /hasCurrentBreach\(/);
  assert.match(route, /evaluateTrackerRules\(/);
  assert.match(route, /readFollowupsFor/);
  assert.match(route, /outCount/);
  // KAM/CM segment filter.
  assert.match(route, /assignee === 'kam'/);
  assert.match(route, /assignee === 'cm'/);
  // PostgREST negation inside the breach or-tree: field.not.op.value (the is.not.null form fails to parse).
  assert.match(route, /business_pick_time\.not\.is\.null/);
  assert.doesNotMatch(route, /business_pick_time\.is\.not\.null/);
  // Archived issues never reach the tracker list (or the resolved-week count).
  assert.match(route, /\.eq\('is_archived', false\)/);
  assert.equal((route.match(/\.eq\('is_archived', false\)/g) || []).length >= 2, true);
});

test('opening an issue marks its update glow as seen', () => {
  const page = read('app/page.js');
  assert.match(page, /SEEN_UPDATES_KEY/);
  assert.match(page, /cb_seen_updates/);
  assert.match(page, /function markSeen\(id\)/);
  assert.match(page, /function openIssue\(id\)/);
  // Every drawer/card/board open path goes through openIssue.
  assert.match(page, /openIssue\(e\.issue_id\)/);
  assert.match(page, /onOpen=\{openIssue\}/);
  assert.match(page, /seenUpdateAt=\{seenUpdates\[e\.issue_id\]\}/);
  const card = read('components/IssueCard.js');
  assert.match(card, /seenUpdateAt/);
  assert.match(card, /!!update\?\.recent && !\(seenUpdateAt/);
});

test('KAM/CM segment tabs are role-based with the four agreed subsets', () => {
  const page = read('app/page.js');
  assert.match(page, /const KAM_ROLES = \['requester', 'team_lead'\]/); // MX sees every issue: both tabs, starts on All Escalations
  assert.match(page, /const CM_ROLES = \['cm_member', 'cm_lead'\]/);
  assert.match(page, /Issues from MX · assigned to KAM/);
  assert.match(page, /My raised issues/);
  assert.match(page, /MX · assigned to CM/);
  assert.match(page, /MX · assigned to KAM/);
  assert.match(page, /CM raised issues/);
  assert.match(page, /seg\.sub === 'cm_mine'/);
  assert.match(page, /function segParams\(seg, email\)/);
  assert.match(page, /assignee: 'kam'/);
  assert.match(page, /assignee: 'cm'/);
  assert.match(page, /mine: email/);
});

test('OPS-KAM tracker can download the current view as CSV', () => {
  const kam = read('components/KamIssues.js');
  assert.match(kam, /Download CSV/);
  assert.match(kam, /async function doExportCsv\(\)/);
  assert.match(kam, /opsToCsv\(rows\)/);
  assert.match(kam, /LIST_PAGE_MAX/);
  assert.match(kam, /\/api\/ops-issues\?/);
});

test('admin Data Archive archives a Dhaka-day range out of the tracker and sheets', () => {
  const admin = read('app/admin/page.js');
  assert.match(admin, /label: 'Data Archive'/);
  assert.match(admin, /tab === 'archive' && <ArchivePanel/);
  assert.match(admin, /function ArchivePanel\(\)/);
  assert.match(admin, /\/api\/admin\/archive/);
  const route = read('app/api/admin/archive/route.js');
  // Super admin only, both directions.
  assert.match(route, /requireRole\(auth\.user, \['admin'\]\)/g);
  assert.equal((route.match(/requireRole\(auth\.user, \['admin'\]\)/g) || []).length, 2);
  assert.match(route, /update\(\{ is_archived: true \}\)/);
  assert.match(route, /blank: true/);
  // Archive reaches every sheet that shows the issue: hub, division, IR and the route sheets.
  assert.match(route, /divisionSheetId/);
  assert.match(route, /'division', \{ blank: true \}/);
  assert.match(route, /e\.route_hub !== false/);
  assert.match(route, /readAllPages/);
  // Archived rows stay readable here.
  assert.match(route, /archived_rows/);
  // Stop/undo: unarchive clears flags, cancels queued blanks, re-queues writes for executed blanks.
  assert.match(route, /action === 'unarchive'/);
  assert.match(route, /async function unarchive\(/);
  assert.match(route, /update\(\{ is_archived: false \}\)/);
  assert.match(route, /\.eq\('payload->>blank', 'true'\)/);
  assert.match(route, /blank_jobs_cancelled/);
  assert.match(route, /restore_jobs/);
  // Restore set comes from executed blank jobs (status success), not from the archive flag.
  assert.match(route, /\.eq\('status', 'success'\)/);
  // Archive POST now carries an explicit action.
  assert.match(admin, /action: 'archive'/);
  assert.match(admin, /action: 'unarchive'/);
  assert.match(admin, /runUnarchive/);
  assert.match(admin, /Unarchive all archived/);
});

test('active queue excludes resolved issues; Resolved view separates them; bulk resolve is team leads', () => {
  const route = read('app/api/escalations/route.js');
  // Default queue (and the Open KPI) share the isResolutionComplete test; explicit status filters win.
  assert.match(route, /const defaultQueue = !view \|\| view === 'all';/);
  assert.match(route, /const explicitStatus = /);
  assert.match(route, /view === 'open' \|\| \(defaultQueue && !explicitStatus\)/);
  // The separated Resolved view is the exact complement.
  assert.match(route, /view === 'resolved'/);
  assert.match(route, /completed_at\.not\.is\.null/);
  const bulk = read('app/api/escalations/bulk-resolve/route.js');
  assert.match(bulk, /\['team_lead', 'admin'\]\.includes\(session\.role\)/);
  assert.match(bulk, /Only team leads can bulk resolve/);
  assert.match(bulk, /issue_status: 'Closed'/);
  assert.match(bulk, /BULK_LIMIT/);
  // Bulk feedback Resolved now closes the issue (mirrors the single-issue PATCH).
  const fb = read('app/api/escalations/bulk-feedback/route.js');
  assert.match(fb, /patch\.issue_status = 'Closed'/);
  assert.match(fb, /patch\.issue_status = 'Reopened'/);
  const page = read('app/page.js');
  assert.match(page, /\{ key: 'all', label: 'Active issues', n: k\?\.open \}/);
  assert.match(page, /\{ key: 'resolved', label: 'Resolved', n: k\?\.resolved \}/);
  assert.match(page, /canBulkResolve/);
  assert.match(page, /\/api\/escalations\/bulk-resolve/);
  assert.match(page, /Mark resolved/);
});

test('sheet layer keeps archived issues out and deletes their rows by Issue ID', () => {
  const jobs = read('lib/sheetJobs.js');
  assert.match(jobs, /payload\?\.blank/);
  assert.match(jobs, /removeIssueRow/);
  assert.match(jobs, /skipped_archived/);
  // Division sheets are archive targets too (OSD issues live on them).
  assert.match(jobs, /target === 'division'/);
  assert.match(jobs, /blankTargetSheetId/);
  const sheets = read('lib/sheets.js');
  assert.match(sheets, /export async function removeIssueRow/);
  // The row is located by Issue ID and removed with deleteDimension — never by a stored row
  // number (deletions shift the rows below, so stored numbers go stale).
  assert.match(sheets, /deleteDimension/);
  assert.match(sheets, /findIssueRow\(read\.data\.values \|\| \[\], issueId\)/);
  assert.doesNotMatch(sheets, /export async function clearSheetRow/);
  assert.match(sheets, /if \(input\.is_archived\) return \{ row: input\.sheet_row_number \?\? null, action: 'skipped' \};/);
  const queue = read('lib/sheetQueue.mjs');
  assert.match(queue, /extra = \{\}/);
  assert.match(queue, /\.\.\.extra/);
  const ir = read('lib/irSheet.js');
  assert.match(ir, /if \(esc\.is_archived\) return \{ row: esc\.ir_sheet_row \?\? null, action: 'skipped' \};/);
});

test('mobile drawer fills the visible viewport even when Chrome dvh is stale', () => {
  // Chrome Android can leave dvh at the browser-toolbar-shown size after the
  // toolbar hides (webapk/scroll), so the drawer ended ~85px early: the sticky
  // action bar floated over the feedback form and the list showed below it.
  const css = read('app/tracker-drawer.css');
  assert.match(css, /height:100vh;height:100dvh;height:100lvh/);
  // The side menu overlay must not reserve the hidden toolbar either.
  const mobile = read('app/mobile.css');
  assert.match(mobile, /max-height: 100lvh/);
});
