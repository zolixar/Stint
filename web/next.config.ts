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
  // What the browser loads straight from the local backend. Everything else goes through server
  // components and server actions, so nothing more of the API is reachable here.
  async rewrites() {
    return [
      "/resumes/:id(\\d+)/pdf",
      "/applications/:id(\\d+)/brief.pdf",
      "/applications/:id(\\d+)/snapshots/:snapshot(\\d+)/text",
      "/library/files/:id(\\d+)/pdf",
      "/system/health",
    ].map((path) => ({
      source: `/backend${path}`,
      destination: `${API_URL}/api${path.replaceAll("(\\d+)", "")}`,
    }));
  },
  // There is no sign-in, so no other site may show these pages in a frame and trick you into
  // clicking on them. Stint itself shows its PDFs in one.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Lets the Mac app tell Stint from another server on the same port.
          { key: "X-Stint", value: "web" },
        ],
      },
    ];
  },
};

export default nextConfig;
