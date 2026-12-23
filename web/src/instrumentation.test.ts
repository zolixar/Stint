import { execFileSync } from "node:child_process";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";

import { scripts } from "../package.json";
import { register } from "./instrumentation";

const TOOL = "/__nextjs_tool";

// Stands in for Next: a server that answers every request with the path it saw.
const server = `
  import http from "node:http";
  const server = http.createServer((req, res) => res.end(req.url)).listen(0, "127.0.0.1", async () => {
    const options = { host: "127.0.0.1", port: server.address().port, path: "${TOOL}", agent: false };
    const ask = (host) => new Promise((done) => http.get({ ...options, headers: { host } }, (res) => res.on("data", (path) => done(String(path)))));
    console.log(JSON.stringify(await Promise.all(process.argv.slice(1).map(ask))));
    server.close();
  });`;

it("hides Next's own tools from a website that points its name at this computer", async () => {
  // `pnpm dev` loads the guard before Next, so it is there for the first request.
  const NODE_OPTIONS = /^NODE_OPTIONS="\$NODE_OPTIONS (.+)" next dev/.exec(scripts.dev)?.[1];
  const args = ["--input-type=module", "-e", server, "evil.example:3000", "127.0.0.1:3000"];
  const seen = execFileSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, NODE_OPTIONS } });
  expect(JSON.parse(seen)).toEqual(["/", TOOL]); // proxy.ts refuses the first

  // Started another way, Next loads it together with the app.
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  await register();
  const app = createServer((req, res) => res.end(req.url));
  await new Promise<void>((ready) => app.listen(0, "127.0.0.1", ready));
  const { port } = app.address() as AddressInfo;
  const pathSeen = (host: string) =>
    new Promise<string>((resolve, reject) => {
      const options = { host: "127.0.0.1", port, path: TOOL, headers: { host } };
      get(options, async (res) => resolve((await res.toArray()).join(""))).on("error", reject);
    });
  expect(await pathSeen("evil.example:3000")).toBe("/");
  expect(await pathSeen("127.0.0.1:3000")).toBe(TOOL);
  app.close();
});
