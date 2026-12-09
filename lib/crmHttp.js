// API 2 (Inbound CRM, read-only): the request guard and error responses shared by app/api/crm/*.
// Database reads: lib/crmRead.mjs. Contract: docs/CRM-API-2-Escalations-Read.md (sections 3 and 9).
import { NextResponse } from 'next/server';
import { bearerToken, apiKeyOk } from './mxApi.mjs';
import { createRateLimiter } from './crmApi.mjs';

const limiter = createRateLimiter(); // one per server instance; Vercel Firewall adds the hard limit

export function crmError(status, code, error, extra = {}, headers = {}) {
  return NextResponse.json({ error, code, ...extra }, { status, headers });
}

// One log line per call: endpoint, parameters (never the key), status, rows and time taken.
export function logCall(endpoint, params, status, rows, started) {
  console.log(JSON.stringify({ api: 'crm', endpoint, params, status, rows, ms: Date.now() - started }));
}

// Key check first, then the rate limit. Returns a response to send back, or null to go ahead.
// A missing CRM_READ_API_KEY refuses every request (apiKeyOk), and the MX intake key is never accepted here.
export function crmGuard(req) {
  if (!apiKeyOk(bearerToken(req.headers.get('authorization')), process.env.CRM_READ_API_KEY)) {
    return crmError(401, 'unauthorized', 'Invalid or missing API key', {}, { 'WWW-Authenticate': 'Bearer' });
  }
  const r = limiter.take();
  if (!r.ok) return crmError(429, 'rate_limited', 'More than 120 requests a minute. Wait and retry.', {}, { 'Retry-After': String(r.retryAfter) });
  return null;
}

export function methodNotAllowed() {
  return crmError(405, 'method_not_allowed', 'This API is read-only. Use GET.', {}, { Allow: 'GET' });
}
