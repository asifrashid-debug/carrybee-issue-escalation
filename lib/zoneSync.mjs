// Zone sync (ISD & CTG hub sheets): shared constants and helpers.
//
// The OSD master sheet and the 8 OSD division sheets keep their existing pipelines
// (/api/webhook/sheet, /api/webhook/division-sheet, /api/divisions/*). This module covers the
// two non-OSD hub sheets whose rows mirror escalations.zone, so their sync follows the
// five-point zone spec (see docs/zone-sync.md):
//   1. tracker -> DB -> DB pushes row values into the sheet   (/api/zones/feed)
//   2. sheet Q,R,S,T,AA,AB -> DB -> tracker                   (/api/webhook/zone-sheet)
//   3. AG:AI calculated in DB -> pushed to the sheet          (refresh planner `derived`)
//   4. AK:AM from DB layer times -> sheet                     (cron + refresh + pushFields)
//   5. U calculated in DB -> sheet                            (cron zone-response-times)

import { sheetIdForZone } from './sheets.js';

// The zones whose hub sheets run zone-sync. OSD is deliberately absent: its master sheet
// already has its own webhook/reconcile pipeline.
export const ZONE_SYNC_ZONES = ['ISD', 'CTG'];

// category_master SLA column per zone, in DAYS (converted to hours by callers).
export const ZONE_SLA_COL = { ISD: 'sla_isd', OSD: 'sla_osd', CTG: 'sla_ctg' };

export function isZoneSyncZone(zone) {
  return ZONE_SYNC_ZONES.includes(zone);
}

// Spreadsheet id for a zone-sync zone, from sheet_configs (supabase) / SHEET_* env.
export function zoneSheetId(zone) {
  return isZoneSyncZone(zone) ? sheetIdForZone(zone) : null;
}
