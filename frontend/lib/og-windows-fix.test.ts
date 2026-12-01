import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

// app/_og/windows-fix.ts patches path.join at import time; load it fresh under a
// chosen process.platform and put everything back afterwards.
const originalJoin = path.join;
const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

async function loadAs(platform: NodeJS.Platform) {
  Object.defineProperty(process, "platform", { value: platform });
  vi.resetModules();
  await import("../app/_og/windows-fix");
}

afterEach(() => {
  Object.defineProperty(process, "platform", originalPlatform);
  path.join = originalJoin;
  syncBuiltinESMExports();
});

describe("next/og Windows fix", () => {
  it("does nothing on Linux (stock path.join, so next/og runs unchanged)", async () => {
    await loadAs("linux");
    expect(path.join).toBe(originalJoin);
  });

  it("does nothing on macOS", async () => {
    await loadAs("darwin");
    expect(path.join).toBe(originalJoin);
  });

  it("on Windows, joins file:// URLs as URLs and leaves other calls alone", async () => {
    await loadAs("win32");
    expect(path.join).not.toBe(originalJoin);
    const joined = path.join("file:///e:/app/node_modules/og/index.node.js", "../resvg.wasm");
    expect(joined).toBe("file:/e:/app/node_modules/og/resvg.wasm");
    expect(() => fileURLToPath(joined)).not.toThrow();
    expect(path.join("a", "b")).toBe(originalJoin("a", "b"));
  });
});
