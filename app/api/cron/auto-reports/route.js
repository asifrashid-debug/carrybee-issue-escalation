import { NextResponse } from 'next/server';
import { BACKGROUND_API_TIMEOUT_MS, supabaseAdmin } from '../../../../lib/supabase';
import { readAllPages } from '../../../../lib/pagination.mjs';
import { buildHubReport } from '../../../../lib/hubReport.mjs';
import { buildOpsKamReport } from '../../../../lib/opsKamReport.mjs';
import { buildAutoReportEmail } from '../../../../lib/autoReportEmail.mjs';
import { sendAll, mailerConfigured } from '../../../../lib/mailer';

// Auto report — every 2 hours from 10:00 to 20:00 Asia/Dhaka (04:00–14:00 UTC, set in
// vercel.json). One email with the Hub Report and Ops-KAM Report for "today so far"
// (00:00 Dhaka → now) to AUTO_REPORT_TO (default asif.rashid@carrybee.com).
// Vercel sends "Authorization: Bearer $CRON_SECRET". ?dry=1 builds the email without sending.
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const HUB_COLS = 'issue_id,submitted_at,zone,concern_hub,division,regional_lead,issue_status,ops_status,kam_feedback_status,issue_response_datetime,layer1_response,layer1_response_time,layer2_response,layer3_response,times_issue_escalated,reference_issue_id';
const OPS_COLS = 'issue_id,raised_at,picked_at,closed_at,issue_status,validation,kam_feedback,kam_name,hub_name';

// Dhaka is UTC+6 with no DST: today's Dhaka calendar date, clamped to "now" on the far end.
function todaySoFar(now) {
  const shifted = new Date(now.getTime() + 6 * 3600e3);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const startUtc = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - 6 * 3600e3;
  const date = `${y}-${m}-${d}`;
  const dhakaHour = shifted.getUTCHours();
  return { fromIso: new Date(startUtc).toISOString(), date, label: `Today so far · 00:00 → ${String(dhakaHour).padStart(2, '0')}:${String(shifted.getUTCMinutes()).padStart(2, '0')} Dhaka` };
}

export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  const dry = new URL(req.url).searchParams.get('dry') === '1';
  if (!dry && !mailerConfigured()) {
    return NextResponse.json({ error: 'Email not configured (GMAIL_USER / GMAIL_APP_PASSWORD)' }, { status: 500 });
  }
  try {
    const sb = supabaseAdmin({ timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const now = new Date();
    const nowIso = now.toISOString();
    const { fromIso, date, label } = todaySoFar(now);

    const [hubPages, opsPages, hubInfoRes] = await Promise.all([
      readAllPages((s, e) => sb.from('escalations').select(HUB_COLS)
        .eq('is_archived', false)
        .gte('submitted_at', fromIso)
        .lt('submitted_at', nowIso)
        .order('issue_id', { ascending: true })
        .range(s, e)),
      readAllPages((s, e) => sb.from('ops_issues').select(OPS_COLS)
        .gte('raised_at', fromIso)
        .lt('raised_at', nowIso)
        .order('issue_id', { ascending: true })
        .range(s, e)),
      sb.from('hub_master').select('hub_name, zone, division, regional_lead'),
    ]);
    if (hubInfoRes.error) throw new Error(hubInfoRes.message || hubInfoRes.error.message);
    const hubInfo = hubInfoRes.data || [];
    const zoneByHub = new Map(hubInfo.map((h) => [h.hub_name, h.zone]));

    const hubReport = buildHubReport({ rows: hubPages.rows, hubInfo, range: { from: date, to: date }, now });
    const opsReport = buildOpsKamReport({
      rows: opsPages.rows.map((r) => ({ ...r, zone: zoneByHub.get(r.hub_name) || null })),
      range: { from: date, to: date },
      now,
    });

    const to = process.env.AUTO_REPORT_TO || 'asif.rashid@carrybee.com';
    const email = buildAutoReportEmail({
      hubReport,
      opsKamReport: opsReport,
      rangeLabel: label,
      appUrl: process.env.NEXT_PUBLIC_APP_URL || '',
      now,
    });

    if (dry) {
      return NextResponse.json({
        dry: true, to, subject: email.subject, range: { from: date, to: date },
        hubTotal: hubReport.total, opsTotal: opsReport.total, at: nowIso,
      });
    }
    const results = await sendAll([{ to, subject: email.subject, text: email.text, html: email.html }],
      { timeoutMs: BACKGROUND_API_TIMEOUT_MS });
    const failed = results.filter((r) => !r.ok);
    console.log(`[auto-reports] ${label}: hub=${hubReport.total} ops=${opsReport.total} sent=${results.length - failed.length} failed=${failed.length}`);
    return NextResponse.json({
      sent: results.length - failed.length, failed, hubTotal: hubReport.total, opsTotal: opsReport.total, at: nowIso,
    }, { status: failed.length ? 207 : 200 });
  } catch (err) {
    return NextResponse.json({ error: String(err?.message || err) }, { status: 500 });
  }
}
