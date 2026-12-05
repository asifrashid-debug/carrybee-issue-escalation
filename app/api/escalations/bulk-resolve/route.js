import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { pushFields } from '../../../../lib/sheets';
import { requireUser } from '../../../../lib/session';
import { loadScope, isVisible } from '../../../../lib/visibility';
import { BULK_LIMIT } from '../../../../lib/bulkFeedback';
export const dynamic = 'force-dynamic';

// POST { issue_ids: string[] } — Team leads (and admin) resolve issues in bulk from the tracker.
// Sets issue_status → Closed: the same end state a single Resolved KAM feedback produces, so the
// issue immediately leaves the active queue and appears under the Resolved view. Status only —
// KAM feedback and ops status are separate and are not touched.
export async function POST(req) {
  const auth = await requireUser(); if (auth.response) return auth.response;
  const session = auth.user;
  if (!['team_lead', 'admin'].includes(session.role)) {
    return NextResponse.json({ error: 'Only team leads can bulk resolve issues.' }, { status: 403 });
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
  for (const cur of rows || []) {
    if (!isVisible(scope, cur)) { skipped.push({ issue_id: cur.issue_id, reason: 'Not in your scope' }); continue; }
    if (['Closed', 'Resolved'].includes(cur.issue_status) || cur.ops_issue_status === 'Resolved' || cur.completed_at) {
      skipped.push({ issue_id: cur.issue_id, reason: 'Already resolved' });
      continue;
    }
    const patch = { issue_status: 'Closed', row_version: (cur.row_version || 1) + 1 };
    const { data, error: upErr } = await sb.from('escalations').update(patch).eq('issue_id', cur.issue_id).select().single();
    if (upErr) { failed.push({ issue_id: cur.issue_id, reason: upErr.message }); continue; }
    await sb.from('audit_log').insert({
      issue_id: cur.issue_id, field_name: 'issue_status',
      old_value: cur.issue_status, new_value: 'Closed',
      actor_email: session.email, source: 'tracker_bulk',
    });
    try {
      const r = await pushFields(data, ['issue_status']);
      await sb.from('escalations').update({ last_synced_at: new Date().toISOString(), sheet_row_number: r.row }).eq('issue_id', cur.issue_id);
      await sb.from('sync_log').insert({ direction: 'db_to_sheet', issue_id: cur.issue_id, status: 'success', payload: { action: r.action, row: r.row, bulk: true } });
    } catch (e) {
      await sb.from('sync_log').insert({ direction: 'db_to_sheet', issue_id: cur.issue_id, status: 'failed', error_message: String(e.message || e), retries: 1 });
    }
    updated.push(cur.issue_id);
  }
  const missing = ids.filter((id) => !(rows || []).some((r) => r.issue_id === id)).map((issue_id) => ({ issue_id, reason: 'Not found' }));
  return NextResponse.json({ ok: true, updated, skipped: [...skipped, ...missing], failed });
}
