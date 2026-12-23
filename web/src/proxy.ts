import type { NextRequest } from "next/server";

import { isLocal } from "@/lib/local-host.mjs";

/**
 * There is no sign-in: only this computer can connect. But a website can point its own name at
 * 127.0.0.1 (DNS rebinding), and the browser would then let it read these pages. Host still
 * carries that name. `request.nextUrl` doesn't, because Next puts its own address there.
 *
 * Without a `matcher` this runs for every path: pages, server actions, `/backend`, static files.
 * lib/dev-guard.mjs takes care of what Next would answer before it gets here.
 */
export function proxy(request: NextRequest) {
  if (isLocal(request.headers.get("host"))) return;
  return Response.json(
    {
      error: "forbidden_host",
      message: "Stint only answers at localhost, 127.0.0.1 or [::1].",
      detail: {},
    },
    { status: 403 },
  );
}
