/** What a question about a file would do, taken from the record of the run before anything is written (plan §6.2, H13). */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Of } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { proposed } from "../../src/tui/proposal.ts";

let root = "";
let keep = "";
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "έργο-")));
  keep = realpathSync(mkdtempSync(join(tmpdir(), "keep-")));
  writeFileSync(join(root, "a.txt"), "ένα\nδύο\n");
});
afterEach(() => {
  for (const folder of [root, keep]) rmSync(folder, { recursive: true, force: true });
});

const DIGEST = sha256Of("ένα\nδύο\n").slice(0, 12);
const call = (id: string, name: string, values: object) => ({
  type: "toolCall",
  id,
  name,
  arguments: values,
});
const asked = (tool: string, path: string, calls: object[], done: string[] = []) =>
  proposed({ root, keep, tool, paths: [join(root, path)], calls, done: new Set(done) });
const signs = (found: Awaited<ReturnType<typeof asked>>) =>
  found.change?.lines.map(({ sign, text }) => sign + text);

describe("the change that a question is about", () => {
  it("is the new file, whole", async () => {
    const found = await asked("write", "b.txt", [
      call("c1", "write", { path: "b.txt", text: "καλή\nμέρα\n" }),
    ]);
    expect(found.change).toMatchObject({ path: "b.txt", how: "new", added: 2 });
    expect(signs(found)).toEqual(["+καλή", "+μέρα"]);
  });

  it("is the edit as it would be in the file of now", async () => {
    const edits = [{ from: 2, text: "δύο και μισό" }];
    const found = await asked("edit", "a.txt", [
      call("c1", "edit", { path: "a.txt", digest: DIGEST, edits }),
    ]);
    expect(signs(found)).toEqual([" ένα", "-δύο", "+δύο και μισό"]);
  });

  it("is the first call for this file that has no result yet", async () => {
    const calls = [
      call("c1", "write", { path: "b.txt", text: "1\n" }),
      call("c2", "write", { path: "c.txt", text: "other\n" }),
      call("c3", "write", { path: "./b.txt", text: "2\n" }),
    ];
    expect(signs(await asked("write", "b.txt", calls))).toEqual(["+1"]);
    expect(signs(await asked("write", "b.txt", calls, ["c1"]))).toEqual(["+2"]);
  });

  it("shows no line of a file that may hold keys, only what would be written", async () => {
    writeFileSync(join(root, ".env"), "KEY=παλιό-μυστικό\nB=2\n");
    const values = { path: ".env", text: "B=3\n" };
    const found = await asked("write", ".env", [call("c1", "write", values)]);
    expect(found.change).toBeNull();
    expect(found.text).toContain("B=3");
    expect(JSON.stringify(found)).not.toContain("μυστικό");
  });

  it("is told in the words of the call when it cannot be shown as lines", async () => {
    const values = { path: "a.txt", hash_edits: [{ at: "1#ab", text: "χ\u202e" }] };
    const found = await asked("edit", "a.txt", [call("c1", "edit", values)]);
    expect(found.change).toBeNull();
    expect(found.text).toContain('"hash_edits"');
    expect(found.text).toContain("‹U+202E›");
  });

  it("is not guessed when nothing in the record is about this file", async () => {
    const calls = [call("c1", "write", { path: "c.txt", text: "x" })];
    const found = await asked("write", "b.txt", calls);
    expect(found).toEqual({ change: null, text: null });
    expect(await asked("write", "b.txt", [])).toEqual({ change: null, text: null });
  });
});
