'use client';
import Link from 'next/link';

// Phone-only bottom tab bar (hidden above 760px by CSS): Today, Issues, Raise, OPS-KAM and Menu.
// Each tab shows only when the signed-in role can open that page (links come from navFor(role)).
// Menu opens the same drawer as the header button.
const TABS = [
  { tab: 'overview', label: 'Today', icon: 'zone' },
  { tab: 'tracker', label: 'Issues', icon: 'escalation', badge: 'tracker' },
  { tab: 'raise', label: 'Raise' },
  { tab: 'kam_issues', label: 'OPS-KAM', icon: 'shield', badge: 'kam_issues' },
];

export default function MobileTabBar({ links = [], activeTab, counts = {}, menuOpen = false, onMenu }) {
  const byTab = Object.fromEntries(links.map((l) => [l.tab, l]));
  // Raise opens the form this role can use: MX form first, then the KAM form.
  const raise = byTab.mx_form || byTab.kam_form || null;
  const items = TABS.map((t) => {
    if (t.tab === 'raise') return raise ? { ...t, href: raise.href, on: activeTab === raise.tab, raise: true } : null;
    const l = byTab[t.tab];
    return l ? { ...t, href: l.href, on: activeTab === t.tab, n: counts[t.badge] || 0 } : null;
  }).filter(Boolean);
  if (!items.length) return null;

  return (
    <nav className="tabbar" aria-label="Quick pages">
      {items.map((t) => (
        <Link key={t.tab} href={t.href} className={`tabbar-it${t.on ? ' on' : ''}${t.raise ? ' raise' : ''}`} aria-current={t.on ? 'page' : undefined}>
          <span className="tabbar-ic" aria-hidden="true">
            {t.raise
              ? <svg className="ic" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
              : <svg className="ic" viewBox="0 0 24 24"><use href={`#i-${t.icon}`} /></svg>}
            {t.n > 0 && <span className="tabbar-dot">{t.n > 99 ? '99+' : t.n}</span>}
          </span>
          <span className="tabbar-lab">{t.label}</span>
        </Link>
      ))}
      <button type="button" className={`tabbar-it${menuOpen ? ' on' : ''}`} onClick={onMenu} aria-label="All pages" aria-expanded={menuOpen}>
        <span className="tabbar-ic" aria-hidden="true"><svg className="ic" viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16" /></svg></span>
        <span className="tabbar-lab">Menu</span>
      </button>
    </nav>
  );
}
