'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import ErrorBoundary from './ErrorBoundary';
import RouteAnalytics from './RouteAnalytics';
import TrackerCard from './TrackerCard';
import TrackerTable from './TrackerTable';
import KamFeedbackAction from './KamFeedbackAction';
import TeamTabs from './TeamTabs';
import TeamToolbar, { TeamPager, TeamTools } from './TeamToolbar';
import { PageTitle } from './cw/Tile';
import { fmtN } from './cw/format';
import { useTeamList } from './cw/useTeamList';
import IssueCardViewToggle, { useListLayout } from './IssueCardViewToggle';

// Same drawer as the tracker: Activity log, KAM feedback and its outcome.
const IssueDrawer = dynamic(() => import('./IssueDrawer'), { ssr: false });

// Route tab (Central Sort or TNL): every escalation the KAM ticked for that route, and nothing else.
// Laid out like the main tracker (redesign): view cards, filter chips, then a table (or the shared
// IssueCard through TrackerCard in the Cards and Compact layouts, and always on phones).
// Filters, search, date range, views, export and paging are the same as the main tracker (TeamToolbar, useTeamList).
// Visibility follows the same scope rules as the tracker. Ops Status and Validation come from the
// Ops Issues tracker, which writes them back to the response sheet.
// route: 'central_sort' | 'tnl'. label: tab title used in the heading.
const ROUTE_LOOK = { central_sort: { icon: 'layers', tone: 'green' }, tnl: { icon: 'truck', tone: 'red' } };

export default function RouteIssues({ route, label, sheetName }) {
  const t = useTeamList(route);
  const [openId, setOpenId] = useState(null); // issue_id of the open drawer
  const [view, setView] = useState('issues'); // 'issues' (list) or 'analytics' (charts)
  const [cardView, setCardView] = useListLayout(); // 'table' | 'cards' | 'compact'
  const rowKey = route === 'tnl' ? 'tnl_sheet_row' : 'central_sort_sheet_row';
  const look = ROUTE_LOOK[route] || ROUTE_LOOK.central_sort;

  return (
    <div className="trk-page trk">
      <div className="ph trk-head">
        <PageTitle icon={look.icon} tone={look.tone} kicker={`${label} · ${sheetName} response sheet`} title={`${label} Issues`} sub={`Issues the KAM sent to ${label}. Only issues ticked for ${label} appear here. Open one for its log and KAM feedback.`} />
        {view === 'issues' && <TeamTools label={label} t={t} />}
      </div>
      <TeamTabs value={view} onChange={setView} label={label} />
      {t.err && <div className="err on" role="alert">{t.err}</div>}
      {view === 'analytics' ? (
        <RouteAnalytics route={route} label={label} />
      ) : (
        <div className="trk-main">
          <TeamToolbar
            label={label}
            t={t}
            right={<>
              <span aria-live="polite">Newest first · <b>{fmtN(t.count)}</b> {label} issue{t.count === 1 ? '' : 's'}</span>
              <IssueCardViewToggle value={cardView} onChange={setCardView} withTable />
            </>}
          />
          {!t.loading && t.rows.length === 0 && !t.err && <div className="card muted">No {label} issues match these filters.</div>}
          {cardView === 'table' ? (
            t.rows.length > 0 && (
              <TrackerTable
                label={`${label} issues`}
                rows={t.rows}
                onOpen={setOpenId}
                extra={{
                  title: 'Ops status',
                  render: (r) => (
                    <span className="tt-2">
                      <span>{r.ops_status || '—'}</span>
                      <small>Validation {r.validation || '—'} · Row {r[rowKey] ?? '—'}</small>
                    </span>
                  ),
                }}
                actions={(r) => <KamFeedbackAction issueId={r.issue_id} onChanged={t.reload} />}
              />
            )
          ) : (
            <div className="icard-list">
              {t.rows.map((r) => (
                <TrackerCard
                  key={r.issue_id}
                  e={r}
                  onOpen={setOpenId}
                  onKamFeedbackChanged={t.reload}
                  compact={cardView === 'compact'}
                  extraLines={[{ cls: 'muted small', text: `Ops Status: ${r.ops_status || '—'} · Validation: ${r.validation || '—'} · Sheet row: ${r[rowKey] ?? '—'}` }]}
                />
              ))}
            </div>
          )}
          <TeamPager t={t} />
        </div>
      )}
      {openId && <ErrorBoundary><IssueDrawer issueId={openId} user={t.user} onClose={() => setOpenId(null)} onChanged={t.reload} onOpen={setOpenId} /></ErrorBoundary>}
    </div>
  );
}
