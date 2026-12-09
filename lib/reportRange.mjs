// Date range presets and bar widths for the Admin & masters reports (components/reports).
// Pure helpers so tests can run them without JSX.
import { presetDates } from './dateRange.js';

// Presets shown above the reports. 'all' sends no dates; 'custom' shows two date inputs.
export const RANGE_OPTIONS = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: 'month', label: 'This month' },
  { key: '30d', label: '30 days' },
  { key: 'all', label: 'All time' },
  { key: 'custom', label: 'Custom' },
];

// { key, from, to } for a preset (Dhaka days, from today); custom keeps the dates typed in.
export function rangeFor(key, custom = {}, now = new Date()) {
  if (key === 'all') return { key, from: '', to: '' };
  if (key === 'custom') return { key, from: custom.from || '', to: custom.to || '' };
  const d = presetDates(key, now);
  return { key, from: d?.from || '', to: d?.to || '' };
}

// Width for a bar: a share of 100, kept inside 0..100 and never NaN.
export const barW = (pct) => `${Math.max(0, Math.min(100, Number(pct) || 0))}%`;
