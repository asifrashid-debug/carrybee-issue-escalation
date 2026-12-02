'use client';

import { useReportWebVitals } from 'next/web-vitals';

const REPORTABLE_METRICS = new Set(['CLS', 'FCP', 'FID', 'INP', 'LCP', 'TTFB']);

function reportWebVitals(metric) {
  if (!REPORTABLE_METRICS.has(metric.name)) return;
  const payload = {
    name: metric.name,
    value: metric.value,
    rating: metric.rating,
    id: metric.id,
    navigationType: metric.navigationType,
    pathname: window.location.pathname || '/',
  };
  const body = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  if (navigator.sendBeacon?.('/api/web-vitals', body)) return;
  fetch('/api/web-vitals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
    credentials: 'same-origin',
  }).catch(() => {});
}

export default function WebVitals() {
  useReportWebVitals(reportWebVitals);
  return null;
}
