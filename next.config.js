/** @type {import('next').NextConfig} */

// Security headers for every page. frame-ancestors blocks the app from being framed by other sites (clickjacking).
// A full script CSP is not set here: the layout uses inline scripts, so a strict policy would break sign-in.
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

// Static images (PWA icons, logos) rarely change: cache them for a day in the
// browser and let the CDN revalidate in the background instead of refetching.
const assetHeaders = [
  { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
];

const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      { source: '/icons/:path*', headers: assetHeaders },
      { source: '/:file(carrybee-logo\\.png|logo-[^/]+|favicon\\.ico)', headers: assetHeaders },
    ];
  },
};

if (process.env.ANALYZE === 'true') {
  const withBundleAnalyzer = require('@next/bundle-analyzer')({ enabled: true });
  module.exports = withBundleAnalyzer(nextConfig);
} else {
  module.exports = nextConfig;
}
