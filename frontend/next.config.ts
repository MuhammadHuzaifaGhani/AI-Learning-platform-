import type { NextConfig } from "next";

// Where the FastAPI backend runs, seen from the Next.js server (not the browser).
const BACKEND_ORIGIN = process.env.BACKEND_ORIGIN || "http://localhost:8000";

const nextConfig: NextConfig = {
  // Allow an isolated production check while the development server stays running.
  distDir: process.env.ELARION_BUILD_DIR || '.next',

  // Live demo through a public tunnel (share.ps1 + tunnel.ps1): the dev server may be opened
  // from the tunnel's https address.
  allowedDevOrigins: ["*.trycloudflare.com"],

  // Same-origin API proxy: with NEXT_PUBLIC_API_URL=/api/v1 the browser calls /api/v1/... on the
  // website itself and Next.js forwards it to the backend. One public link then serves everything.
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${BACKEND_ORIGIN}/api/v1/:path*` }];
  },
};

export default nextConfig;
