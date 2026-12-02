import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { requireUser } from '../../../lib/session';
import { loadScope } from '../../../lib/visibility';
import { capSeenMap, trackerItems, exactUnseenTrackerCount, unseenTrackerCount, viewerKamNames, KAM_BADGE_ROLES, trackerBadgeFilter, trackerNamePattern } from '../../../lib/trackerBadge.mjs';
import { TRACKER_ROUTE_OR } from '../../../lib/irEscalation.mjs';
export const dynamic = 'force-dynamic';

const COLS = 'issue_id,email,channel,kam_name,cm_owner_email,layer1_response,layer2_response,layer3_response';
const SEEN_BATCH = 200;
const EXACT_COUNT_LIMIT = 500;

function sanitizeSeenMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [id, fingerprint] of Object.entries(value)) {
    if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && typeof fingerprint === 'string' && /^[a-f0-9]{1,8}$/i.test(fingerprint)) {
      out[id] = fingerprint;
    }
  }
  return capSeenMap(out);
}

function badgeQuery(sb, select, ors, options) {
  return sb.from('escalations').select(select, options)
    .eq('channel', 'MX')
    .eq('is_archived', false)
    .or(trackerBadgeFilter(ors, TRACKER_ROUTE_OR));
}

// Tracker badge for the signed-in viewer. PostgREST counts all matching rows; only up
// to 200 recently seen rows are fetched so changed response fingerprints can re-alert.
async function handleBadge(req) {
  const { user, response } = await requireUser();
  if (response) return response;

  let seen = {};
  if (req.method === 'POST') {
    try {
      const body = await req.json();
      seen = sanitizeSeenMap(body?.seen);
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }
  }

  const sb = supabaseAdmin();
  try {
    const scope = await loadScope(sb, user);
    const viewer = scope?.user || user;
    const email = String(user.email || '').trim();
    const ors = [];
    if (email) {
      const safeEmail = email.replace(/["\\]/g, '');
      ors.push(`email.eq."${safeEmail}"`);
      ors.push(`cm_owner_email.eq."${safeEmail}"`);
    }
    if (KAM_BADGE_ROLES.includes(viewer.role)) {
      for (const name of viewerKamNames(viewer)) ors.push(`kam_name.ilike.${trackerNamePattern(name)}`);
    }
    if (!ors.length) return NextResponse.json({ count: 0, viewer: user.email });

    const { count: total, error: countError } = await badgeQuery(sb, 'issue_id', ors, { count: 'exact', head: true });
    if (countError) throw countError;
    const candidateCount = total ?? 0;

    // For small candidate sets, remove wildcard-only false positives with the exact JS rule.
    if (candidateCount <= EXACT_COUNT_LIMIT) {
      const { data, error } = await badgeQuery(sb, COLS, ors).range(0, EXACT_COUNT_LIMIT - 1);
      if (error) throw error;
      const count = exactUnseenTrackerCount(data || [], viewer, seen);
      return NextResponse.json({ count, viewer: user.email });
    }

    // Large sets use the inexpensive count as a superset; only recent seen IDs are fetched
    // so changed response fingerprints can re-alert without paging through hundreds of rows.
    const seenIds = Object.keys(seen);
    const seenRows = [];
    for (let offset = 0; offset < seenIds.length; offset += SEEN_BATCH) {
      const batch = seenIds.slice(offset, offset + SEEN_BATCH);
      const { data, error } = await badgeQuery(sb, COLS, ors).in('issue_id', batch);
      if (error) throw error;
      seenRows.push(...(data || []));
    }

    const currentSeenItems = trackerItems(seenRows, viewer);
    const count = unseenTrackerCount(candidateCount, currentSeenItems, seen);
    return NextResponse.json({ count, viewer: user.email });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

export async function GET(req) {
  return handleBadge(req);
}

export async function POST(req) {
  return handleBadge(req);
}
