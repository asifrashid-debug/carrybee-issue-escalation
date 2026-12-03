'use client';

import { useEffect, useState } from 'react';
import IssueCard from '../../components/IssueCard';
import IssueDrawer from '../../components/IssueDrawer';
import EscalationForm from '../../components/EscalationForm';
import { mobileAnalytics } from './fixtures';

const issueId = 'CB-27-11-0042';

export default function MobileQaPage() {
  const [openId, setOpenId] = useState(null);
  useEffect(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.startsWith('/api/ops-issues') || url === '/api/tracker-badge') {
        const body = url === '/api/tracker-badge' ? { count: 0 } : { raised: [], viewer: 'admin@carrybee.com' };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      return original(input, init);
    };
    return () => { window.fetch = original; };
  }, []);
  return (
    <div>
      <div className="ph">
        <div>
          <div className="kicker">Tracker · mobile QA</div>
          <h1>Needs attention</h1>
          <p className="sub">Representative tracker content for checking phone layout, touch targets, navigation and the issue drawer.</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <button type="button" className="btn">Date range</button>
          <label className="search"><span aria-hidden="true">⌕</span><input type="search" placeholder="Search issue ID, consignment or merchant" aria-label="Search issues" style={{ border: 0, background: 'transparent', outline: 'none', flex: 1, minWidth: 0, font: 'inherit', color: 'inherit' }} /></label>
          <button type="button" className="btn">Filters</button>
          <button type="button" className="btn primary">Export</button>
        </div>
      </div>

      <div className="kpis">
        <div className="kpi"><div className="lab">Open issues</div><div className="num">128</div><div className="delta good">12 resolved today</div></div>
        <div className="kpi"><div className="lab">Awaiting response</div><div className="num">24</div><div className="delta bad">8 past SLA</div></div>
        <div className="kpi"><div className="lab">CM pick due</div><div className="num">7</div><div className="delta">Next 20 minutes</div></div>
        <div className="kpi"><div className="lab">Completed</div><div className="num">36</div><div className="delta good">This week</div></div>
      </div>

      <div className="chips" style={{ margin: '16px 0' }} role="group" aria-label="Tracker views">
        <button type="button" className="chip on">All issues <b>128</b></button>
        <button type="button" className="chip">My issues <b>12</b></button>
        <button type="button" className="chip">Pick failures <b>3</b></button>
        <button type="button" className="chip">Overdue <b>8</b></button>
      </div>

      <div className="icard-list-toolbar">
        <span className="muted small">128 issues in this view</span>
        <div className="icard-view-toggle"><button type="button" className="on">Cards</button><button type="button">Compact</button></div>
      </div>

      <div className="icard-list">
        <IssueCard
          issueId={issueId}
          title="Delivery delayed at Mirpur hub after missed dispatch"
          subtitle="Delivery Delay · Delayed delivery"
          meta="CB-20261127001 · Mirpur · ISD"
          priority={{ label: 'P1 · Critical', tone: 'p-urg' }}
          status={{ label: 'Open', tone: 'p-wait' }}
          tags={[{ label: 'MX' }, { label: 'CM' }]}
          urgency={{ label: 'Pick due in 4 min', tone: 'bad' }}
          nextAction={{ label: 'Next action', title: 'CM picked is required', detail: 'Assigned to Tanzim Iniat Islam', tone: 'warn' }}
          facts={[{ label: 'Raised', value: '12 min ago' }, { label: 'Pick due', value: '10:42 AM', tone: 'sla-bad' }, { label: 'Owner', value: 'Tanzim' }]}
          latestUpdate="Layer 1 response recorded by Mirpur hub."
          update={{ recent: true, label: 'Layer 1 response', at: '10:31 AM' }}
          owner={{ initials: 'TI', name: 'Tanzim Iniat Islam', label: 'CM owner' }}
          ageLabel="12m old"
          tools={<button type="button" className="btn sm">Copy ID</button>}
          onOpen={setOpenId}
        />
        <IssueCard
          issueId="CB-27-11-0041"
          title="Damaged parcel collected from Uttara hub"
          subtitle="Damage · Parcel damaged"
          meta="CB-20261127002 · Uttara · ISD"
          priority={{ label: 'P2 · Urgent', tone: 'p-crit' }}
          status={{ label: 'In Progress', tone: 'p-wait' }}
          urgency={{ label: 'On track', tone: 'good' }}
          nextAction={{ label: 'Next action', title: 'Record CM follow-up 1', detail: 'Due by 1:15 PM', tone: 'neutral' }}
          facts={[{ label: 'Raised', value: '1h ago' }, { label: 'Follow-up', value: 'Due 1:15 PM' }, { label: 'Owner', value: 'Nahid' }]}
          owner={{ initials: 'NN', name: 'Nuruzzaman Nahid', label: 'CM owner' }}
          ageLabel="1h old"
          compact
          onOpen={setOpenId}
        />
      </div>

      <div className="card mt" style={{ padding: '12px 8px 8px' }}>
        <div className="card-h" style={{ padding: '0 12px' }}><div><h2>Latest escalations</h2><small>Horizontal table scroll stays inside the card</small></div></div>
        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead><tr><th>Issue ID</th><th>Submitted</th><th>Zone</th><th>Hub</th><th>Category</th><th>Priority</th><th>Status</th></tr></thead>
            <tbody><tr><td className="mono">CB-27-11-0042</td><td>10:30 AM</td><td>ISD</td><td>Mirpur</td><td>Delivery Delay</td><td>P1</td><td>Open</td></tr></tbody>
          </table>
        </div>
      </div>

      <MobileAnalyticsFixture data={mobileAnalytics} />

      <div className="dm mt"><EscalationForm channel="MX" /></div>

      <IssueDrawer issueId={openId} user={{ email: 'admin@carrybee.com', role: 'admin', display_name: 'Admin' }} onClose={() => setOpenId(null)} onChanged={() => {}} onOpen={setOpenId} />
    </div>
  );
}

function MobileAnalyticsFixture({ data }) {
  return (
    <section className="mt" aria-label="Mobile analytics table fixture">
      <div className="card">
        <div className="card-h"><div><h2>Analytics tables</h2><small>Long labels and multiple columns must scroll inside the table</small></div></div>
        <div className="tbl-wrap" role="region" aria-label="Analytics preview" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">Zone</th><th scope="col">Issues</th><th scope="col">Open</th><th scope="col">Past target</th><th scope="col">On time</th></tr></thead>
            <tbody>{data.zones.map((z) => <tr key={z.label}><td>{z.label}</td><td className="mono">{z.total}</td><td className="mono">{z.open}</td><td className="mono">{z.late}</td><td className="mono">90%</td></tr>)}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
