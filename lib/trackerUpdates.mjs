// Recent hub/ops updates that should rise to the top of operational tracker cards.
// A card stays highlighted for 24 hours after the latest qualifying update.
export const TRACKER_UPDATE_WINDOW_MS = 24 * 60 * 60 * 1000;

const EVENTS = [
  { field: 'layer1_response_time', label: 'Layer 1 response' },
  { field: 'layer2_response_time', label: 'Layer 2 response' },
  { field: 'layer3_response_time', label: 'Layer 3 response' },
  { field: 'completed_at', label: 'Ops completed', when: (e) => String(e.ops_status || '').toLowerCase() === 'completed' },
];

function validTime(value) {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

// Latest qualifying update for one escalation, or null when there is none.
export function trackerUpdate(e, now = Date.now()) {
  let latest = null;
  for (const event of EVENTS) {
    if (event.when && !event.when(e)) continue;
    const ms = validTime(e[event.field]);
    if (ms == null) continue;
    if (!latest || ms > latest.ms) latest = { ms, label: event.label };
  }
  if (!latest) return null;
  const age = now - latest.ms;
  return {
    at: new Date(latest.ms).toISOString(),
    label: latest.label,
    // Allow a small future skew from webhook/database clocks.
    recent: age <= TRACKER_UPDATE_WINDOW_MS && age >= -5 * 60 * 1000,
  };
}

// Stable sort: highlighted updates first, newest update first, then the API's existing order.
export function sortTrackerUpdates(rows, now = Date.now()) {
  return rows
    .map((row, index) => ({ row, index, update: row.tracker_update || trackerUpdate(row, now) }))
    .sort((a, b) => {
      const aRecent = a.update?.recent ? 1 : 0;
      const bRecent = b.update?.recent ? 1 : 0;
      if (aRecent !== bRecent) return bRecent - aRecent;
      if (aRecent && bRecent) {
        const aAt = a.update?.at || '';
        const bAt = b.update?.at || '';
        if (aAt !== bAt) return bAt.localeCompare(aAt);
      }
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}
