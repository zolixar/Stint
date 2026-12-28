// @ts-check
import { subscribe } from "node:diagnostics_channel";

import { isLocal } from "./local-host.mjs";

// Next answers some requests before proxy.ts runs, such as those for its development tools. So a
// request under a foreign name gets the path of a page instead, where proxy.ts refuses it.
// `pnpm dev` loads this before Next, because Next accepts requests while it is still loading the app.
// It is loaded again together with the app (see instrumentation.ts), and once is enough.
const LOADED = Symbol.for("stint.devGuard");
const shared = /** @type {Record<symbol, boolean | undefined>} */ (/** @type {unknown} */ (globalThis));
if (!shared[LOADED]) {
  shared[LOADED] = true;
  subscribe("http.server.request.start", (message) => {
    const { request } = /** @type {{ request: import("node:http").IncomingMessage }} */ (message);
    if (!isLocal(request.headers.host)) request.url = "/";
  });
}
