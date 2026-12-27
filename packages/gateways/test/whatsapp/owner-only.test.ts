/**
 * The one reader of the owner's files (`readOwnerOnly`): real files in a folder of the test, with the rights and the kinds that the owner's
 * file may and may not have. Nothing here is a stand-in: the file system is the real one.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OwnerFileError, readOwnerOnly } from "../../src/whatsapp/owner-only.ts";

let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "owner-only-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** The refusal of the reader, as the owner reads it: its class and its words. */
function refusalOf(read: () => unknown): { refused: boolean; message: string } {
  try {
    read();
    return { refused: false, message: "" };
  } catch (error) {
    return { refused: error instanceof OwnerFileError, message: (error as Error).message };
  }
}

describe("the reading of a file that only the owner may read", () => {
  it("a file that is not there is no file: the reader gives null, so that the defaults are taken", () => {
    expect(readOwnerOnly(join(folder, "owner.json"), 1024)).toBeNull();
  });

  it("a plain file for the owner alone (mode 600) is read as its text", () => {
    const file = join(folder, "owner.json");
    writeFileSync(file, '{"timezone":"Europe/Athens"}');
    chmodSync(file, 0o600);
    expect(readOwnerOnly(file, 1024)).toBe('{"timezone":"Europe/Athens"}');
  });

  it("a file that the group or the others can read or write is refused, and the refusal names the file", () => {
    for (const mode of [0o644, 0o640, 0o604, 0o666]) {
      const file = join(folder, "owner.json");
      writeFileSync(file, "{}");
      chmodSync(file, mode);
      const outcome = refusalOf(() => readOwnerOnly(file, 1024));
      expect(outcome.refused, `mode ${mode.toString(8)}`).toBe(true);
      expect(outcome.message).toMatch(/^owner\.json is not right: /);
      expect(outcome.message).not.toContain(folder);
    }
  });

  it("a link is refused, even when it points to a file that is safe, and the refusal names the file", () => {
    const target = join(folder, "elsewhere.json");
    writeFileSync(target, "{}");
    chmodSync(target, 0o600);
    const file = join(folder, "owner.json");
    symlinkSync(target, file);
    const outcome = refusalOf(() => readOwnerOnly(file, 1024));
    expect(outcome.refused).toBe(true);
    expect(outcome.message).toMatch(/^owner\.json is not right: /);
  });

  it("a pipe is refused at once, and nothing waits for a writer that never comes", () => {
    const file = join(folder, "owner.json");
    execFileSync("mkfifo", [file]);
    const outcome = refusalOf(() => readOwnerOnly(file, 1024));
    expect(outcome.refused).toBe(true);
    expect(outcome.message).toMatch(/^owner\.json is not right: /);
  });

  it("a file that is larger than the limit is refused, and the refusal names the file", () => {
    const file = join(folder, "owner.json");
    writeFileSync(file, "x".repeat(2048));
    chmodSync(file, 0o600);
    const outcome = refusalOf(() => readOwnerOnly(file, 1024));
    expect(outcome.refused).toBe(true);
    expect(outcome.message).toMatch(/^owner\.json is not right: it has more than 1024 bytes/);
  });

  it("a file that is not UTF-8 text is refused, and the refusal names the file", () => {
    const file = join(folder, "owner.json");
    writeFileSync(file, Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    chmodSync(file, 0o600);
    const outcome = refusalOf(() => readOwnerOnly(file, 1024));
    expect(outcome.refused).toBe(true);
    expect(outcome.message).toMatch(/^owner\.json is not right: it is not UTF-8 text/);
  });
});
