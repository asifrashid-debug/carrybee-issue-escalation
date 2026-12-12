// Who is on an escalation, for the issue drawer's People card and the "Issue raised" activity line.
// Pure, unit-tested in tests/drawerPeople.test.mjs.
//
// KAM form: kam_name is the KAM who raised it (their account name).
// MX form:  email is the MX member who raised it; kam_name is the merchant's KAM from the business
//           master, or 'CM' when the merchant has no KAM. MX → CM issues also name the CM who picked
//           them (cm_owner_name), and MX → KAM issues name the assigned KAM the same way.
const clean = (v) => String(v ?? '').trim();
const isMx = (e) => clean(e?.channel).toUpperCase() === 'MX';
const isCm = (e) => !!e?.cm_assigned || clean(e?.kam_name).toUpperCase() === 'CM';

export function drawerPeople(e) {
  if (!e) return [];
  if (!isMx(e)) {
    return [{ name: clean(e.kam_name) || clean(e.email) || 'KAM', role: 'Raised by', tone: 'violet' }];
  }
  const raiser = clean(e.email) ? [{ name: clean(e.email), role: 'Raised by (MX form)', tone: 'slate' }] : [];
  if (isCm(e)) {
    return [
      { name: 'CM', role: 'Assigned to', tone: 'violet' },
      ...raiser,
      { name: clean(e.cm_owner_name) || clean(e.cm_owner_email) || 'CM queue', role: 'CM owner', tone: 'blue' },
    ];
  }
  return [
    { name: 'KAM', role: 'Assigned to', tone: 'violet' },
    ...raiser,
    { name: clean(e.kam_name) || 'No KAM found', role: 'Assigned KAM', tone: 'blue' },
  ];
}

// "MX · raiser@… · assigned to KAM Name" — who raised it, and for MX who it went to.
export function raisedByMeta(e) {
  if (!e) return '—';
  if (!isMx(e)) return `${clean(e.channel) || '—'} · ${clean(e.kam_name) || clean(e.email) || '—'}`;
  const who = clean(e.email) || '—';
  const to = isCm(e) ? 'assigned to CM' : clean(e.kam_name) ? `assigned to KAM ${clean(e.kam_name)}` : 'no KAM found';
  return `MX · ${who} · ${to}`;
}
