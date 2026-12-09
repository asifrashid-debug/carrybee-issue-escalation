'use client';
import CopyButton from './CopyButton';
import { escalatedLabel } from '../lib/escalateTo.mjs';
import { consignmentView } from '../lib/reescalationIdentity.mjs';
import { sla, pickLine, fbText, trackerCardNext, cardStatus } from '../lib/trackerCard.mjs';

// Table layout for the escalation lists (Tracker, IR, Central Sort, TNL), from the redesign board.
// One row per issue: priority, issue and merchant, category, hub, what it is waiting on, SLA, channel
// and the row's actions. Clicking a row (or Enter on it) opens the issue; controls inside the row stop
// their own clicks. Status, SLA and "waiting on" use the same helpers as the cards (lib/trackerCard.mjs),
// so the table and the cards never disagree. Phones get the cards instead (see useListLayout).

const AVATARS = 5;
function merchantInitials(name) {
  const words = String(name || '').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return words.slice(0, 2).map((w) => [...w][0]).join('').toUpperCase();
}
function avatarTone(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % AVATARS;
}

// The SLA cell: a short pill and the full rule text under it.
export function slaCell(e, s, status) {
  if (status.kind === 'resolved') return { tone: 'good', label: status.label === 'Resolved' ? 'Resolved' : 'Auto resolved', text: '' };
  if (status.tone === 'p-breach') return { tone: 'bad', label: 'Overdue', text: status.kind === 'other' ? s.text : status.label };
  if (s.state === 'risk' || status.tone === 'p-wait') return { tone: 'warn', label: 'Due soon', text: s.text };
  return { tone: 'ok', label: 'On track', text: s.text };
}

// Who or what the issue is waiting on, in a few words, with an icon.
export function waitingOn(e, next) {
  if (e.escalated_to) return { icon: 'layers', tone: 'slate', text: `${escalatedLabel(e.escalated_to)} team` };
  if (next.label === 'KAM feedback' || /KAM feedback/i.test(next.title)) return { icon: 'feedback', tone: 'blue', text: 'KAM feedback' };
  if (next.label === 'Ops response' || next.title === 'Awaiting hub response') return { icon: 'hub', tone: 'violet', text: 'Hub first comment' };
  if (/pick/i.test(next.title)) return { icon: 'pick', tone: 'amber', text: 'CM pick' };
  if (next.tone === 'good') return { icon: 'resolved', tone: 'green', text: 'Nothing · closed' };
  if (next.title === 'Review completed issue') return { icon: 'feedback', tone: 'blue', text: 'KAM review' };
  if (next.title === 'Resolution in progress') return { icon: 'hub', tone: 'violet', text: 'Hub resolution' };
  return { icon: 'sla', tone: next.tone === 'bad' ? 'red' : 'violet', text: next.title };
}

export default function TrackerTable({
  rows,
  onOpen,
  selectable = false,
  selected,
  onToggle,
  onTogglePage,
  allSelected = false,
  seenUpdates = {},
  actions,
  extra = null, // { title, render(e) } — one route-specific column (IR status, Ops status)
  label = 'Escalation queue',
  id,
}) {
  return (
    <div className="card tt-card">
      <div className="tt-scroll">
        <table className="tt" aria-label={label} id={id}>
          <thead>
            <tr>
              {selectable && (
                <th className="tt-sel"><input type="checkbox" aria-label="Select every issue on this page" checked={allSelected} onChange={onTogglePage} /></th>
              )}
              <th>Pri</th>
              <th>Issue · merchant</th>
              <th>Category</th>
              <th>Hub</th>
              <th>Waiting on</th>
              <th>SLA</th>
              {extra && <th>{extra.title}</th>}
              <th>Channel</th>
              <th className="tt-act-h"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => {
              const s = sla(e);
              const status = cardStatus(e, s);
              const next = trackerCardNext(e, s, pickLine(e), fbText(e));
              const w = waitingOn(e, next);
              const sc = slaCell(e, s, status);
              const cn = consignmentView(e.consignment_id, e.concern_hub);
              const named = !!e.merchant_name;
              const isNew = !!e.tracker_update?.recent && !(seenUpdates[e.issue_id] && e.tracker_update.at && seenUpdates[e.issue_id] >= e.tracker_update.at);
              const on = selectable && selected?.has(e.issue_id);
              const open = () => onOpen(e.issue_id);
              return (
                <tr
                  key={e.issue_id}
                  className={`${on ? 'sel' : ''}${isNew ? ' upd' : ''}${status.tone === 'p-breach' ? ' late' : ''}`.trim() || undefined}
                  tabIndex={0}
                  aria-label={`Open ${e.issue_id}`}
                  onClick={open}
                  onKeyDown={(ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); open(); } }}
                >
                  {selectable && (
                    <td className="tt-sel" onClick={(ev) => ev.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ${e.issue_id}`} checked={!!on} onChange={() => onToggle(e.issue_id)} />
                    </td>
                  )}
                  <td><span className={`tt-pri tt-${(e.priority_scale || 'P4').toLowerCase()}`}>{e.priority_scale || '—'}</span></td>
                  <td>
                    <div className="tt-who">
                      <span className={`tt-av${named ? ` av-${avatarTone(e.merchant_name)}` : ' av-none'}`} aria-hidden="true">{named ? merchantInitials(e.merchant_name) : '?'}</span>
                      <div className="tt-who-t">
                        <span className="tt-id mono">{e.issue_id}{isNew && <span className="tt-new" title={`${e.tracker_update.label} · ${e.tracker_update.at}`}>New</span>}</span>
                        <span className={named ? 'tt-m' : 'tt-m none'}>{named ? e.merchant_name : 'No merchant name'}</span>
                        {cn.invalid
                          ? <span className="tt-cn bad">Consignment ID needs correction</span>
                          : cn.value && <span className="tt-cn mono">{cn.value}<CopyButton text={cn.value} label="Copy consignment ID" /></span>}
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="tt-cat">
                      <span className="tt-ic" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><use href="#i-category" /></svg></span>
                      <span className="tt-2"><span>{e.issue_category || 'Uncategorised'}</span>{e.issue_sub_category && <small>{e.issue_sub_category}</small>}</span>
                    </div>
                  </td>
                  <td><span className="tt-2"><span>{e.concern_hub || '—'}</span><small>{e.zone || '—'}</small></span></td>
                  <td>
                    <div className="tt-wait">
                      <span className={`tt-ic tone-${w.tone}`} aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><use href={`#i-${w.icon}`} /></svg></span>
                      <span>{w.text}</span>
                    </div>
                  </td>
                  <td>
                    <span className="tt-2">
                      <span className={`tt-sla ${sc.tone}`}><svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-sla" /></svg>{sc.label}</span>
                      {sc.text && <small className="tt-sla-t" title={sc.text}>{sc.text}</small>}
                    </span>
                  </td>
                  {extra && <td>{extra.render(e)}</td>}
                  <td>
                    <span className="tt-chs">
                      {e.channel && <span className={`tt-ch ch-${String(e.channel).toLowerCase()}`}>{e.channel}</span>}
                    </span>
                  </td>
                  <td className="tt-act" onClick={(ev) => ev.stopPropagation()} onKeyDown={(ev) => ev.stopPropagation()}>
                    <div className="tt-act-in">{actions ? actions(e) : null}</div>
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
