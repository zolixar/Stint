import { expect, it } from "vitest";

import config from "../next.config";

it("lets the browser load five things from the backend and nothing else", async () => {
  const rewrites = (await config.rewrites!()) as { source: string; destination: string }[];
  expect(rewrites.map((r) => [r.source, new URL(r.destination).pathname])).toEqual([
    ["/backend/resumes/:id(\\d+)/pdf", "/api/resumes/:id/pdf"],
    ["/backend/applications/:id(\\d+)/brief.pdf", "/api/applications/:id/brief.pdf"],
    [
      "/backend/applications/:id(\\d+)/snapshots/:snapshot(\\d+)/text",
      "/api/applications/:id/snapshots/:snapshot/text",
    ],
    ["/backend/library/files/:id(\\d+)/pdf", "/api/library/files/:id/pdf"],
    ["/backend/system/health", "/api/system/health"],
  ]);
});

it("keeps other sites from showing Stint in a frame", async () => {
  const [{ source, headers }] = await config.headers!();
  expect(source).toBe("/:path*");
  expect(Object.fromEntries(headers.map((h) => [h.key, h.value]))).toMatchObject({
    "X-Frame-Options": "SAMEORIGIN",
    "Content-Security-Policy": "frame-ancestors 'self'",
    "X-Content-Type-Options": "nosniff",
  });
});
