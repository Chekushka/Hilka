import type { NextConfig } from 'next';

/**
 * What a page of ours may load and who may frame it. Scripts come only from
 * this site and never from `eval`: `'unsafe-inline'` is for Next's own inline
 * data and the theme script (lib/theme.ts), since a nonce would make every page
 * render per request.
 *
 * Skulpt does need `eval`, and has it: a Worker follows the policy sent with
 * its own script, and the static files carry none (`source` below).
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  // A session code or a login token in the address never reaches another site.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' }
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  headers: async () => [
    { source: '/:path*', headers: securityHeaders },
    // `next dev` itself uses eval and a websocket, so only the built app has the policy.
    ...(process.env.NODE_ENV === 'production'
      ? [
          {
            source: '/((?!_next/static/|runner/).*)',
            headers: [{ key: 'Content-Security-Policy', value: contentSecurityPolicy }]
          }
        ]
      : [])
  ]
};

export default nextConfig;
