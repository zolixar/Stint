import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import * as file from "./proxy";

// Next puts its own address in the URL, whatever name the browser asked for.
const ask = (headers: Record<string, string>) =>
  file.proxy(new NextRequest("http://127.0.0.1:3210/backend/applications", { headers }));

describe("proxy", () => {
  it("lets every local name through", () => {
    for (const host of ["127.0.0.1:3210", "localhost:3000", "LOCALHOST:3000", "[::1]:3000", "localhost"]) {
      expect(ask({ host }), host).toBeUndefined();
    }
    expect(ask({}), "Next's own requests").toBeUndefined();
  });

  it("refuses a website that points its own name at this computer", async () => {
    const lookalikes = [
      "evil.example",
      "127.0.0.1.evil.example:3210",
      "localhost.evil.example:3210",
      "evil.example@127.0.0.1:3210",
      "0.0.0.0:3210",
      "",
    ];
    for (const host of lookalikes) expect(ask({ host })?.status, host).toBe(403);

    // A page can set this header itself, but never Host.
    const res = ask({ host: "evil.example:3210", "x-forwarded-host": "127.0.0.1:3210" });
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({
      error: "forbidden_host",
      message: expect.any(String),
      detail: {},
    });
  });

  it("has no matcher, which would leave some paths open", () => {
    expect(file).not.toHaveProperty("config");
  });
});
