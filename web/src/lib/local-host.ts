// What a browser on this computer sends as Host, with any port.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** Browsers always send a Host. Next's own request for an image it resizes has none. */
export function isLocal(host: string | null | undefined): boolean {
  return host == null || LOCAL_HOST.test(host);
}
