import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../../lib/supabase';
import { pushFields } from '../../../../../lib/sheets';
import { isHubRole, HUB_BLOCKED_MESSAGE } from '../../../../../lib/hubPolicy';
import { requireUser } from '../../../../../lib/session';
import { planCmPick } from '../../../../../lib/cmPick.mjs';
import { loadScope, isVisible } from '../../../../../lib/visibility';
import { isViewOnlyFor, VIEW_ONLY_MESSAGE } from '../../../../../lib/roles';
export const dynamic = 'force-dynamic';

// "CM picked" on a CM-assigned MX issue. Sets Business Pick timing only.
// The Ops "issue picked" column (issue_pick_time, ops_issue_status) is for the Ops end and is not changed here.
export async function POST(req, ctx) {
  const params = await ctx.params;
  const auth = await requireUser(); if (auth.response) return auth.response; const session = auth.user;
  const sb = supabaseAdmin();
  const actor = session.email;
  if (isHubRole(session.role)) return NextResponse.json({ error: HUB_BLOCKED_MESSAGE }, { status: 403 });
  const { data: cur } = await sb.from('escalations').select('*').eq('issue_id', params.id).single();
  if (!cur) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  if (!isVisible(await loadScope(sb, session), cur)) return NextResponse.json({ error: 'Not found' }, { status: 404 }); // not visible to this viewer
  if (isViewOnlyFor(session, cur)) return NextResponse.json({ error: VIEW_ONLY_MESSAGE }, { status: 403 }); // MX: view only on others' issues
  // CM picks: an issue assigned to 'CM' (no KAM found) takes the picking CM member's name as its KAM (lib/cmPick.mjs).
  const plan = planCmPick(session, cur);
  if (plan.error) return NextResponse.json({ error: plan.error }, { status: plan.status });
  const { patch, takesKam } = plan;
  // Only update while it is still unpicked, so two pickers at once cannot both record a pick.
  const { data, error } = await sb.from('escalations').update(patch).eq('issue_id', params.id).is('business_pick_time', null).select().maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'Already picked. Business Pick timing is set once.' }, { status: 400 });
  await sb.from('audit_log').insert(plan.audit.map((a) => ({ ...a, actor_email: actor, source: 'tracker' })));
  // Only the KAM name goes to the sheet. Business Pick timing is not a sheet column.
  if (takesKam) {
    try { await pushFields(data, ['kam_name']); await sb.from('sync_log').insert({ direction:'db_to_sheet', issue_id: params.id, status:'success' }); }
    catch(e){ await sb.from('sync_log').insert({ direction:'db_to_sheet', issue_id: params.id, status:'failed', error_message:String(e.message||e) }); }
  }
  return NextResponse.json({ data });
}
