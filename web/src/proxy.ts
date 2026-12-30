import type { NextRequest } from "next/server";

import { isLocal } from "@/lib/local-host.mjs";

const refuse = (status: number, error: string, message: string, headers?: HeadersInit) =>
  Response.json({ error, message, detail: {} }, { status, headers });

/** The web page a request comes from is on this computer. A sandboxed frame says "null". */
function isLocalOrigin(origin: string): boolean {
  const url = URL.parse(origin);
  return url !== null && /^https?:$/.test(url.protocol) && isLocal(url.host);
}

/**
 * There is no sign-in: only this computer can connect. But a website can point its own name at
 * 127.0.0.1 (DNS rebinding), and the browser would then let it read these pages. Host still
 * carries that name. `request.nextUrl` doesn't, because Next puts its own address there.
 *
 * Without a `matcher` this runs for every path: pages, server actions, `/backend`, static files.
 * lib/dev-guard.mjs takes care of what Next would answer before it gets here.
 */
export function proxy(request: NextRequest) {
  if (!isLocal(request.headers.get("host"))) {
    return refuse(403, "forbidden_host", "Stint only answers at localhost, 127.0.0.1 or [::1].");
  }
  if (["GET", "HEAD"].includes(request.method)) return;
  if (request.nextUrl.pathname.startsWith("/backend/")) {
    return refuse(405, "read_only", "This address only answers GET requests.", {
      Allow: "GET, HEAD",
    });
  }
  const origin = request.headers.get("origin");
  if (request.method !== "OPTIONS" && origin !== null && !isLocalOrigin(origin)) {
    return refuse(403, "forbidden_origin", "Another website can't change anything in Stint.");
  }
}
