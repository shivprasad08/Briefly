import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

/**
 * Next 14's Node build of next/og (@vercel/og) locates its own wasm and font with
 * path.join(import.meta.url, "../file"). On Windows that turns "file:///e:/…" into
 * "file:\e:\…" and the build fails with "Invalid URL". Join file:// URLs with
 * POSIX rules instead (a URL is never a Windows path), and push the change to ESM
 * importers of "path". Other calls, and other platforms, are untouched.
 * Remove when next/og no longer does this (fixed upstream in later releases).
 */
if (process.platform === "win32" && !(path.join as { ogFix?: boolean }).ogFix) {
  const join = path.join;
  const patched = (...parts: string[]) =>
    typeof parts[0] === "string" && parts[0].startsWith("file:") ? path.posix.join(...parts) : join(...parts);
  Object.assign(patched, { ogFix: true });
  path.join = patched;
  syncBuiltinESMExports();
}
