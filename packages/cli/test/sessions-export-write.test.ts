/**
 * How `sessions export` writes its file: a new one, never over an old one, and none left half-written. Only the writing is here: the
 * program that takes the conversation is tested where the conversations are. A full disk cannot be made in a test, so a body that the
 * writing refuses stands for it: the file is made first, and the writing fails after that.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { writeNew } from "../src/commands/sessions-export.ts";

let folder: string;
beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "export-write-"));
});
afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("writeNew", () => {
  it("writes a new file with the text, and only that", () => {
    const at = join(folder, "new.md");
    writeNew(at, "# Συνομιλία\n");
    expect(readFileSync(at, "utf8")).toBe("# Συνομιλία\n");
  });

  it("refuses a file that is there, and leaves it as it was", () => {
    const at = join(folder, "there.md");
    writeFileSync(at, "old words");
    expect(() => writeNew(at, "new words")).toThrow(
      expect.objectContaining({ code: "EEXIST" }),
    );
    expect(readFileSync(at, "utf8")).toBe("old words");
  });

  it("takes away the file it made when the writing fails after it, and passes the failure on", () => {
    const at = join(folder, "halfway.md");
    // A number is no text: the file is made, then the writing refuses it.
    expect(() => writeNew(at, 42 as unknown as string)).toThrow(
      expect.objectContaining({ code: "ERR_INVALID_ARG_TYPE" }),
    );
    expect(existsSync(at)).toBe(false);
  });
});
