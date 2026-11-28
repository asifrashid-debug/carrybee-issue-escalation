// Category routing (category_master.routing_sheet) and zone SLA. Pure rules: no network, no database.
// Used by the KAM and MX forms, the escalation API and the tests (tests/categoryRouting.test.mjs).
//
// routing_sheet values (from the Category List, 28 Nov 2026):
//   HUB, IR, Central Sort, TNL  -> the send box for that destination is ticked by the rule and locked.
//   Tech, Accounts, KAM          -> no destination sheet; the responder ticks the boxes (at least one).

export const ROUTING_SHEETS = ['HUB', 'IR', 'Central Sort', 'TNL', 'Tech', 'Accounts', 'KAM'];

// Routing value -> the route key used by routesFromBody (route_hub, route_ir, ...).
const LOCKED_BOX = { HUB: 'hub', IR: 'ir', 'Central Sort': 'central_sort', TNL: 'tnl' };

// Zone -> SLA column in category_master (days from the raised time).
export const ZONE_SLA_COLUMN = { ISD: 'sla_isd', OSD: 'sla_osd', CTG: 'sla_ctg' };

export const NO_ROUTES = Object.freeze({ hub: false, ir: false, central_sort: false, tnl: false });

// The route key a sub category is locked to, or null when the responder ticks the boxes.
export function lockedBox(routingSheet) {
  return Object.prototype.hasOwnProperty.call(LOCKED_BOX, routingSheet) ? LOCKED_BOX[routingSheet] : null;
}

// Routes for one issue.
// Locked sub category: only its box is ticked, whatever was sent (the server does not trust the client).
// Otherwise: the responder's ticks, exactly as sent. The caller checks that at least one box is ticked.
export function routesForCategory(routingSheet, requested = {}) {
  const key = lockedBox(routingSheet);
  if (key) return { routes: { ...NO_ROUTES, [key]: true }, locked: key };
  return {
    routes: {
      hub: requested.hub === true,
      ir: requested.ir === true,
      central_sort: requested.central_sort === true,
      tnl: requested.tnl === true,
    },
    locked: null,
  };
}

// SLA days for a zone from a category_master row, or null when the row has no value for that zone.
export function zoneSlaDays(row, zone) {
  const col = ZONE_SLA_COLUMN[zone];
  const n = col && row ? Number(row[col]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}
