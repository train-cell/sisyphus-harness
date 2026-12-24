/**
 * The SDK sends nothing out. Its source and its shipped programs may not reach the network. One exception is named: the kit's
 * kernel home checks that a local socket accepts connections, which is a local kernel and not another machine.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Network APIs that a file of the SDK must not use. */
const FORBIDDEN: readonly RegExp[] = [
  /\bfetch\s*\(/u,
  /\bWebSocket\b/u,
  /\bXMLHttpRequest\b/u,
  /["']node:(?:http|https|http2|dgram|tls|dns)["']/u,
  /["']node:net["']/u,
  /\bfrom\s+["'](?:http|https|net|dgram|tls)["']/u,
];

/** The one file that may name node:net, and why. */
const LOCAL_SOCKET_ONLY = new Map<string, string>([
  [
    "kernel-home.ts",
    "checks that the kernel's local socket accepts a connection; nothing leaves the machine",
  ],
]);

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("no egress", () => {
  it("no file of the SDK names a network API, except the named local socket check", () => {
    const found: string[] = [];
    for (const path of filesUnder(SRC)) {
      if (!/\.(?:ts|mjs)$/u.test(path)) continue;
      const text = readFileSync(path, "utf8");
      const name = relative(SRC, path);
      for (const pattern of FORBIDDEN) {
        if (!pattern.test(text)) continue;
        const allowed = LOCAL_SOCKET_ONLY.get(name);
        if (allowed !== undefined && pattern.source.includes("net")) continue;
        found.push(`${name}: ${pattern.source}`);
      }
    }
    expect(found.join("\n")).toBe("");
  });

  it("the local socket exception is used only where it is stated", () => {
    const text = readFileSync(join(SRC, "kernel-home.ts"), "utf8");
    expect(text).toContain("node:net");
    expect(LOCAL_SOCKET_ONLY.size).toBe(1);
  });
});
