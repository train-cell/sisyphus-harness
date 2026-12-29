/** What a question of a hook about a file would do, from the change that the tool told, before anything is written (plan §6.2, H13, D240). */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileToChange } from "@harness/protocol";
import { sha256Of } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyOf } from "../../tools/test/support/made-up-key.ts";
import { filesHere } from "../src/work/files-here.ts";

let root = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "έργο-")));
  writeFileSync(join(root, "a.txt"), TEXT);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const TEXT = "ένα\nδύο\n";
const edited = (before: string, from: string, to: string): FileToChange => ({
  before_sha256: sha256Of(before),
  after_sha256: sha256Of(before.replace(from, to)),
  edit: {
    at: Buffer.byteLength(before.slice(0, before.indexOf(from))),
    gone: Buffer.byteLength(from),
    text: to,
  },
});
const made = (text: string): FileToChange => ({
  before_sha256: null,
  after_sha256: sha256Of(text),
  edit: { at: 0, gone: 0, text },
});
const asked = (...files: readonly (readonly [path: string, file: FileToChange])[]) =>
  filesHere(
    root,
    files.map(([path]) => join(root, path)),
    { tool: "edit", files: files.map(([, file]) => file) },
  );
const signs = (found: Awaited<ReturnType<typeof asked>>) =>
  found.map(({ lines }) => lines.map(({ sign, text }) => sign + text));

describe("the change that a question is about", () => {
  it("is the new file, whole, and every other file of the same call", async () => {
    const found = await asked(
      ["src/b.txt", made("καλή\nμέρα\n")],
      ["a.txt", edited(TEXT, "δύο", "2")],
    );
    expect(found[0]).toMatchObject({
      path: "src/b.txt",
      before_sha256: null,
      added: 2,
      removed: 0,
    });
    expect(signs(found)).toEqual([
      ["+καλή", "+μέρα"],
      [" ένα", "-δύο", "+2"],
    ]);
    expect(
      found.every(({ missing, partial, why }) => missing + partial === 0 && why === null),
    ).toBe(true);
    // Nothing of the project is written, and nothing stays behind.
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe(TEXT);
    expect(readdirSync(tmpdir()).filter((name) => name.includes("-asked-"))).toEqual([]);
  });

  it("shows no line of a file that may hold keys", async () => {
    const before = "KEY=παλιό-μυστικό\nB=2\n";
    writeFileSync(join(root, ".env"), before);
    const found = await asked([".env", edited(before, "B=2", "B=3")]);
    expect(found).toMatchObject([{ path: ".env", why: "private", added: null, lines: [] }]);
    expect(JSON.stringify(found)).not.toContain("μυστικό");
  });

  it("covers a key that stands beside it, and says so", async () => {
    const before = `${keyOf().join("\n")}\nB=2\n`;
    writeFileSync(join(root, "notes.txt"), before);
    const [found] = await asked(["notes.txt", edited(before, "B=2", "B=3")]);
    expect(found?.partial).toBe(3);
    expect(JSON.stringify(found)).not.toContain("MIIEvQ");
  });

  it("is not guessed when the file is another one by then", async () => {
    writeFileSync(join(root, "a.txt"), "του ανθρώπου\n");
    expect(await asked(["a.txt", edited(TEXT, "δύο", "2")])).toMatchObject([
      { missing: 1, added: null, lines: [] },
    ]);
  });

  it("says why there are no lines when the tool told none", async () => {
    const { edit: _none, ...large } = made("x");
    expect(await asked(["b.txt", { ...large, why: "too_large" }])).toMatchObject([
      { why: "too_large", lines: [] },
    ]);
  });
});
