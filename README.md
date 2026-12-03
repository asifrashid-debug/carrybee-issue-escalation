# Daily report, Send report button, 8 PM cron: apply to GitHub main

Copy every file in this folder into your local clone at the same relative path (e.g. `lib/mailer.js`).
These files are new, so nothing existing is overwritten by the copy itself.

## 1. Install the mailer library
From the clone root (Git Bash):
    npm install nodemailer@^10.6.0

This updates package.json and package-lock.json.

## 2. Add the 8 PM schedule to vercel.json
Keep everything already in vercel.json and add a "crons" entry. Example for the current file (regions shown as in the sandbox copy):

    {
      "regions": ["sin1"],
      "crons": [
        { "path": "/api/cron/daily-report", "schedule": "0 14 * * *" }
      ]
    }

14:00 UTC is 20:00 Asia/Dhaka.

## 3. Add the three settings to .env.example (documentation only, no values)
    # Daily 8 PM report (Gmail SMTP app password, cron auth)
    GMAIL_USER=<...>
    GMAIL_APP_PASSWORD=<...>
    CRON_SECRET=<...>

## 4. Add the button to the dashboard
In app/dashboard/page.js:
- Add at the top with the other imports:
      import SendReportButton from '../../components/SendReportButton';
- In the page header of the loaded dashboard, next to the date filter (the header that renders DateRangeFilter), add:
      <SendReportButton />
The button renders only for role admin, so team leads will not see it.

## 5. Check locally before pushing
    npm run build

It must finish without errors. Then, with `.env.local` in place:
    npm run dev
Sign in as the super admin, open the dashboard and click "Send report". The draft should open and show the preview.
Click Cancel. Do NOT click the send button until the three Vercel settings are in place.

## 6. Commit and push
    git add -A
    git commit -m "Daily 8 PM team report, super admin draft and send, cron"
    git push origin main

A push to main deploys to Vercel.

## 7. Vercel settings (Project > Settings > Environment Variables, Production)
- GMAIL_USER: the Gmail / Workspace sender address
- GMAIL_APP_PASSWORD: a Google app password for that account (not the normal password)
- CRON_SECRET: a long random string you generate (for example: openssl rand -hex 32)
Settings changed after a deploy only apply to the next deploy: redeploy after adding them.

## 8. Test the scheduled job without sending
    curl -s -H "Authorization: Bearer <CRON_SECRET>" "https://<your-domain>/api/cron/daily-report?dry=1"
This returns the recipient list and portfolio counts. Nothing is sent.

## What to send back if something fails
- the build output (if npm run build fails)
- the dry-run JSON from step 8
- the error text shown in the Send report dialog

## Performance and request-timeout settings

These are the environment variables introduced for the performance/reliability work:

| Variable | Default / use | Where to set it |
|---|---|---|
| `OUTBOUND_API_TIMEOUT_MS` | `15000` ms. Default deadline for user-facing outbound requests. | Optional in local `.env.local` or the Vercel project's Environment Variables. |
| `BACKGROUND_API_TIMEOUT_MS` | `60000` ms. Longer default for cron, import, sheet-sync, and Drive/Gmail attachment work. | Optional in local `.env.local` or the Vercel project's Environment Variables. |
| `ANALYZE` | Set to the literal `true` only to enable the Next bundle analyzer. | Run locally as `ANALYZE=true npm run build -- --webpack`; don't add it as a production setting. Reports are written to `.next/analyze/`. |

If the CI **Bundle size check** workflow needs build-time Supabase/app configuration, add these GitHub repository Actions secrets under **Settings → Secrets and variables → Actions**:

- `NEXT_PUBLIC_SUPABASE_URL`
- One of `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the workflow prefers the publishable key and falls back to the anon key)
- `NEXT_PUBLIC_APP_URL`

Do not put secret values in this README or in the workflow. `npm run check:bundle` is enforced in CI after the build; it is not part of the normal build command.

## Operator validation: tracker badge and analytics indexes

Run these only against the intended, populated Supabase project whose schema is used by the deployed tracker. PR #62 does not apply migration 038 automatically; keep the migration unapplied until the project/schema and plans have been reviewed.

### 1. Validate the badge candidate filter against real rows

1. In that project's Supabase SQL Editor, open `docs/performance-report-what-was-done.md` and run the **Real-DB badge-filter validation** SQL. Replace `REPLACE_WITH_VIEWER_EMAIL`, `REPLACE_WITH_DISPLAY_NAME`, and `REPLACE_WITH_ALIAS` with the test viewer's values. Select the correct role in the `viewer` CTE.
2. Confirm the output has `wildcard_candidate_count >= exact_rule_count`. Inspect `wildcard_only_issue_ids`; those rows are the wildcard-only candidates that the endpoint's small-set exact-match pass excludes.
3. To verify the deployed endpoint for the same signed-in viewer, export a Netscape-format `cookies.txt` cookie jar from that app session, then run (replace only the domain):

   ```sh
   APP_URL='https://your-deployed-app.example'
   curl --fail-with-body --silent --show-error \
     --cookie ./cookies.txt \
     --header 'Accept: application/json' \
     "$APP_URL/api/tracker-badge"
   ```

   Expected response is JSON containing `count` and `viewer`. A `401` means the cookie jar is not an active signed-in session. Do not paste session cookies into chat or commit them.

### 2. Capture baseline query plans, apply migration 038, and compare

1. Verify the Supabase dashboard project selector or `TARGET_SUPABASE_DB_URL` is the intended project. Check the target schema first in SQL Editor:

   ```sql
   SELECT current_database() AS database_name,
          to_regclass('public.escalations') AS escalations_table;
   ```

   Stop if `escalations_table` is null or this is not the populated tracker project.
2. Capture the **before** plans by running `docs/performance-index-explain.sql` in the SQL Editor, or with a `psql` URL for that exact database:

   ```sh
   psql "$TARGET_SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 \
     -f docs/performance-index-explain.sql
   ```
3. Only after review/approval, apply **only** migration 038. In Supabase SQL Editor, run the full contents of `supabase/migrations/038_analytics_route_indexes.sql`. Alternatively, with the same verified database URL:

   ```sh
   psql "$TARGET_SUPABASE_DB_URL" -X -v ON_ERROR_STOP=1 \
     -f supabase/migrations/038_analytics_route_indexes.sql
   ```
4. Re-run `docs/performance-index-explain.sql` using the same method. Compare execution time, chosen indexes, and shared buffer reads with the before plans. Save the outputs for review. Do not run `supabase db push` for this check; it may apply unrelated pending migrations.

The SQL statements and EXPLAIN queries are also available as standalone files under `docs/`. No migration or live-database request should be run against a project until its identity and schema are confirmed.
