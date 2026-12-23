/** `pnpm dev` loads the guard before Next. This covers a dev server that was started another way. */
export async function register() {
  // Next compiles this file for its Edge runtime too, which can't import from Node.
  if (process.env.NEXT_RUNTIME === "nodejs") await import("@/lib/dev-guard.mjs");
}
