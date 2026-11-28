// Mint a Google OAuth refresh token for the IR mail lookup (Gmail, read-only).
// Runs on YOUR machine. Secrets come from env vars and are never sent to chat.
//
// Usage (Node 18+):
//   GOOGLE_OAUTH_CLIENT_ID=... GOOGLE_OAUTH_CLIENT_SECRET=... GMAIL_USER=mailbox@example.com node scripts/mint-gmail-refresh-token.mjs
//
// Before running: in Google Cloud Console, open the OAuth client and add this
// Authorized redirect URI (Web application clients only):
//   http://localhost:8788/oauth2callback
// Sign in with the GMAIL_USER mailbox. Only the Gmail read-only permission is requested.
// The refresh token goes into Vercel as GMAIL_OAUTH_REFRESH_TOKEN (not GOOGLE_OAUTH_REFRESH_TOKEN).

import http from 'node:http';
import crypto from 'node:crypto';

const CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID;
const CLIENT_SECRET = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
const GMAIL_USER = process.env.GMAIL_USER;
const PORT = Number(process.env.PORT || 8788);
const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;

// Read-only Gmail access. Exactly this scope: the IR drawer only lists and reads mail.
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

if (!CLIENT_ID || !CLIENT_SECRET || !GMAIL_USER) {
  console.error('Set GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET and GMAIL_USER first.');
  process.exit(1);
}

const state = crypto.randomBytes(16).toString('hex');
const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT_URI,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent',
  include_granted_scopes: 'false',
  login_hint: GMAIL_USER,
  state,
}).toString();

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT_URI);
  if (url.pathname !== '/oauth2callback') { res.writeHead(404).end(); return; }

  const finish = (code, msg) => {
    res.writeHead(code, { 'Content-Type': 'text/plain' }).end(msg);
    setTimeout(() => server.close(() => process.exit(code === 200 ? 0 : 1)), 300);
  };

  if (url.searchParams.get('error')) return finish(400, 'Google returned: ' + url.searchParams.get('error'));
  if (url.searchParams.get('state') !== state) return finish(400, 'State mismatch. Run the script again.');

  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: url.searchParams.get('code'),
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    const tok = await tokenRes.json();
    if (!tokenRes.ok || !tok.refresh_token) {
      console.error('Token exchange failed:', tok.error || tokenRes.status, tok.error_description || '');
      return finish(500, 'Token exchange failed. See the terminal.');
    }

    // Check which account and scopes were granted (never print the token itself).
    const info = await (await fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(tok.access_token))).json();
    const granted = (info.scope || '').split(' ');
    console.log('\nGranted scopes:');
    granted.filter(Boolean).forEach((s) => console.log('  - ' + s));
    if (!granted.includes(SCOPE)) {
      console.log('\nWARNING: gmail.readonly was not granted. Do not use this token; run again and keep the Gmail permission ticked.');
      return finish(500, 'Missing gmail.readonly. See the terminal.');
    }

    const profile = await (await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: 'Bearer ' + tok.access_token },
    })).json();
    const mailbox = String(profile.emailAddress || '').toLowerCase();
    if (mailbox !== GMAIL_USER.trim().toLowerCase()) {
      console.log(`\nWARNING: this token belongs to ${mailbox || 'an unknown account'}, not GMAIL_USER. Do not use it; sign in as GMAIL_USER.`);
      return finish(500, 'Wrong account. See the terminal.');
    }

    console.log('\nNew GMAIL_OAUTH_REFRESH_TOKEN (copy it into Vercel, then discard this terminal output):\n');
    console.log(tok.refresh_token);
    console.log('\nNext: Vercel > carrybee-escalation-tracker > Settings > Environment Variables.');
    console.log('Update GMAIL_OAUTH_REFRESH_TOKEN (Production) as Sensitive, then redeploy.');
    console.log('Then open /admin/gmail-check and confirm it says OK.');
    finish(200, 'Done. You can close this tab and return to the terminal.');
  } catch (e) {
    console.error('Error:', e.message);
    finish(500, 'Error. See the terminal.');
  }
});

server.listen(PORT, () => {
  console.log('Open this URL in your browser and sign in as the GMAIL_USER mailbox:\n');
  console.log(authUrl + '\n');
  console.log(`Waiting for the callback on ${REDIRECT_URI} ...`);
});
