/** The version of the library that is installed is read from its own package file, and only from a package of that name (plan §13). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { packageVersionAt } from "../../src/whatsapp/loader.ts";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-version-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** Writes a file, making its folders first. */
function write(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("the version of the installed library", () => {
  it("is read from the package file of the package that holds the entry file", () => {
    const pkg = join(home, "node_modules", "baileys");
    write(join(pkg, "package.json"), JSON.stringify({ name: "baileys", version: "7.3.0" }));
    const entry = write(join(pkg, "lib", "index.js"), "export default {};");
    expect(packageVersionAt(entry)).toBe("7.3.0");
  });

  it("is not read from a package of another name, and not when there is no package file", () => {
    const other = join(home, "node_modules", "other");
    write(join(other, "package.json"), JSON.stringify({ name: "other", version: "1.0.0" }));
    expect(packageVersionAt(write(join(other, "index.js"), ""))).toBeNull();
    expect(packageVersionAt(write(join(home, "loose", "index.js"), ""))).toBeNull();
  });
});
