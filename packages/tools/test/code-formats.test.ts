/** The ways in which a model points at a place in a file, and what happens when the code program does not answer (plan §7.5). */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { CodeAccess, PatchProposal } from "../src/code-intel/access.ts";
import { editFormat, type FormatName } from "../src/code-intel/formats.ts";
import { ToolError } from "../src/errors.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import type { Change } from "../src/files/edit-watch.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { CORE_TOKENS, measure } from "../src/prompt/budget.ts";
import { ALL_OFF } from "../src/settings.ts";
import { read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);
const digest = (text: string) => shortDigest(sha256Of(text));

/** Stands in for the kernel: it remembers what it was asked and answers what a test wants. */
class FakeCode {
  readonly parts: JsonValue[][] = [];
  isDown = false;
  text = "";
  next: Partial<PatchProposal> & { text?: string } = {};

  readonly read: CodeAccess["read"] = async (_path, from, count) => {
    if (this.isDown) throw new ToolError("ERR_CODE_STOPPED", "the program is gone", "none");
    const all = this.text.split("\n").slice(0, -1);
    const lines = all.map((text, index) => ({ line: index + 1, anchor: `a${index + 1}`, text }));
    return {
      sha256: sha256Of(this.text),
      count: all.length,
      lines: lines.slice(from - 1, from - 1 + count),
      is_utf8: true,
    };
  };

  readonly propose: CodeAccess["propose"] = async (_path, base, edits) => {
    if (this.isDown) throw new ToolError("ERR_CODE_STOPPED", "the program is gone", "none");
    this.parts.push([...edits]);
    const { text = "", ...rest } = this.next;
    return {
      ...{ before_sha256: base, after_sha256: sha256Of(text), at: 0 },
      ...{ remove: Buffer.byteLength(this.text), insert_hex: Buffer.from(text).toString("hex") },
      ...{ diff: "", added: 1, removed: 1, remarks: [] },
      near: [{ line: 1, anchor: "n1", text: "νέα" }],
      ...rest,
    };
  };
}

async function edited(name: FormatName, text: string, extra: object = {}) {
  const code = new FakeCode();
  code.text = text;
  const options = { files: { "a.txt": text }, editFormat: editFormat(name, code), ...extra };
  return { code, ...(await world(options)) };
}

describe("anchors", () => {
  const TEXT = "ένα\nδύο\nτρία\n";

  it("stand before each line, and each kind of edit reaches the program in its own form", async () => {
    const { call, code, root } = await edited("anchored", TEXT);
    const shown = await call("read", { path: "a.txt", from: 2 });
    expect(shown.text).toBe(`a.txt: lines 2-3 of 3\ndigest ${digest(TEXT)}\na2|δύο\na3|τρία`);
    code.next = { text: "νέα\n", remarks: ["moved by 2 lines"] };
    const edits = [
      { from: "a1", text: "x" },
      { from: "a1", to: "a2", text: "" },
      { after: "start", text: "x" },
      { old: "δύο", text: "" },
    ];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    expect(code.parts).toEqual([
      [
        { op: "replace", from: "a1", text: "x" },
        { op: "delete", from: "a1", to: "a2" },
        { op: "insert_after", at: "start", text: "x" },
        { op: "replace_text", old: "δύο", new: "" },
      ],
    ]);
    expect(done.text).toBe(
      `a.txt is changed. Around the change it is now:\ndigest ${digest("νέα\n")}\nn1|νέα\n[moved by 2 lines]`,
    );
    expect(read(root, "a.txt")).toBe("νέα\n");
  });

  it("without a clear place write nothing, and the program is not even asked", async () => {
    const { call, code, root } = await edited("anchored", TEXT);
    const wrong = [
      { text: "x" },
      { from: "a1", after: "a2", text: "x" },
      { to: "a2", old: "x", text: "x" },
      { after: "a1", text: "" },
    ];
    for (const edit of wrong) {
      const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits: [edit] });
      expect([edit, done.code]).toEqual([edit, "ERR_EDIT_INVALID"]);
    }
    const stale = { path: "a.txt", digest: digest("x"), edits: [{ from: "a1", text: "x" }] };
    expect((await call("edit", stale)).code).toBe("ERR_STALE_BASE");
    expect([code.parts, read(root, "a.txt")]).toEqual([[], TEXT]);
  });

  it("become line numbers while the program is gone, and edits go on", async () => {
    const { call, code, root } = await edited("anchored", TEXT);
    code.isDown = true;
    const shown = await call("read", { path: "a.txt" });
    expect(shown.text).toContain("#1|ένα\n#2|δύο\n#3|τρία");
    const edits = [
      { from: "#2", to: "#3", text: "2" },
      { after: "start", text: "0" },
    ];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    expect([read(root, "a.txt"), done.text.endsWith("#1|0\n#2|ένα\n#3|2")]).toEqual([
      "0\nένα\n2\n",
      true,
    ]);
    const now = digest("0\nένα\n2\n");
    for (const edit of [
      { from: "#1", to: "a2", text: "x" },
      { from: "#0", text: "x" },
      { from: "#9", text: "x" },
    ]) {
      const refused = await call("edit", { path: "a.txt", digest: now, edits: [edit] });
      expect([edit, refused.code]).toEqual([edit, "ERR_EDIT_INVALID"]);
    }
    const lost = await call("edit", {
      path: "a.txt",
      digest: now,
      edits: [{ from: "a1", text: "x" }],
    });
    expect([lost.code, read(root, "a.txt")]).toEqual(["ERR_CODE_STOPPED", "0\nένα\n2\n"]);
  });

  it("of another version of the file are not shown, and a wrong piece is not written", async () => {
    const { call, code, root } = await edited("anchored", TEXT);
    code.text = "κάτι άλλο\n";
    expect((await call("read", { path: "a.txt" })).code).toBe("ERR_STALE_BASE");
    code.next = { text: "νέα\n", after_sha256: sha256Of("other") };
    const edits = [{ from: "a1", text: "x" }];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    expect([done.code, read(root, "a.txt")]).toEqual(["ERR_STALE_BASE", TEXT]);
  });

  it("go to a script too, and a page with them keeps its size", async () => {
    const long = `${Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n")}\n`;
    const { call } = await edited("anchored", long, {
      settings: { ...ALL_OFF, codeMode: true, outputBytes: 4_000 },
    });
    const script =
      'const part = await tools.read({ path: "a.txt", from: 5, lines: 2 }); const all = await tools.read({ path: "a.txt" }); return [part.marks, all.marks, all.total]';
    expect((await call("code", { script })).text).toBe('[["a5","a6"],null,3000]');
    const page = await call("read", { path: "a.txt", from: 2_500 });
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(4_000);
    const last = /\na(\d+)\|γραμμή \d+\n\[more: read from (\d+)\]$/.exec(page.text);
    expect(Number(last?.[2])).toBe(Number(last?.[1]) + 1);
  });
});

describe("text and patches", () => {
  it("need no digest, but one of another content is refused", async () => {
    for (const [name, values, parts] of [
      [
        "replace",
        { edits: [{ old: "α", text: "β", times: 2 }] },
        [{ op: "replace_text", old: "α", new: "β", times: 2 }],
      ],
      ["patch", { patch: "@@ -1 +1 @@" }, [{ op: "patch", patch: "@@ -1 +1 @@" }]],
    ] as const) {
      const { call, code, root } = await edited(name, "α\n");
      code.next = { text: "β\n" };
      expect((await call("read", { path: "a.txt" })).text).toContain("\n1|α");
      const stale = await call("edit", { path: "a.txt", digest: digest("x"), ...values });
      expect(stale.code).toBe("ERR_STALE_BASE");
      const done = await call("edit", { path: "a.txt", ...values });
      expect([done.ok, done.text.endsWith("\n1|νέα")]).toEqual([true, true]);
      expect([code.parts, read(root, "a.txt")]).toEqual([[parts], "β\n"]);
    }
  });
});

describe("every form", () => {
  it.each(["anchored", "replace", "patch"] as const)(
    "%s fits into the budget of the prompt",
    async (name) => {
      const report = await measure([], undefined, editFormat(name, new FakeCode()));
      expect(report.over).toEqual([]);
      expect(report.coreTokens).toBeLessThanOrEqual(CORE_TOKENS);
    },
  );
});

describe("the look after an edit", () => {
  it("adds its words to the answer, for a script too, and never holds up a stop", async () => {
    const seen: (readonly Change[])[] = [];
    const watch = {
      after: async (changes: readonly Change[]) => {
        seen.push(changes);
        return "New problems after this change:\na.txt:1:1 error: κάτι";
      },
    };
    const { call, root } = await world({ files: { "a.txt": "α\n" }, watch });
    const edits = [{ from: 1, text: "β" }];
    const done = await call("edit", { path: "a.txt", digest: digest("α\n"), edits });
    expect(done.text.endsWith("1|β\nNew problems after this change:\na.txt:1:1 error: κάτι")).toBe(
      true,
    );
    const script = 'return (await tools.write({ path: "b.txt", text: "γ" })).problems';
    expect((await call("code", { script })).text).toContain("a.txt:1:1 error: κάτι");
    expect(seen).toEqual([
      [{ path: "a.txt", before: "α\n", after: "β\n" }],
      [{ path: "b.txt", before: null, after: "γ" }],
    ]);
    // Nothing is said about a change that was not made.
    writeFileSync(join(root, "a.txt"), "δ\n");
    await call("edit", { path: "a.txt", digest: digest("β\n"), edits });
    expect(seen).toHaveLength(2);
  });
});
