// Turns a Gmail or Google auth error into a message the IR drawer can show. Pure, tested in tests/gmailErrors.test.mjs.
// The raw Google text is never shown when we know the cause: the fix is an admin action, so say what to do.

export const MINT_HINT = 'Ask an admin to mint a new Gmail token: run scripts/mint-gmail-refresh-token.mjs on their own machine, sign in as the GMAIL_USER mailbox, then update GMAIL_OAUTH_REFRESH_TOKEN in Vercel and redeploy. The Gmail check page shows whether it worked.';

// Google's "missing permission" errors: the token was minted without gmail.readonly.
const SCOPE_RE = /insufficient authentication scopes|insufficientpermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i;
// The refresh token was revoked, expired (Testing-mode consent screens expire them) or the client changed.
const GRANT_RE = /invalid_grant|unauthorized_client/i;

function codeOf(err) {
  return String(err?.response?.data?.error?.status || err?.response?.data?.error || err?.code || '');
}

// Google puts the reason in several places depending on the client (err.errors, error.errors, error.reason).
function reasonsOf(err) {
  const list = [].concat(err?.errors || [], err?.response?.data?.error?.errors || []);
  return list.map((e) => e?.reason || '').join(' ') + ' ' + (err?.response?.data?.error?.reason || '');
}

export function mailErrorMessage(err) {
  const text = `${err?.message || ''} ${codeOf(err)} ${reasonsOf(err)} ${err?.response?.data?.error_description || ''}`;
  if (SCOPE_RE.test(text)) {
    return { code: 'gmail_scope', error: `The Gmail token does not have the gmail.readonly permission. ${MINT_HINT}` };
  }
  if (GRANT_RE.test(text)) {
    return { code: 'gmail_token_invalid', error: `The Gmail token has expired or was revoked. ${MINT_HINT}` };
  }
  return { code: 'gmail_other', error: `Could not read the mailbox: ${String(err?.message || err).slice(0, 200)}` };
}
