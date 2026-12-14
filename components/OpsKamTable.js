'use client';
import CopyButton from './CopyButton';
import { shortDhaka } from './TrackerDrawerUI';

// Table layout for the Ops-KAM list. Same look as the KAM-OPS table (components/TrackerTable.js, .tt classes).
// One row per issue: issue and merchant, category, hub, status, the three SLAs, raised time and the Pick button.
// The SLA cells use the same facts as the cards (opsCardFacts in KamIssues.js), so the two never disagree.
// Clicking a row (or Enter on it) opens the issue; the Pick button and the bulk checkbox stop their own click.

const TONE = { 'sla-ok': 'good', 'sla-bad': 'bad', 'sla-warn': 'warn' };

function SlaCell({ fact }) {
  return <span className={`tt-sla ${TONE[fact.tone] || 'ok'}`}>{fact.value}</span>;
}

export default function OpsKamTable({ rows, onOpen, statusPill, cardBusy, onPick, selected, onToggle, canSelect, allSelected = false, someSelected = false, onTogglePage }) {
  const selectable = Boolean(onToggle && canSelect);
  return (
    <div className="card tt-card">
      <div className="tt-scroll">
        <table className="tt" aria-label="Ops issues">
          <thead>
            <tr>
              {selectable && (
                <th className="tt-sel">
                  {onTogglePage
                    ? <input type="checkbox" aria-label="Select every issue on this page" title="Select all" checked={allSelected} ref={(el) => { if (el) el.indeterminate = someSelected; }} onChange={onTogglePage} />
                    : <span className="sr-only">Select</span>}
                </th>
              )}
              <th>Issue · merchant</th>
              <th>Category</th>
              <th>Hub</th>
              <th>Status</th>
              <th>Pick SLA</th>
              <th>KAM feedback</th>
              <th>Close SLA</th>
              <th>Raised</th>
              <th className="tt-act-h"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ issue: i, facts, late, consignment }) => {
              const open = () => onOpen(i);
              const on = selectable && selected?.has(i.issue_id);
              return (
                <tr
                  key={i.issue_id}
                  className={`${on ? 'sel' : ''}${late ? ' late' : ''}`.trim() || undefined}
                  tabIndex={0}
                  aria-label={`Open ${i.issue_id}`}
                  onClick={open}
                  onKeyDown={(ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); open(); } }}
                >
                  {selectable && (
                    <td className="tt-sel" onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                      {canSelect(i) && <input type="checkbox" aria-label={`Select ${i.issue_id}`} checked={!!on} onChange={() => onToggle(i.issue_id)} />}
                    </td>
                  )}
                  <td>
                    <span className="tt-2">
                      <span className="tt-id mono">{i.issue_id}</span>
                      <span className={i.merchant_name ? 'tt-m' : 'tt-m none'}>{i.merchant_name || 'No merchant name'}</span>
                      {consignment.invalid
                        ? <span className="tt-cn bad">Consignment ID needs correction</span>
                        : consignment.value && <span className="tt-cn mono" onClick={(ev) => ev.stopPropagation()}>{consignment.value}<CopyButton text={consignment.value} label="Copy consignment ID" /></span>}
                    </span>
                  </td>
                  <td><span className="tt-2"><span>{i.issue_category || 'Category to be uploaded'}</span>{i.issue_sub_category && <small>{i.issue_sub_category}</small>}</span></td>
                  <td><span className="tt-2"><span>{i.hub_name || 'Hub not set'}</span><small>{i.zone || '—'}</small></span></td>
                  <td><span className={`pill ${statusPill[i.issue_status] || 'p-res'}`}>{i.issue_status || 'No status'}</span></td>
                  <td><SlaCell fact={facts[0]} /></td>
                  <td><SlaCell fact={facts[2]} /></td>
                  <td><SlaCell fact={facts[1]} /></td>
                  <td><small className="tt-sla-t">{i.raised_at ? shortDhaka(i.raised_at) : '—'}</small></td>
                  <td className="tt-act" onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                    <div className="tt-act-in">
                      {i.can_manage && i.issue_status === 'Raised' && (
                        <button type="button" className="btn sm primary" disabled={cardBusy === i.issue_id} onClick={() => onPick(i)}>
                          {cardBusy === i.issue_id ? 'Picking…' : 'Pick'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
