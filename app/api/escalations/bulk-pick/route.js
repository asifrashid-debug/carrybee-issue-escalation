import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { pushFields } from '../../../../lib/sheets';
import { requireUser } from '../../../../lib/session';
import { loadScope, isVisible } from '../../../../lib/visibility';
import { BULK_LIMIT } from '../../../../lib/bulkFeedback';
import { canBulkPick, planCmPick } from '../../../../lib/cmPick.mjs';
export const dynamic = 'force-dynamic';

// POST { issue_ids: string[] } — the CM lead (and admin) records "CM picked" on many CM-assigned issues at once.
// Each issue goes through the same rule as the single pick (lib/cmPick.mjs): CM-assigned, not picked yet,
// in the viewer's scope. Others are skipped with a reason. Business Pick timing only; a 'CM' KAM name
// takes the lead's name, as a single pick does.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const session = auth.user;
  if (!canBulkPick(session)) {
    return NextResponse.json({ error: 'Only the CM lead can bulk pick issues.' }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const ids = [...new Set((Array.isArray(body.issue_ids) ? body.issue_ids : []).map(String))];
  if (!ids.length) return NextResponse.json({ error: 'Select at least one issue.' }, { status: 400 });
  if (ids.length > BULK_LIMIT) return NextResponse.json({ error: `Select up to ${BULK_LIMIT} issues at a time.` }, { status: 400 });
  const sb = supabaseAdmin();
  const { data: rows, error } = await sb.from('escalations').select('*').in('issue_id', ids);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const scope = await loadScope(sb, session);

  const updated = [];
  const skipped = [];
  const failed = [];
  const now = new Date().toISOString();
  for (const cur of rows || []) {
    if (!isVisible(scope, cur)) { skipped.push({ issue_id: cur.issue_id, reason: 'Not in your scope' }); continue; }
    const plan = planCmPick(session, cur, now);
    if (plan.error) { skipped.push({ issue_id: cur.issue_id, reason: plan.error }); continue; }
    const { data, error: upErr } = await sb.from('escalations').update(plan.patch)
      .eq('issue_id', cur.issue_id).is('business_pick_time', null).select().maybeSingle();
    if (upErr) { failed.push({ issue_id: cur.issue_id, reason: upErr.message }); continue; }
    if (!data) { skipped.push({ issue_id: cur.issue_id, reason: 'Already picked' }); continue; }
    await sb.from('audit_log').insert(plan.audit.map((a) => ({ ...a, source: 'tracker_bulk' })));
    if (plan.takesKam) {
      try {
        await pushFields(data, ['kam_name']);
        await sb.from('sync_log').insert({ direction: 'db_to_sheet', issue_id: cur.issue_id, status: 'success', payload: { bulk: true } });
      } catch (e) {
        await sb.from('sync_log').insert({ direction: 'db_to_sheet', issue_id: cur.issue_id, status: 'failed', error_message: String(e.message || e) });
      }
    }
    updated.push(cur.issue_id);
  }
  const missing = ids.filter((id) => !(rows || []).some((r) => r.issue_id === id)).map((issue_id) => ({ issue_id, reason: 'Not found' }));
  return NextResponse.json({ ok: true, updated, skipped: [...skipped, ...missing], failed });
}
