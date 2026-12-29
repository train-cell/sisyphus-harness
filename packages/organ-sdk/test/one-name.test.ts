/**
 * Two names of a plugin that are one file on many computers. A disk that knows no capitals can hold only one of them, so no folder of this test has
 * both. The disk says which names are one, and the refusal is asked with the list of the names.
 */
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { oneOnDisk, takeName } from "../src/files.ts";
import { newFolder, removeFolders } from "./support/folder.ts";

afterAll(removeFolders);

/** Whether the disk of this test takes a small letter and its capital for one. */
const knowsNoCapitals = (() => {
  const folder = newFolder();
  writeFileSync(join(folder, "a.md"), "");
  return existsSync(join(folder, "A.md"));
})();
/** Whether the name of a file opens it under another one. */
function isOneFile(name: string, other: string): boolean {
  const folder = newFolder();
  writeFileSync(join(folder, name), "");
  return existsSync(join(folder, other));
}

describe("two names in a plugin", () => {
  it.each([
    ["s.md", "S.MD"],
    ["s.md", "\u017f.md"],
    ["tools.json", "tool\u017f.json"],
    ["\u00df.md", "ss.md"],
    ["\u1e9e.md", "SS.md"],
    ["οδος.md", "ΟΔΟΣ.md"],
    ["ά.md", "\u03b1\u0301.md"],
    ["ΐ.md", "\u03aa\u0301.md"],
  ])("%s and %s are one file, and the second is refused", (name, other) => {
    if (knowsNoCapitals) expect(isOneFile(name, other)).toBe(true);
    const names = new Set<string>();
    takeName(names, name);
    expect(() => takeName(names, other)).toThrow(
      expect.objectContaining({ code: "ERR_FILE_NAME" }),
    );
  });

  it.each([
    ["s.md", "z.md"],
    ["ο.md", "o.md"],
    ["α.md", "ά.md"],
    ["a/s.md", "b/\u017f.md"],
  ])("%s and %s are two", (name, other) => {
    expect(oneOnDisk(name)).not.toBe(oneOnDisk(other));
    if (!name.includes("/")) expect(isOneFile(name, other)).toBe(false);
  });
});
