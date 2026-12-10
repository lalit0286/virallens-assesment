import type { NextConfig } from "next";

// The browser only ever talks to this Next.js server; /api/* is proxied to the
// Express API on the private network. Same origin means the session cookie is
// first-party and no CORS is needed.
const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    // Proxied request bodies are buffered and cut at 10 MB by default, which
    // silently truncated large uploads. Keep this above the API's MAX_UPLOAD_MB.
    proxyClientMaxBodySize: "30mb",
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
