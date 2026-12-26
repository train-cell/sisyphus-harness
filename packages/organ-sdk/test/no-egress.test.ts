/**
 * The SDK sends nothing out. No file of it, and no program that it ships, names a network API. Its own kernel answers on a local socket, and
 * the client of the protocol asks that one.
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

function filesUnder(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

describe("no egress", () => {
  it("no file of the SDK names a network API", () => {
    const found: string[] = [];
    for (const path of filesUnder(SRC)) {
      if (!/\.(?:ts|mjs)$/u.test(path)) continue;
      const text = readFileSync(path, "utf8");
      const name = relative(SRC, path);
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) found.push(`${name}: ${pattern.source}`);
      }
    }
    expect(found.join("\n")).toBe("");
  });
});
