// Office hours for SLA clocks: 10:00-20:00 Asia/Dhaka (UTC+6, no DST), every day (no off day).
// In UTC that window is 04:00-14:00 each day. Only time inside the window counts toward the SLA.
const H_MS = 3600e3;
const DAY_MS = 24 * H_MS;
const CLOSE_UTC_MS = 14 * H_MS; // 20:00 Dhaka

// Hours between two timestamps that fall inside office hours. Returns 0 if end <= start.
// openHour is the Dhaka opening hour: 10 (default, the Ops Issues resolution clock) or 12 (the
// Ops-KAM pick and feedback clock, the same 12:00-20:00 window as lib/responseWithin.mjs).
export function officeHoursBetween(startIso, endIso, openHour = 10) {
  const s = new Date(startIso).getTime();
  const e = new Date(endIso).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 0;
  const openUtcMs = (openHour - 6) * H_MS;
  let total = 0;
  const firstDay = Math.floor(s / DAY_MS);
  const lastDay = Math.floor(e / DAY_MS);
  for (let d = firstDay; d <= lastDay; d++) {
    const winStart = d * DAY_MS + openUtcMs;
    const winEnd = d * DAY_MS + CLOSE_UTC_MS;
    const overlap = Math.min(e, winEnd) - Math.max(s, winStart);
    if (overlap > 0) total += overlap;
  }
  return total / H_MS;
}

// The time (epoch ms) `minutes` office minutes after start, or null for an invalid start. Time before the
// opening hour waits for it; time at or after 20:00 moves to the opening hour of the next day.
export function addOfficeMinutes(start, minutes, openHour = 10) {
  let t = new Date(start).getTime();
  if (!Number.isFinite(t)) return null;
  const open = (openHour - 6) * H_MS;
  let left = minutes * 60e3;
  for (;;) {
    const day = Math.floor(t / DAY_MS) * DAY_MS;
    const end = day + CLOSE_UTC_MS;
    t = Math.max(t, day + open);
    if (t < end && t + left <= end) return t + left;
    if (t < end) left -= end - t;
    t = day + DAY_MS + open;
  }
}
