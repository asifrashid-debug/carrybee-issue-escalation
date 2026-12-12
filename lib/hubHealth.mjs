// Hub data health for Admin > Hub Master: the gaps in hub_master that slow an escalation down.
// Pure: takes the hub rows from /api/masters, returns counts and lists. Inactive hubs are left out.

// The contacts an escalation is routed to. Short letters are what the panel shows per hub.
export const HUB_CONTACTS = [
  { key: 'cluster_lead', short: 'C', label: 'Cluster lead' },
  { key: 'pickup_poc', short: 'P', label: 'Pickup POC' },
  { key: 'inbound_poc', short: 'I', label: 'Inbound POC' },
  { key: 'outbound_poc', short: 'O', label: 'Outbound POC' },
];

const PLACEHOLDER = new Set(['', '-', '--', 'na', 'n/a', 'tbd', 'tba', 'none', 'null', 'nil', '0']);

// Empty, or a placeholder such as "TBD" or "N/A".
export function isBlank(v) {
  return PLACEHOLDER.has(String(v ?? '').trim().toLowerCase());
}

// "Mirpur-1 Hub", "mirpur 1" and "MIRPUR1 (DC)" all become "mirpur1".
export function hubKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/\((.*?)\)/g, ' ')
    .replace(/\b(hub|dc|point|branch)\b/g, ' ')
    .replace(/[^a-z0-9]/g, '');
}

export function hubHealth(hubs = []) {
  const active = hubs.filter((h) => h && h.hub_name && h.is_active !== false);
  const missingContacts = [];
  const leadTbd = [];
  const byKey = new Map();

  for (const h of active) {
    const missing = HUB_CONTACTS.filter((c) => isBlank(h[c.key])).map((c) => c.key);
    if (missing.length) missingContacts.push({ hub_name: h.hub_name, zone: h.zone || null, missing });
    if (isBlank(h.regional_lead)) leadTbd.push({ hub_name: h.hub_name, zone: h.zone || null });
    const key = hubKey(h.hub_name);
    if (key) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(h.hub_name);
    }
  }

  missingContacts.sort((a, b) => b.missing.length - a.missing.length || a.hub_name.localeCompare(b.hub_name));
  leadTbd.sort((a, b) => a.hub_name.localeCompare(b.hub_name));
  const duplicates = [...byKey.values()]
    .filter((names) => names.length > 1)
    .map((names) => [...names].sort((a, b) => a.localeCompare(b)))
    .sort((a, b) => a[0].localeCompare(b[0]));

  const flagged = new Set([
    ...missingContacts.map((x) => x.hub_name),
    ...leadTbd.map((x) => x.hub_name),
    ...duplicates.flat(),
  ]);

  return {
    total: active.length,
    healthy: active.length - flagged.size,
    missingContacts,
    missingByContact: Object.fromEntries(HUB_CONTACTS.map((c) => [c.key, missingContacts.filter((x) => x.missing.includes(c.key)).length])),
    leadTbd,
    duplicates,
  };
}
