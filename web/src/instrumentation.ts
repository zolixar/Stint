import type { IncomingMessage } from "node:http";

import { isLocal } from "@/lib/local-host";

/**
 * Next answers some requests before proxy.ts runs, such as those for its development tools. So a
 * request under a foreign name gets the path of a page instead, where proxy.ts refuses it.
 */
export async function register() {
  // Next compiles this file for its Edge runtime too, which can't import from Node.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { subscribe } = await import("node:diagnostics_channel");
    subscribe("http.server.request.start", (message) => {
      const { request } = message as { request: IncomingMessage };
      if (!isLocal(request.headers.host)) request.url = "/";
    });
  }
}
