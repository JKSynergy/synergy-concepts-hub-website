import type { NextConfig } from "next";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
let supabaseOrigin = "";
let supabaseWs = "";
try {
  if (supabaseUrl) {
    const u = new URL(supabaseUrl);
    supabaseOrigin = u.origin;
    supabaseWs = `wss://${u.host}`;
  }
} catch {
  /* invalid URL: leave empty, connect-src stays 'self' only */
}

// Content-Security-Policy is shipped as REPORT-ONLY first: Next.js inlines
// scripts/styles, and a blocking policy must be validated in a real browser
// against the deployed portal before it is enforced. Promote by renaming the
// header key to "Content-Security-Policy" once the console shows no violations.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  // Delivery videos stream from the private R2 bucket with short-lived links.
  "media-src 'self' https://*.r2.cloudflarestorage.com",
  // Client deliveries upload straight from the browser to the private R2 bucket.
  `connect-src 'self' ${supabaseOrigin} ${supabaseWs} https://*.r2.cloudflarestorage.com`.trim(),
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  // The invoice preview is shown from a blob: URL in a frame.
  "frame-src 'self' blob:",
].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  { key: "Content-Security-Policy-Report-Only", value: csp },
];

const nextConfig: NextConfig & { outputFileTracingIncludes?: Record<string, string[]> } = {
  // Vercel handles output automatically; do not set output: "standalone"
  poweredByHeader: false,
  async redirects() {
    return [
      {
        source: "/admin/systems/operations",
        destination: "/admin/operations/provider-actions",
        permanent: true,
      },
      {
        source: "/admin/systems/operations/:path*",
        destination: "/admin/operations/provider-actions/:path*",
        permanent: true,
      },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
    ];
  },
  outputFileTracingIncludes: {
    // PDFs embed Sora/Inter and the brand images, read from disk at request time.
    "/api/invoices/[id]/pdf": [
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./public/fonts/pdf/**/*",
      "./public/images/**/*",
    ],
    "/api/receipts/[id]/pdf": [
      "./public/fonts/pdf/**/*",
      "./public/images/sch-logo-mark-pdf.png",
      "./public/images/SCH E-Signature small.png",
      "./public/images/SCH E-Stamp small paid.png",
      "./public/images/SCH E-Stamp small partially paid.png",
    ],
    "/api/proposals/[id]/pdf": [
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./public/fonts/pdf/**/*",
      "./public/images/sch-logo-mark-pdf.png",
      "./public/images/SCH E-Signature small.png",
    ],
    "/api/agreements/[id]/preview": [
      "./node_modules/pdfkit/js/standard-fonts/**/*",
      "./public/fonts/pdf/**/*",
      "./public/images/sch-logo-mark-pdf.png",
      "./public/images/SCH E-Signature small.png",
    ],
  },
};

export default nextConfig;
