import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Small public deployment marker. It lets us confirm which Git commit the
// production alias is serving instead of relying only on Vercel's READY state.
export async function GET() {
  return NextResponse.json({
    commit: process.env.VERCEL_GIT_COMMIT_SHA || 'local',
    ref: process.env.VERCEL_GIT_COMMIT_REF || 'local',
    deployment: process.env.VERCEL_DEPLOYMENT_ID || null,
  });
}