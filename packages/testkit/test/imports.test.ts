import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sourceFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("pi-ai imports", () => {
  it("the source imports the pi-ai root for types only, so that loading the kit stays light", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /^import\s+(type\s+)?[\s\S]*?from\s+"@earendil-works\/pi-ai"/gm,
      )) {
        if (match[1] === undefined) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("every source file is a real module with no placeholder words", () => {
    const banned = /\b(TODO|FIXME|not implemented)\b/;
    const hits = sourceFiles(SRC).filter((file) => banned.test(readFileSync(file, "utf8")));
    expect(hits).toEqual([]);
  });
});
