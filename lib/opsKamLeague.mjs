// Client-safe pieces of the Ops-KAM report (zones + KAM league). The report panel imports these
// from here so the browser bundle does not carry the report maths in lib/opsKamReport.mjs, which
// re-exports them for server code and tests.

export const REPORT_ZONES = ['ISD', 'CTG', 'OSD'];
// Same qualification idea as the hub league: 5+ issues before a KAM is ranked.
export const KAM_LEAGUE_MIN = 5;

// Rank KAMs by median time-to-pick (minutes): fastest first (best), slowest first (worst).
// Only KAMs with at least minVolume issues and a pick time are qualified.
export function rankKams(kams = [], { minVolume = KAM_LEAGUE_MIN } = {}) {
  const qualified = kams.filter((k) => k.total >= minVolume && k.medianPickMins != null);
  const byTotal = (a, b) => b.total - a.total || a.kam.localeCompare(b.kam);
  return {
    minVolume,
    qualified: qualified.length,
    top: [...qualified].sort((a, b) => a.medianPickMins - b.medianPickMins || byTotal(a, b)).slice(0, 10),
    bottom: [...qualified].sort((a, b) => b.medianPickMins - a.medianPickMins || byTotal(a, b)).slice(0, 10),
  };
}
