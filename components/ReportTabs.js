'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { canOpenTab } from '../lib/access';
import { getMe } from './cw/meClient';

// Sub-tabs across the reporting pages, so moving between them is one click.
// Each link shows only if the viewer's role can open that page; with fewer than two, the bar is hidden.
export const REPORT_TABS = [
  { tab: 'analytics', href: '/analytics', label: 'Overview', icon: 'trend' },
  { tab: 'hubs', href: '/hubs', label: 'Hubs', icon: 'hub' },
  { tab: 'teams', href: '/teams', label: 'Teams & people', icon: 'team' },
  { tab: 'kam_analytics', href: '/kam/analytics', label: 'OPS-KAM', icon: 'kam' },
];

export default function ReportTabs() {
  const path = usePathname() || '/';
  const here = REPORT_TABS.find((t) => path === t.href);
  const [role, setRole] = useState(null);

  useEffect(() => {
    if (!here) return undefined;
    let live = true;
    getMe().then((d) => { if (live && d) setRole(d.role); }).catch(() => {});
    return () => { live = false; };
  }, [here]);

  if (!here || !role) return null;
  const links = REPORT_TABS.filter((t) => canOpenTab(role, t.tab));
  if (links.length < 2) return null;
  return (
    <nav className="report-tabs" aria-label="Reports">
      {links.map((t) => (
        <Link key={t.tab} href={t.href} className={t.tab === here.tab ? 'on' : ''} aria-current={t.tab === here.tab ? 'page' : undefined}>
          <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><use href={`#i-${t.icon}`} /></svg>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
