'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

import { navFor } from '../lib/access';
import { buildSideNav } from '../lib/navGroups.mjs';
import SideNav from './SideNav';
import NotificationBell from './NotificationBell';
import MobileTabBar from './MobileTabBar';
import { getMe } from './cw/meClient';
import { useOpsBadge } from './useOpsBadge';
import { useTrackerBadge } from './useTrackerBadge';
import { useVisibleInterval } from './cw/useVisibleInterval';

// One formatter for the header clock, built once instead of on every tick.
const clockFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', hour12: false });

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '—';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

// Demo header: logo left, icon buttons and initials-only sign-out on the right, sidebar on the left (groups open a flyout).
// Logic is unchanged: theme is saved in localStorage 'cb-theme' (light is the default); sign-out uses the server route.
export default function AppHeader() {
  const path = usePathname() || '/';
  const [theme, setTheme] = useState('light');
  const [me, setMe] = useState(null);
  const [now, setNow] = useState('');
  // Drawer: collapsed to an icon rail on desktop (saved in localStorage 'cb-drawer'); overlay open on phones.
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const links = useMemo(() => me ? navFor(me.role) : [], [me?.role]);
  // New Ops Issues for this viewer (Raised and not yet seen). Only for users who can open the Ops-KAM tab.
  const opsEnabled = !!me && links.some((l) => l.tab === 'kam_issues');
  const opsCount = useOpsBadge(opsEnabled);
  // Tracker badge: MX issues named to this viewer with a Layer 1/2/3 response. Its own rule and seen list.
  const trackerEnabled = !!me && links.some((l) => l.tab === 'tracker');
  const trackerCount = useTrackerBadge(trackerEnabled, me?.email);

  useEffect(() => {
    if (path === '/login') return undefined; // signed-out page: no /api/me call (it would return 401)
    let cancelled = false;
    getMe()
      .then((d) => { if (!cancelled && d) setMe(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [path]);

  useEffect(() => {
    try { setCollapsed(localStorage.getItem('cb-drawer') === 'closed'); } catch (e) { /* storage unavailable: open */ }
  }, []);

  // CSS reads these on <html>: data-drawer (desktop open or closed) and data-menu (phone overlay open or closed)
  useEffect(() => {
    document.documentElement.dataset.drawer = collapsed ? 'closed' : 'open';
    document.documentElement.dataset.menu = mobileOpen ? 'open' : 'closed';
  }, [collapsed, mobileOpen]);

  const tick = () => setNow(clockFmt.format(new Date()));
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
    tick();
  }, []);
  // The clock only needs updating while the tab is visible. Local only (no request), so it keeps time when idle.
  useVisibleInterval(tick, 30000, true, { slowWhenIdle: false });

  // On phones the button opens or closes the overlay; on desktop it collapses or opens the drawer.
  function toggleMenu() {
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches) {
      setMobileOpen((v) => !v);
      return;
    }
    const next = !collapsed;
    setCollapsed(next);
    try { localStorage.setItem('cb-drawer', next ? 'closed' : 'open'); } catch (e) { /* storage unavailable */ }
  }

  function toggleTheme() {
    const next = theme === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('cb-theme', next); } catch (e) { /* storage unavailable: keep in-memory choice */ }
    setTheme(next);
  }

  async function signOut() {
    try {
      await fetch('/api/auth/signout', { method: 'POST' });
    } catch (e) { /* still leave the app; the server route clears the session cookies */ }
    window.location.href = '/login';
  }

  const name = me ? (me.display_name || me.email) : '';
  const groups = useMemo(() => buildSideNav(links), [links]);
  const activeTab = useMemo(() => {
    if (path === '/') return 'tracker';
    const hit = links.find((l) => l.href !== '/' && (path === l.href || path.startsWith(l.href + '/')));
    return hit ? hit.tab : null;
  }, [path, links]);

  if (path === '/login') return null;

  return (
    <>
      <header className="hdr">
        <div className="hdrbar">
          <button type="button" className="ibtn hdr-menu" onClick={toggleMenu} aria-label="Open menu" title="Open menu">
            <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
          <div className="brand">
            <Link href="/dashboard" aria-label="CarryBee home">
              <img className="logo logo-on-dark" src="/brand/logo-on-dark.png" alt="CarryBee" width="688" height="237" />
              <img className="logo logo-on-light" src="/brand/logo-on-light.png" alt="CarryBee" width="1423" height="369" fetchPriority="high" />
            </Link>
          </div>
          <div className="tools">
            <span className="time" aria-live="off">Dhaka {now}</span>
            {links.length > 0 && <NotificationBell />}
            <button type="button" className="ibtn" onClick={toggleTheme} aria-label={theme === 'light' ? 'Dark mode' : 'Light mode'} aria-pressed={theme === 'dark'} title={theme === 'light' ? 'Dark mode' : 'Light mode'}>
              <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: theme === 'light' ? '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>' : '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' }} />
            </button>
          </div>
        </div>
      </header>

      {groups.length > 0 && (
        <SideNav
          groups={groups}
          activeTab={activeTab}
          counts={{ tracker: trackerCount, kam_issues: activeTab !== 'kam_issues' ? opsCount : 0 }}
          user={me ? { name, email: me.email, initials: initials(name) } : null}
          collapsed={collapsed}
          mobileOpen={mobileOpen}
          onToggle={toggleMenu}
          onCloseMobile={() => setMobileOpen(false)}
          onSignOut={signOut}
        />
      )}
      {groups.length > 0 && (
        <MobileTabBar
          links={links}
          activeTab={activeTab}
          counts={{ tracker: trackerCount, kam_issues: activeTab !== 'kam_issues' ? opsCount : 0 }}
          menuOpen={mobileOpen}
          onMenu={() => setMobileOpen((v) => !v)}
        />
      )}
    </>
  );
}
