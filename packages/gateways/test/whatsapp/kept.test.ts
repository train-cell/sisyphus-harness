/** The small files of the plugin: what is in one stays whole, also when the disk takes only a part of the next one. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeKept } from "../../src/whatsapp/kept.ts";

const PROGRAM = new URL("../support/kept-main.ts", import.meta.url).pathname;
/** The limit of the shell counts blocks of 512 bytes: 4096 bytes. */
const LIMIT = 'ulimit -f 8; exec "$@"';

describe("a kept file", () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "kept-"));
  });
  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  /** What a process says that replaces the file under the limit. */
  const replace = (file: string, size: number): string =>
    execFileSync("/bin/sh", ["-c", LIMIT, "sh", process.execPath, PROGRAM], {
      env: { ...process.env, KEPT_FILE: file, KEPT_SIZE: String(size) },
      encoding: "utf8",
    }).trim();

  it("stays as it was when only a part of the new one can be written, and the writer hears of it", () => {
    const file = join(folder, "reminders.json");
    writeKept(file, { kept: "before" });
    expect(replace(file, 40_000)).toBe("EFBIG");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ kept: "before" });
    // Below the limit the same process replaces it, so the limit is what stopped the first one.
    expect(replace(file, 1_000)).toBe("written");
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1_000);
  });
});
