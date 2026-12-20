import type { NextConfig } from "next";

const API_URL = process.env.STINT_API_URL ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // The browser loads compiled PDFs straight from the local backend through this proxy.
  // Data reads and mutations go through server components and server actions instead.
  async rewrites() {
    return [{ source: "/backend/:path*", destination: `${API_URL}/api/:path*` }];
  },
};

export default nextConfig;
