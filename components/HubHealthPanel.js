'use client';
import { useMemo, useState } from 'react';
import Tile from './cw/Tile';
import { fmtN } from './cw/format';
import { hubHealth, HUB_CONTACTS } from '../lib/hubHealth.mjs';

const SHOW = 8;

// Admin > Hub Master: gaps in the hub master that slow an escalation down.
// C/P/I/O letters are the four routing contacts; a red letter is a missing one.
// Clicking a hub name filters the hub table to it (onPick).
export default function HubHealthPanel({ hubs, onPick }) {
  const h = useMemo(() => hubHealth(hubs), [hubs]);
  const [all, setAll] = useState(false);
  if (!h.total) return null;
  const list = all ? h.missingContacts : h.missingContacts.slice(0, SHOW);
  const pick = (name) => onPick && onPick(name);

  return (
    <section className="hub-health" aria-label="Hub data health">
      <div className="card-h" style={{ marginBottom: 12 }}>
        <div className="ch-title"><Tile icon="shield" tone="amber" size="sm" /><div><h2>Hub data health</h2><small>Gaps that slow an escalation down · {fmtN(h.healthy)} of {fmtN(h.total)} active hubs complete</small></div></div>
      </div>

      <div className="hh-stats">
        <div className={`hh-stat${h.missingContacts.length ? ' bad' : ''}`}><b>{fmtN(h.missingContacts.length)}</b><span>hubs missing a contact</span>
          <small>{HUB_CONTACTS.map((c) => `${c.short} ${fmtN(h.missingByContact[c.key])}`).join(' · ')}</small></div>
        <div className={`hh-stat${h.duplicates.length ? ' warn' : ''}`}><b>{fmtN(h.duplicates.length)}</b><span>likely duplicate names</span><small>same name once spaces, case and “Hub” are ignored</small></div>
        <div className={`hh-stat${h.leadTbd.length ? ' warn' : ''}`}><b>{fmtN(h.leadTbd.length)}</b><span>regional lead TBD</span><small>empty or a placeholder</small></div>
      </div>

      {h.missingContacts.length > 0 && (
        <div className="hh-block">
          <div className="hh-head"><span>Missing contacts</span><span className="hh-key" aria-hidden="true">{HUB_CONTACTS.map((c) => `${c.short} ${c.label}`).join(' · ')}</span></div>
          <ul className="hh-list">
            {list.map((x) => (
              <li key={x.hub_name}>
                <button type="button" className="hh-name" onClick={() => pick(x.hub_name)} title="Show this hub in the table">{x.hub_name}</button>
                <span className="muted hh-zone">{x.zone || '—'}</span>
                <span className="hh-letters" aria-label={`Missing: ${x.missing.map((k) => HUB_CONTACTS.find((c) => c.key === k).label).join(', ')}`}>
                  {HUB_CONTACTS.map((c) => <i key={c.key} className={x.missing.includes(c.key) ? 'miss' : ''} title={`${c.label}${x.missing.includes(c.key) ? ' missing' : ' set'}`}>{c.short}</i>)}
                </span>
              </li>
            ))}
          </ul>
          {h.missingContacts.length > SHOW && (
            <button type="button" className="btn hh-more" onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${fmtN(h.missingContacts.length)}`}</button>
          )}
        </div>
      )}

      {(h.duplicates.length > 0 || h.leadTbd.length > 0) && (
        <div className="hh-cols">
          {h.duplicates.length > 0 && (
            <div className="hh-block">
              <div className="hh-head"><span>Likely duplicates</span></div>
              <div className="hh-chips">
                {h.duplicates.slice(0, 12).map((g) => (
                  <span key={g.join('|')} className="hh-chip">{g.map((n, i) => <span key={n}>{i > 0 && <span className="muted" aria-hidden="true"> · </span>}<button type="button" onClick={() => pick(n)}>{n}</button></span>)}</span>
                ))}
              </div>
            </div>
          )}
          {h.leadTbd.length > 0 && (
            <div className="hh-block">
              <div className="hh-head"><span>Regional lead TBD</span></div>
              <div className="hh-chips">
                {h.leadTbd.slice(0, 12).map((x) => <span key={x.hub_name} className="hh-chip"><button type="button" onClick={() => pick(x.hub_name)}>{x.hub_name}</button></span>)}
                {h.leadTbd.length > 12 && <span className="muted" style={{ fontSize: 12 }}>+{fmtN(h.leadTbd.length - 12)} more</span>}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
