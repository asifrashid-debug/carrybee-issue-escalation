import { NextResponse } from 'next/server';
import { supabaseAdmin } from '../../../../lib/supabase';
import { parseCrmQuery, shapeIssue, crmFieldList, encodeCursor, keysetOrFilter, crmBearerToken, crmApiKeyOk } from '../../../../lib/crmApi.mjs';

// CRM read API. Public path (see middleware.js): the API key is the only check here, same
// model as the MX API. Read-only: GET is the only method this route exports, so any other
// method is answered with 405 by the framework. Full reference: docs/CRM-API.md
export const dynamic = 'force-dynamic';

function unauthorized() {
  return NextResponse.json({ error: 'Invalid or missing API key', code: 'unauthorized' }, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
}

function badRequest(errors) {
  return NextResponse.json({ error: 'Validation failed', code: 'validation', errors }, { status: 400 });
}

function serverError(e) {
  return NextResponse.json({ error: 'Could not read the issues. Nothing was changed; retry.', code: 'server_error', detail: String(e?.message || e) }, { status: 500 });
}

// GET /api/crm/issues — three read patterns in one endpoint:
//   ?issue_id=F...            one issue (404 when unknown or archived-hidden)
//   ?consignment_id=...       the most recent issue for that consignment
//   ?updated_since=...&cursor=...&limit=...   incremental, keyset-paged list
export async function GET(req) {
  if (!crmApiKeyOk(crmBearerToken(req.headers.get('authorization')), process.env.CRM_API_KEY)) return unauthorized();

  const parsed = parseCrmQuery(new URL(req.url).searchParams);
  if (!parsed.ok) return badRequest(parsed.errors);
  const q = parsed.query;

  const sb = supabaseAdmin();
  try {
    if (q.mode === 'single') {
      let sel = sb.from('escalations').select(crmFieldList()).eq(q.field, q.value);
      if (!q.include_archived) sel = sel.eq('is_archived', false);
      if (q.field === 'consignment_id') sel = sel.order('submitted_at', { ascending: false }).limit(1);
      const { data, error } = q.field === 'consignment_id' ? await sel : await sel.maybeSingle();
      if (error) return serverError(error);
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) return NextResponse.json({ error: 'Issue not found', code: 'not_found', [q.field]: q.value }, { status: 404 });
      return NextResponse.json(shapeIssue(row));
    }

    // List mode: stable (updated_at, issue_id) ascending order, keyset pagination.
    let sel = sb.from('escalations')
      .select(crmFieldList())
      .order('updated_at', { ascending: true })
      .order('issue_id', { ascending: true })
      .limit(q.limit + 1); // one extra row detects has_more without a second query
    if (!q.include_archived) sel = sel.eq('is_archived', false);
    if (q.since) sel = sel.gte('updated_at', q.since);
    if (q.cursor) sel = sel.or(keysetOrFilter(q.cursor));

    const { data, error } = await sel;
    if (error) return serverError(error);
    const rows = data || [];
    const has_more = rows.length > q.limit;
    const pageRows = has_more ? rows.slice(0, q.limit) : rows;
    const issues = pageRows.map(shapeIssue);
    const last = pageRows.length ? pageRows[pageRows.length - 1] : null;
    return NextResponse.json({
      issues,
      page: {
        limit: q.limit,
        count: issues.length,
        has_more,
        next_cursor: has_more && last ? encodeCursor(last.updated_at, last.issue_id) : null,
      },
    });
  } catch (e) {
    return serverError(e);
  }
}
