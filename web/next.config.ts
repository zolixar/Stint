import type { NextConfig } from "next";

const API_URL = process.env.STINT_API_URL ?? "http://127.0.0.1:8000";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  // Room for a resume PDF of up to 10 MB, the most the backend reads. Because of proxy.ts there
  // is a second limit, which cuts a longer request short instead of refusing it.
  experimental: { serverActions: { bodySizeLimit: "11mb" }, proxyClientMaxBodySize: "11mb" },
  // The dev server would print every action's arguments, and one of them is an API key.
  logging: { serverFunctions: false },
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
