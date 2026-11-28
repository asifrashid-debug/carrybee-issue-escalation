import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailErrorMessage, MINT_HINT } from '../lib/gmailErrors.mjs';

test('insufficient scopes gets the mint instruction, not the raw Google text', () => {
  const err = new Error('Request had insufficient authentication scopes.');
  err.code = 403;
  const m = mailErrorMessage(err);
  assert.equal(m.code, 'gmail_scope');
  assert.ok(m.error.includes('gmail.readonly'));
  assert.ok(m.error.includes(MINT_HINT));
  assert.equal(m.error.includes('Request had insufficient'), false);
});

test('insufficientPermissions reason from the Gmail API is also a scope error', () => {
  const err = { message: 'Forbidden', code: 403, errors: [{ reason: 'insufficientPermissions' }] };
  assert.equal(mailErrorMessage(err).code, 'gmail_scope');
  const nested = { message: 'Forbidden', response: { data: { error: { code: 403, errors: [{ reason: 'insufficientPermissions' }] } } } };
  assert.equal(mailErrorMessage(nested).code, 'gmail_scope');
});

test('invalid_grant means the refresh token expired or was revoked', () => {
  const err = { message: 'invalid_grant', response: { data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } } };
  const m = mailErrorMessage(err);
  assert.equal(m.code, 'gmail_token_invalid');
  assert.ok(m.error.includes('expired or was revoked'));
});

test('unknown errors keep the short raw message', () => {
  const m = mailErrorMessage(new Error('socket hang up'));
  assert.equal(m.code, 'gmail_other');
  assert.equal(m.error, 'Could not read the mailbox: socket hang up');
});

test('long unknown errors are cut to 200 characters', () => {
  const m = mailErrorMessage(new Error('x'.repeat(500)));
  assert.equal(m.error.length, 'Could not read the mailbox: '.length + 200);
});
