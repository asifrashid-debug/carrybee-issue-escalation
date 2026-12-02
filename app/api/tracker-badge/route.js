import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../lib/supabase';
import { requireUser } from '../../../lib/session';
import { loadScope } from '../../../lib/visibility';
import { trackerItems, unseenTrackerCount, viewerKamNames, KAM_BADGE_ROLES, trackerBadgeFilter } from '../../../lib/trackerBadge.mjs';
export const dynamic = 'force-dynamic';

const COLS = 'issue_id,email,channel,kam_name,cm_owner_email,layer1_response,layer2_response,layer3_response';
const SEEN_BATCH = 200;

// An exact case-insensitive KAM-name match (names are normalized before this query is built).
function namePattern(name) {
  const exact = String(name).trim().replace(/[\\"%_*]/g, (ch) => `\\${ch}`);
  return `"${exact}"`;
}

function sanitizeSeenMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const [id, fingerprint] of Object.entries(value)) {
    if (/^[A-Za-z0-9_-]{1,64}$/.test(id) && typeof fingerprint === 'string' && /^[a-f0-9]{1,8}$/i.test(fingerprint)) {
      out[id] = fingerprint;
    }
  }
  return out;
}

function badgeQuery(sb, select, ors, options) {
  return sb.from('escalations').select(select, options)
    .eq('channel', 'MX')
    .eq('is_archived', false)
    .or(trackerBadgeFilter(ors));
}

// Tracker badge for the signed-in viewer. PostgREST counts all currently matching rows;
// only rows the viewer previously opened are fetched so changed response fingerprints can
// become unseen again. This avoids paging through the full matching result set each poll.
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
      for (const name of viewerKamNames(viewer)) ors.push(`kam_name.ilike.${namePattern(name)}`);
    }
    if (!ors.length) return NextResponse.json({ count: 0, viewer: user.email });

    const { count: total, error: countError } = await badgeQuery(sb, 'issue_id', ors, { count: 'exact', head: true });
    if (countError) throw countError;

    const seenIds = Object.keys(seen);
    const seenRows = [];
    for (let offset = 0; offset < seenIds.length; offset += SEEN_BATCH) {
      const batch = seenIds.slice(offset, offset + SEEN_BATCH);
      const { data, error } = await badgeQuery(sb, COLS, ors).in('issue_id', batch);
      if (error) throw error;
      seenRows.push(...(data || []));
    }

    const currentSeenItems = trackerItems(seenRows, viewer);
    const count = unseenTrackerCount(total || 0, currentSeenItems, seen);
    return NextResponse.json({ count, viewer: user.email });
  } catch (e) {
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}

// Kept for backwards-compatible manual checks; without browser seen state this returns the current total.
export async function GET(req) {
  return handleBadge(req);
}

export async function POST(req) {
  return handleBadge(req);
}
