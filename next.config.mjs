import { createHash } from 'node:crypto'

// Clerk requires CLERK_ENCRYPTION_KEY to pass a secretKey through clerkMiddleware.
// Derive a stable key from an existing server-only secret so every server
// instance (proxy and route handlers) shares the same value.
if (!process.env.CLERK_ENCRYPTION_KEY) {
  const seed = process.env.CLERK_SECRET_KEY || process.env.CLERK_SECRET_KEY_2 || 'resolveops-local-clerk'
  process.env.CLERK_ENCRYPTION_KEY = createHash('sha256').update(seed).digest('hex')
}

// The dashboard talks to the hosted FastAPI directly when either of these is set,
// so the browser needs that origin in connect-src.
const apiOrigins = [...new Set(
  [process.env.NEXT_PUBLIC_API_URL, process.env.FASTAPI_BASE_URL]
    .map((value) => {
      if (!value) return ''
      try {
        return new URL(value).origin
      } catch {
        return ''
      }
    })
    .filter(Boolean),
)]

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.clerk.accounts.dev https://*.clerk.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://img.clerk.com https://*.clerk.com",
  "font-src 'self' data:",
  ["connect-src 'self' https://*.clerk.accounts.dev https://*.clerk.com https://api.clerk.com", ...apiOrigins].join(' '),
  "frame-src https://challenges.cloudflare.com https://*.clerk.accounts.dev https://*.clerk.com",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ')

/** @type {import('next').NextConfig} */
const nextConfig = {
  devIndicators: false,
  images: {
    unoptimized: true,
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'Content-Security-Policy-Report-Only', value: contentSecurityPolicy },
        ],
      },
    ]
  },
}

export default nextConfig
