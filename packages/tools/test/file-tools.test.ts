import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { ALL_OFF } from "../src/settings.ts";
import { ALLOWS, denies, read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);
const digest = (text: string) => shortDigest(sha256Of(text));

describe("read", () => {
  it("shows line numbers and the digest, whole or a part", async () => {
    const text = "πρώτη\nsecond\nτρίτη γραμμή\n";
    const { call } = await world({ files: { "σημείωση.md": text } });
    const whole = await call("read", { path: "σημείωση.md" });
    expect(whole.text).toBe(
      `σημείωση.md: lines 1-3 of 3\ndigest ${digest(text)}\n1|πρώτη\n2|second\n3|τρίτη γραμμή`,
    );
    const part = await call("read", { path: "σημείωση.md", from: 2, lines: 1 });
    expect(part.text).toContain("lines 2-2 of 3");
    expect(part.text).not.toContain("τρίτη");
  });

  it("ends a page at a whole line and says where to go on", async () => {
    const lines = Array.from(
      { length: 400 },
      (_, index) => `γραμμή ${index + 1} ${"x".repeat(20)}`,
    );
    const { call } = await world({
      files: { "a.txt": `${lines.join("\n")}\n` },
      settings: { ...ALL_OFF, outputBytes: 4_000 },
    });
    const shown: string[] = [];
    let from = 1;
    for (;;) {
      const { text } = await call("read", { path: "a.txt", from });
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4_000);
      shown.push(...text.split("\n").flatMap((line) => /^\d+\|(.*)$/.exec(line)?.[1] ?? []));
      const next = /\[more: read from (\d+)\]/.exec(text)?.[1];
      if (next === undefined) break;
      from = Number(next);
    }
    expect(shown).toEqual(lines);
  });

  it("cuts a line that is longer than a page, and says so", async () => {
    const { call } = await world({
      files: { "a.json": `${"ω".repeat(10_000)}\nnext\n` },
      settings: { ...ALL_OFF, outputBytes: 4_000 },
    });
    const { ok, text } = await call("read", { path: "a.json" });
    expect(ok).toBe(true);
    expect(text).toContain("[line 1 has 20000 bytes and is cut]");
    expect(text).toContain("[more: read from 2]");
    expect(text.isWellFormed() && !text.includes("\ufffd")).toBe(true);
  });

  it("reads an empty file, and names what is wrong with others", async () => {
    const { call } = await world({ files: { empty: "", "a/b": "x" } });
    expect((await call("read", { path: "empty" })).text).toBe(`empty: empty\ndigest ${digest("")}`);
    const codes = [];
    for (const values of [
      { path: "gone" },
      { path: "a" },
      { path: "a/b", from: 2 },
      { path: "../x" },
    ])
      codes.push((await call("read", values)).code);
    expect(codes).toEqual([
      "ERR_FILE_MISSING",
      "ERR_PATH_KIND",
      "ERR_LINE_MISSING",
      "ERR_PATH_OUTSIDE",
    ]);
  });

  it("opens stored output of the project in pages", async () => {
    const { call, kernel } = await world();
    const { sha256 } = kernel.keep("α\nβ\nγ\n");
    const shown = await call("read", { path: `evidence://${sha256}`, from: 2 });
    expect(shown.text).toBe(`evidence://${sha256}: lines 2-3 of 3\n2|β\n3|γ`);
    const unknown = await call("read", { path: `evidence://${"0".repeat(64)}` });
    expect([unknown.ok, unknown.code]).toEqual([false, "ERR_NOT_FOUND"]);
  });

  it("asks the kernel about the real place, and reads nothing when it says no", async () => {
    const { call, kernel, root } = await world({ files: { ".env": "KEY=1" } });
    kernel.rule = () => denies("files like this hold keys");
    const refused = await call("read", { path: "./x/../.env" });
    expect([refused.code, refused.text]).toEqual([
      "ERR_DENIED",
      "files like this hold keys (test:deny)",
    ]);
    expect(kernel.asked).toEqual([
      { permission: "fs_read", tool_class: "read", paths: [join(root, ".env")] },
    ]);
  });
});

describe("edit", () => {
  it("changes lines and answers with the new numbers and the new digest", async () => {
    const { call, root } = await world({ files: { "a.ts": "one\ntwo\nthree\n" } });
    const edits = [{ from: 2, text: "δύο\nκαι μισό" }];
    const done = await call("edit", { path: "a.ts", digest: digest("one\ntwo\nthree\n"), edits });
    const after = "one\nδύο\nκαι μισό\nthree\n";
    expect(read(root, "a.ts")).toBe(after);
    expect(done).toEqual({
      ok: true,
      effect: "done",
      text: `a.ts is changed. Around the change it is now:\ndigest ${digest(after)}\n1|one\n2|δύο\n3|και μισό\n4|three`,
    });
    const next = await call("edit", {
      path: "a.ts",
      digest: digest(after),
      edits: [{ from: 4, text: "" }],
    });
    expect([next.ok, read(root, "a.ts")]).toEqual([true, "one\nδύο\nκαι μισό\n"]);
  });

  it("writes nothing for a stale digest, for no change, for a missing file and for wrong arguments", async () => {
    const { call, root } = await world({ files: { "a.ts": "one\n" } });
    const good = digest("one\n");
    const codes = [];
    for (const values of [
      { path: "a.ts", digest: digest("two\n"), edits: [{ from: 1, text: "x" }] },
      { path: "a.ts", digest: good, edits: [{ from: 1, text: "one" }] },
      { path: "b.ts", digest: good, edits: [{ from: 1, text: "x" }] },
      { path: "a.ts", digest: good, edits: [{ from: 9, text: "x" }] },
      { path: "a.ts", digest: good, edits: [] },
      { path: "a.ts", digest: good, edits: [{ from: "1", text: "x" }] },
    ])
      codes.push((await call("edit", values)).code);
    expect(codes).toEqual([
      "ERR_STALE_BASE",
      "ERR_EDIT_NO_CHANGE",
      "ERR_FILE_MISSING",
      "ERR_EDIT_INVALID",
      "ERR_TOOL_ARGUMENTS",
      "ERR_TOOL_ARGUMENTS",
    ]);
    expect(read(root, "a.ts")).toBe("one\n");
  });

  it("does not overwrite a change that came between the plan and the write", async () => {
    const { tools, root, kernel, call } = await world({ files: { "a.ts": "one\n" } });
    let questions = 0;
    kernel.rule = () => {
      questions += 1;
      // The second round is the last look before the write.
      if (questions === 3) writeFileSync(join(root, "a.ts"), "of somebody else\n");
      return ALLOWS;
    };
    const edits = [{ from: 1, text: "mine" }];
    const late = await call("edit", { path: "a.ts", digest: digest("one\n"), edits });
    expect([late.code, late.effect, read(root, "a.ts")]).toEqual([
      "ERR_STALE_BASE",
      "none",
      "of somebody else\n",
    ]);
    tools.close();
  });
});

describe("write", () => {
  it("makes a file with its folders, and replaces one only with its digest", async () => {
    const { call, root } = await world({ files: { "a.txt": "παλιό" } });
    const made = await call("write", { path: "νέο/αρχείο.md", text: "γεια\n" });
    expect(made.text).toBe(`νέο/αρχείο.md is written: 1 lines, digest ${digest("γεια\n")}`);
    expect(read(root, "νέο/αρχείο.md")).toBe("γεια\n");
    expect((await call("write", { path: "a.txt", text: "x" })).code).toBe("ERR_FILE_EXISTS");
    const stale = await call("write", { path: "a.txt", text: "x", digest: digest("other") });
    expect(stale.code).toBe("ERR_STALE_BASE");
    const gone = await call("write", { path: "b.txt", text: "x", digest: digest("other") });
    expect(gone.code).toBe("ERR_STALE_BASE");
    expect(read(root, "a.txt")).toBe("παλιό");
    expect((await call("write", { path: "a.txt", text: "νέο", digest: digest("παλιό") })).ok).toBe(
      true,
    );
    expect(read(root, "a.txt")).toBe("νέο");
  });

  it("asks for reading and for writing, before it says anything about the file", async () => {
    const { call, kernel, root } = await world({ files: { "docs/a.txt": "x" } });
    kernel.rule = ({ permission }) => (permission === "fs_write" ? denies() : ALLOWS);
    const refused = await call("write", { path: "docs/a.txt", text: "y" });
    expect(refused.code).toBe("ERR_DENIED");
    expect(kernel.asked.map(({ permission }) => permission)).toEqual(["fs_read", "fs_write"]);
    expect(read(root, "docs/a.txt")).toBe("x");
  });
});

describe("the look at a write whose end nobody saw", () => {
  it("tells by the digests whether it happened, and removes the half file", async () => {
    const { tools, root } = await world({
      files: { "a.txt": "new", "b.txt": "old", "c.txt": "third" },
    });
    const effect = (target: string, before: string | null, after: string) => ({
      effect_id: "e",
      run_id: "run-1",
      kind: "file_write",
      target,
      state: "unknown" as const,
      ...(before === null ? {} : { expected_before_sha256: sha256Of(before) }),
      expected_after_sha256: sha256Of(after),
    });
    const go = new AbortController().signal;
    const part = join(root, `.${sha256Of("new").slice(0, 32)}.part`);
    writeFileSync(part, "n");
    expect(await tools.probe(effect("a.txt", "old", "new"), go)).toBe("applied");
    expect(await tools.probe(effect("b.txt", "old", "new"), go)).toBe("not_applied");
    expect(await tools.probe(effect("gone.txt", null, "new"), go)).toBe("not_applied");
    expect(await tools.probe(effect("gone.txt", "old", "new"), go)).toBe("unknown");
    expect(await tools.probe(effect("c.txt", "old", "new"), go)).toBe("unknown");
    expect(existsSync(part)).toBe(false);
  });
});
