import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import * as file from "./proxy";

// Next puts its own address in the URL, whatever name the browser asked for.
const ask = (headers: Record<string, string>, method = "GET", path = "/backend/system/health") =>
  file.proxy(new NextRequest(`http://127.0.0.1:3210${path}`, { headers, method }));

describe("proxy", () => {
  it("lets every local name through", () => {
    for (const host of ["127.0.0.1:3210", "localhost:3000", "LOCALHOST:3000", "[::1]:3000", "localhost"]) {
      expect(ask({ host }), host).toBeUndefined();
    }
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
    expect(ask({})?.status, "no Host at all").toBe(403);

    // A page can set this header itself, but never Host.
    const res = ask({ host: "evil.example:3210", "x-forwarded-host": "127.0.0.1:3210" });
    expect(res?.status).toBe(403);
    expect(await res?.json()).toEqual({
      error: "forbidden_host",
      message: expect.any(String),
      detail: {},
    });
  });

  it("only reads through /backend", async () => {
    const host = "127.0.0.1:3210";
    expect(ask({ host }, "HEAD")).toBeUndefined();
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const res = ask({ host }, method);
      expect(res?.status, method).toBe(405);
      expect(res?.headers.get("allow"), method).toBe("GET, HEAD");
    }
  });

  it("takes changes only from pages on this computer", () => {
    const post = (origin?: string) =>
      ask({ host: "127.0.0.1:3210", ...(origin && { origin }) }, "POST", "/applications/1")?.status;
    for (const origin of [undefined, "http://127.0.0.1:3210", "http://localhost:3000"]) {
      expect(post(origin), origin).toBeUndefined();
    }
    for (const origin of ["null", "https://evil.example", "http://localhost.evil.example", "ftp://localhost"]) {
      expect(post(origin), origin).toBe(403);
    }
  });

  it("has no matcher, which would leave some paths open", () => {
    expect(file).not.toHaveProperty("config");
  });
});
