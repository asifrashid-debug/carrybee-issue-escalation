'use client';
import { useState } from 'react';
import dynamic from 'next/dynamic';
import ErrorBoundary from './ErrorBoundary';
import RouteAnalytics from './RouteAnalytics';
import TrackerCard from './TrackerCard';
import TeamTabs from './TeamTabs';
import TeamToolbar, { TeamPager } from './TeamToolbar';
import { useTeamList } from './cw/useTeamList';
import IssueCardViewToggle, { useIssueCardView } from './IssueCardViewToggle';

// Same drawer as the tracker: Activity log, KAM feedback and its outcome.
const IssueDrawer = dynamic(() => import('./IssueDrawer'), { ssr: false });

// Route tab (Central Sort or TNL): every escalation the KAM ticked for that route, and nothing else.
// Each issue uses the shared IssueCard through TrackerCard, matching KAM-ops and Ops-KAM.
// Filters, search, date range, views, export and paging are the same as the main tracker (TeamToolbar, useTeamList).
// Visibility follows the same scope rules as the tracker. Ops Status and Validation come from the
// Ops Issues tracker, which writes them back to the response sheet.
// route: 'central_sort' | 'tnl'. label: tab title used in the heading.
export default function RouteIssues({ route, label, sheetName }) {
  const t = useTeamList(route);
  const [openId, setOpenId] = useState(null); // issue_id of the open drawer
  const [view, setView] = useState('issues'); // 'issues' (cards) or 'analytics' (charts)
  const [cardView, setCardView] = useIssueCardView();
  const rowKey = route === 'tnl' ? 'tnl_sheet_row' : 'central_sort_sheet_row';

  return (
    <div className="trk-page">
      <div className="ph">
        <div>
          <div className="kicker">{label}</div>
          <h1>{label} Issues</h1>
          <p className="sub">
            Issues the KAM sent to {label} ({sheetName} response sheet). Only issues ticked for {label} appear here. Click an issue to open its log and KAM feedback.
          </p>
        </div>
      </div>
      {t.err && <div className="err on" role="alert" style={{ margin: '12px 24px' }}>{t.err}</div>}
      <div style={{ padding: '12px 24px 0' }}>
        <TeamTabs value={view} onChange={setView} label={label} />
      </div>
      {view === 'analytics' ? (
        <RouteAnalytics route={route} label={label} />
      ) : (
        <div style={{ padding: '12px 24px', minWidth: 0 }}>
          <TeamToolbar label={label} t={t} />
          <div className="icard-list-toolbar">
            <span className="muted small">{t.count} {label} issue{t.count === 1 ? '' : 's'}</span>
            <IssueCardViewToggle value={cardView} onChange={setCardView} />
          </div>
          {!t.loading && t.rows.length === 0 && !t.err && <div className="card muted">No {label} issues match these filters.</div>}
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
          <TeamPager t={t} />
        </div>
      )}
      {openId && <ErrorBoundary><IssueDrawer issueId={openId} user={t.user} onClose={() => setOpenId(null)} onChanged={t.reload} onOpen={setOpenId} /></ErrorBoundary>}
    </div>
  );
}
