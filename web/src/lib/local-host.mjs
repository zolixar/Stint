// @ts-check
// Plain JavaScript, because Node loads it before Next (see dev-guard.mjs).

// What a browser on this computer sends as Host, with any port.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/**
 * Browsers always send a Host. Next's own request for an image it resizes has none.
 * @param {string | null | undefined} host
 */
export function isLocal(host) {
  return host == null || LOCAL_HOST.test(host);
}
