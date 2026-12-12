// Category routing (category_master.routing_sheet) and zone SLA. Pure rules: no network, no database.
// Used by the KAM and MX forms, the escalation API and the tests (tests/categoryRouting.test.mjs).
//
// routing_sheet values (Category List, 5 Dec 2026):
//   HUB, LMH, FMH, IR, Central Sort, TNL  -> the send box for that destination is ticked by the rule and locked.
//     LMH (Last Mile) and FMH (Pickup hub) both lock the HUB box; the distinct value tells the
//     form which Hive lookup the CarryBee Hive to Tracker extension runs (Last Mile / Pickup hub).
//   Tech, Accounts, KAM          -> no destination sheet; the responder ticks the boxes (at least one).

export const ROUTING_SHEETS = ['HUB', 'LMH', 'FMH', 'IR', 'Central Sort', 'TNL', 'Tech', 'Accounts', 'KAM'];

// Routing value -> the route key used by routesFromBody (route_hub, route_ir, ...).
const LOCKED_BOX = { HUB: 'hub', LMH: 'hub', FMH: 'hub', IR: 'ir', 'Central Sort': 'central_sort', TNL: 'tnl' };

// The "Pickup Request" issue category. On the KAM form it adds a merchant box, and for every form
// the Concern Hub is looked up as the parcel's Pickup hub, whatever the sub category.
export const PICKUP_REQUEST_CATEGORY = 'Pickup Request';

export function isPickupRequest(category) {
  return typeof category === 'string' && category.trim() === PICKUP_REQUEST_CATEGORY;
}

// Which Hive lookup the extension runs: 'lmh' (Last Mile), 'fmh' (Pickup hub) or null for the
// plain current-hub lookup. The Pickup Request category always means the Pickup hub, even before a
// sub category is chosen and for its Central Sort sub category. Otherwise the routing value decides
// (LMH, FMH; everything else, including HUB, is the plain lookup).
export function lookupModeFor(routingSheet, category) {
  if (isPickupRequest(category)) return 'fmh';
  if (routingSheet === 'LMH') return 'lmh';
  if (routingSheet === 'FMH') return 'fmh';
  return null;
}

// KAM form: does this category take a merchant name or business ID? (Pickup Request only.)
export function kamTakesMerchant(category) {
  return isPickupRequest(category);
}

// What a KAM issue must identify. Pickup Request: a Consignment ID, a merchant, or both (as on the
// MX form). Every other category: the Consignment ID. Returns an error message or null.
export function kamParcelError(category, consignmentId, merchantName) {
  const cons = typeof consignmentId === 'string' ? consignmentId.trim() : '';
  const merchant = typeof merchantName === 'string' ? merchantName.trim() : '';
  if (kamTakesMerchant(category)) {
    return cons || merchant ? null : 'Consignment ID and Merchant name cannot both be empty. Provide at least one.';
  }
  return cons ? null : 'Consignment ID is required.';
}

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
