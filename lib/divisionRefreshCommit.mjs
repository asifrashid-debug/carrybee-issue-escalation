// Audit OSD -> division Layer 1/2/3 overwrites after Apps Script has written them.
// Pure I/O helper (injectable Supabase client); the route owns HTTP auth and validation.
import { createHash } from 'node:crypto';

const LAYER_FIELDS = new Set(['layer1_response', 'layer2_response', 'layer3_response']);
const txt = (v) => (v === null || v === undefined ? '' : String(v).trim());

export function refreshReceiptId(division, r) {
  return createHash('sha256').update(JSON.stringify([
    division, r.issue_id, r.row, r.field, r.old_value, r.new_value, r.row_version,
  ])).digest('hex');
}

export async function recordDivisionRefreshReceipts(sb, { division, sid, receipts = [] }) {
  const recorded = [];
  const skipped = [];

  for (const r of receipts) {
    if (!LAYER_FIELDS.has(r.field) || !txt(r.new_value)) throw new Error('invalid refresh receipt');
    const id = refreshReceiptId(division, r);
    const { data: existing, error: existingErr } = await sb.from('sync_log')
      .select('id').eq('direction', 'db_to_sheet').eq('issue_id', r.issue_id)
      .contains('payload', { division_refresh_receipt: id }).limit(1);
    if (existingErr) throw new Error(`sync_log: ${existingErr.message}`);
    if (existing && existing.length) {
      skipped.push({ ...r, reason: 'already_recorded' });
      continue;
    }

    const { data: dbRow, error: dbErr } = await sb.from('escalations')
      .select('issue_id, row_version, layer1_response, layer2_response, layer3_response')
      .eq('issue_id', r.issue_id).single();
    if (dbErr || !dbRow) {
      skipped.push({ ...r, reason: 'unknown_issue' });
      continue;
    }
    if (Number(dbRow.row_version) !== Number(r.row_version) || txt(dbRow[r.field]) !== r.new_value) {
      skipped.push({ ...r, reason: 'db_changed_since_refresh' });
      continue;
    }

    const { error: auditErr } = await sb.from('audit_log').insert({
      issue_id: r.issue_id,
      field_name: r.field,
      old_value: txt(r.old_value) || null,
      new_value: txt(r.new_value),
      actor_email: `division:${division}`,
      source: 'division_refresh',
    });
    if (auditErr) throw new Error(`audit_log: ${auditErr.message}`);

    const { error: syncErr } = await sb.from('sync_log').insert({
      direction: 'db_to_sheet',
      issue_id: r.issue_id,
      spreadsheet_id: sid,
      status: 'success',
      payload: {
        division, row: r.row, field: r.field,
        old_value: txt(r.old_value), new_value: txt(r.new_value),
        row_version: r.row_version, division_refresh_receipt: id,
      },
    });
    if (syncErr) throw new Error(`sync_log: ${syncErr.message}`);
    recorded.push({ issue_id: r.issue_id, row: r.row, field: r.field });
  }

  return { recorded, skipped };
}
