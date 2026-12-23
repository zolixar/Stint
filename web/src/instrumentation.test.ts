import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";

import { register } from "./instrumentation";

it("hides Next's own tools from a website that points its name at this computer", async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  await register();
  const server = createServer((req, res) => res.end(req.url));
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;

  const pathSeen = (host: string) =>
    new Promise<string>((resolve, reject) => {
      const options = { host: "127.0.0.1", port, path: "/__nextjs_tool", headers: { host } };
      request(options, async (res) => resolve((await res.toArray()).join("")))
        .on("error", reject)
        .end();
    });
  expect(await pathSeen("evil.example:3000")).toBe("/"); // where proxy.ts refuses it
  expect(await pathSeen("127.0.0.1:3000")).toBe("/__nextjs_tool");
  server.close();
});
