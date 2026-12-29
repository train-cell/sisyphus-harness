/** The ways in which a model points at a place in a file, and what happens when the code program does not answer (plan §7.5). */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runTask } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import {
  args,
  call as callPart,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { editFormat, type FormatName } from "../src/code-intel/formats.ts";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { CORE_TOKENS, measure } from "../src/prompt/budget.ts";
import { ALL_OFF } from "../src/settings.ts";
import { type CodeWorldOptions, codeWorld } from "./support/code-world.ts";
import { kernelWorld } from "./support/kernel-world.ts";
import { keyOf } from "./support/made-up-key.ts";
import { read, removeFolders } from "./support/world.ts";

afterEach(async () => {
  await closeReplays();
  await removeFolders();
});
const digest = (text: string) => shortDigest(sha256Of(text));

const edited = (format: FormatName, text: string, extra: CodeWorldOptions = {}) =>
  codeWorld({ files: { "a.txt": text }, format, ...extra });
type Edited = Awaited<ReturnType<typeof edited>>;

/** The marks before the lines of the file, as the tool shows them. */
async function marksOf({ call }: Edited): Promise<string[]> {
  const { text } = await call("read", { path: "a.txt" });
  return text.split("\n").flatMap((line) => /^(\S+)\|/.exec(line)?.[1] ?? []);
}

describe("anchors", () => {
  const TEXT = "ένα\nδύο\nτρία\nτέσσερα\n";

  it("stand before each line, and each kind of edit reaches the program in its own form", async () => {
    const at = await edited("anchored", TEXT);
    const { call, intel, root } = at;
    const [one = "", two = "", three = "", four = ""] = await marksOf(at);
    expect(new Set([one, two, three, four]).size).toBe(4);
    const shown = await call("read", { path: "a.txt", from: 3 });
    expect(shown.text).toBe(
      `a.txt: lines 3-4 of 4\ndigest ${digest(TEXT)}\n${three}|τρία\n${four}|τέσσερα`,
    );
    const edits = [
      { from: one, text: "x" },
      { from: two, to: three, text: "" },
      { after: "start", text: "νέα" },
      { old: "σσε", text: "" },
    ];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    expect(intel.edits).toEqual([
      [
        { op: "replace", from: one, text: "x" },
        { op: "delete", from: two, to: three },
        { op: "insert_after", at: "start", text: "νέα" },
        { op: "replace_text", old: "σσε", new: "" },
      ],
    ]);
    const now = "νέα\nx\nτέρα\n";
    expect(read(root, "a.txt")).toBe(now);
    const [first, second, third] = await marksOf(at);
    expect(done.text).toBe(
      `a.txt is changed. Around the change it is now:\ndigest ${digest(now)}\n${first}|νέα\n${second}|x\n${third}|τέρα`,
    );
  });

  // Seen live on 2026-12-28: a model copied the whole line that `read` had shown, twice.
  it("may be written with the line that stands behind them, as read showed it", async () => {
    const at = await edited("anchored", TEXT);
    const { call, intel, root } = at;
    const [one = "", two = ""] = await marksOf(at);
    const [first = "", second = ""] = TEXT.split("\n");
    const values = (after: string) => ({
      ...{ path: "a.txt", digest: digest(TEXT) },
      edits: [{ after, text: "νέα" }],
    });
    // The signs of one line with the text of another say two things.
    const mixed = await call("edit", values(`${one}|${second}`));
    expect([mixed.code, read(root, "a.txt"), intel.edits]).toEqual(["ERR_EDIT_INVALID", TEXT, []]);
    expect((await call("edit", values(`${two}|${second}`))).ok).toBe(true);
    expect(intel.edits).toEqual([[{ op: "insert_after", at: two, text: "νέα" }]]);
    expect(read(root, "a.txt").split("\n").slice(0, 3)).toEqual([first, second, "νέα"]);
  });

  it("with their line are looked up by one question for each, however long the file is", async () => {
    const lines = Array.from({ length: 6_001 }, (_, n) =>
      n % 5 === 0 ? "}" : `const a${n} = ${n};`,
    );
    const long = `${lines.join("\n")}\n`;
    const { call, intel, root } = await edited("anchored", long);
    const page = await call("read", { path: "a.txt", from: 5_995 });
    const [name = "", end = ""] = page.text.split("\n").filter((line) => /a5994|\|\}$/.test(line));
    let asked = 0;
    intel.before = (what) => {
      if (what === "read") asked += 1;
    };
    const edits = [
      { after: name, text: "one" },
      { after: end, text: "two" },
    ];
    const done = await call("edit", { path: "a.txt", digest: digest(long), edits });
    expect([done.ok, done.ok ? "" : done.text, asked]).toEqual([true, "", 2]);
    expect(read(root, "a.txt").split("\n").slice(5_994, 5_998)).toEqual([
      "const a5994 = 5994;",
      "one",
      "}",
      "two",
    ]);
  });

  it("may bring any line: one with the same sign in it, an empty one, one of several and one with spaces at its end", async () => {
    const odd = "a | b\n}\nx\n}\n\nb\nb \n";
    const { call, root } = await edited("anchored", odd);
    const shown = (await call("read", { path: "a.txt" })).text.split("\n").slice(2);
    expect(shown).toHaveLength(7);
    const edits = shown.map((after, n) => ({ after, text: `after ${n + 1}` }));
    const done = await call("edit", { path: "a.txt", digest: digest(odd), edits });
    expect([done.ok, done.ok ? "" : done.text]).toEqual([true, ""]);
    const now = odd.split("\n").flatMap((line, n) => (n < 7 ? [line, `after ${n + 1}`] : [line]));
    expect(read(root, "a.txt").split("\n")).toEqual(now);
  });

  it("with a line that is theirs no more say that it has to be read again", async () => {
    const { call, root } = await edited("anchored", "}\nx\n}\n");
    const [, , , , last = ""] = (await call("read", { path: "a.txt" })).text.split("\n");
    const now = "}\nx\ny\n}\n";
    writeFileSync(join(root, "a.txt"), now);
    const values = (after: string) => ({
      ...{ path: "a.txt", digest: digest(now) },
      edits: [{ after, text: "z" }],
    });
    // The neighbour of the line is another one, so nobody knows which of the two is meant.
    expect((await call("edit", values(last))).text).toContain("read the lines again");
    const [one = ""] = (await call("read", { path: "a.txt", from: 2 })).text.split("\n").slice(2);
    const mixed = await call("edit", values(one.replace("|x", "|y")));
    expect([mixed.code, mixed.text]).toEqual([
      "ERR_EDIT_INVALID",
      expect.stringContaining("after has an anchor and the text of another line"),
    ]);
    expect(read(root, "a.txt")).toBe(now);
  });

  it("without a clear place write nothing, and the program is not even asked", async () => {
    const at = await edited("anchored", TEXT);
    const { call, intel, root } = at;
    const [one = "", two = ""] = await marksOf(at);
    const wrong = [
      { text: "x" },
      { from: one, after: two, text: "x" },
      { to: two, old: "x", text: "x" },
      { after: one, text: "" },
    ];
    for (const edit of wrong) {
      const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits: [edit] });
      expect([edit, done.code]).toEqual([edit, "ERR_EDIT_INVALID"]);
    }
    const stale = { path: "a.txt", digest: digest("x"), edits: [{ from: one, text: "x" }] };
    expect((await call("edit", stale)).code).toBe("ERR_STALE_BASE");
    expect([intel.edits, read(root, "a.txt")]).toEqual([[], TEXT]);
  });

  // The calls that a model of 35 billion parameters made on 2026-12-27, before it found the form.
  it("say what was expected when a model gives the text of a line for them", async () => {
    const at = await edited("anchored", TEXT);
    const { call, intel, root } = at;
    const [one = "", two = ""] = await marksOf(at);
    const now = digest(TEXT);
    const told = async (values: object) => {
      const { code, text } = await call("edit", { path: "a.txt", ...values });
      return [code, text] as const;
    };
    const noText = await told({ digest: now, edits: [{ from: "ένα", to: "νέα" }] });
    expect(noText[0]).toBe("ERR_TOOL_ARGUMENTS");
    expect(noText[1]).toContain("edits[0].text");
    expect(noText[1]).toContain(
      "the new lines go into text. to is the anchor of the last old line",
    );
    const noDigest = await told({ edits: [{ from: one, text: "νέα" }] });
    expect(noDigest[0]).toBe("ERR_EDIT_INVALID");
    expect(noDigest[1]).toContain("digest is the 12 signs after the word digest in what read gave");
    // Three calls of 2026-12-28: without a digest, with it in the edit, and with the anchor beside the edits.
    expect(noDigest[1]).toContain("beside path and edits");
    const inside = await told({ edits: [{ after: one, digest: now, text: "νέα" }] });
    expect(inside[0]).toBe("ERR_TOOL_ARGUMENTS");
    expect(inside[1]).toContain("digest stands beside path and edits, not in an edit");
    const beside = await told({ digest: now, after: one, edits: [{ after: one, text: "νέα" }] });
    expect(beside[0]).toBe("ERR_TOOL_ARGUMENTS");
    expect(beside[1]).toContain("from, to, after, old and text stand in an edit of edits");
    // Lines of the file in the place of the digest: the file is as it was, so reading it again would help nobody.
    const lines = await told({
      digest: `${one}|ένα\n${two}|δύο`,
      edits: [{ from: one, text: "x" }],
    });
    expect(lines[0]).toBe("ERR_EDIT_INVALID");
    expect(lines[1]).toContain("digest is the 12 signs after the word digest in what read gave");
    for (const edit of [
      { from: "ένα", text: "νέα" },
      { from: one, to: "δύο και κάτι", text: "νέα" },
      { after: "if len(argv) < 2:", text: "νέα" },
    ]) {
      const [code, text] = await told({ digest: now, edits: [edit] });
      expect([edit, code]).toEqual([edit, "ERR_EDIT_INVALID"]);
      expect(text).toContain("the signs before | in what read gave");
      expect(text).toContain("old");
      expect(text).not.toMatch(/ένα|δύο|argv/);
    }
    expect([intel.edits, read(root, "a.txt")]).toEqual([[], TEXT]);
    // What fits is not explained.
    const right = await told({ digest: now, edits: [{ from: one, text: "νέα" }] });
    expect(right[1]).toContain("a.txt is changed");
  });

  it("are explained in a whole run too, where the runtime looks at the arguments before the tool does", async () => {
    const at = await kernelWorld({ "a.txt": TEXT }, {}, { code: { format: "anchored" } });
    const edit = { path: "a.txt", edits: [{ from: "ένα", to: "νέα" }] };
    const turns = [calls(callPart("c", "edit"), args(edit)), says(text("Έτοιμο."))];
    const { adapter, bodies } = await replay("openai", turns);
    await runTask(at.contract, {
      ...{ provider: adapter, modelId: "replay-model", systemPrompt: "Είσαι βοηθός." },
      ...{ host: at.tools, gate: at.tools, store: at.store },
    });
    expect(bodies[1]).toContain(
      "the new lines go into text. to is the anchor of the last old line",
    );
  });

  // That model gave the old text and no digest in one run after the other, and lost a turn each time.
  it("are not needed for old text that stands in the file once, and neither is the digest", async () => {
    const at = await edited("anchored", TEXT);
    const { call, root } = at;
    const [one = ""] = await marksOf(at);
    const edit = (...edits: object[]) => call("edit", { path: "a.txt", edits });
    const both = await edit({ old: "δύο\n", text: "2\n" }, { old: "τέσσ", text: "ΤΕΣΣ" });
    expect(both.text).toContain("a.txt is changed");
    const now = "ένα\n2\nτρία\nΤΕΣΣερα\n";
    expect(read(root, "a.txt")).toBe(now);
    // Text that is not there, or twice, says nothing about the place.
    for (const old of ["δύο", "α\n", ""])
      expect([old, (await edit({ old, text: "x" })).ok]).toEqual([old, false]);
    // An anchor and a number of a line hold for one content only.
    for (const other of [{ from: one }, { after: one }, { after: "start" }, { from: "#1" }]) {
      const mixed = await edit({ old: "ένα", text: "1" }, { ...other, text: "x" });
      expect([other, mixed.code]).toEqual([other, "ERR_EDIT_INVALID"]);
      expect(mixed.text).toContain("digest is the 12 signs");
    }
    const stale = { path: "a.txt", digest: digest(TEXT), edits: [{ old: "ένα", text: "1" }] };
    expect((await call("edit", stale)).code).toBe("ERR_STALE_BASE");
    expect(read(root, "a.txt")).toBe(now);
  });

  it("become line numbers while the program is gone, and edits go on", async () => {
    const at = await edited("anchored", TEXT, { canLose: true });
    const { call, root, losesCodeProgram } = at;
    const [one = ""] = await marksOf(at);
    losesCodeProgram();
    const shown = await call("read", { path: "a.txt" });
    expect(shown.text).toContain("#1|ένα\n#2|δύο\n#3|τρία");
    const edits = [
      { from: "#2|δύο", to: "#4", text: "2" },
      { after: "start", text: "0" },
    ];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    const text = "0\nένα\n2\n";
    expect([read(root, "a.txt"), done.text.endsWith("#1|0\n#2|ένα\n#3|2")]).toEqual([text, true]);
    const now = digest(text);
    for (const edit of [
      { from: "#1", to: one, text: "x" },
      { from: "#0", text: "x" },
      { from: "#9", text: "x" },
      { from: "#2|2", text: "x" },
    ]) {
      const refused = await call("edit", { path: "a.txt", digest: now, edits: [edit] });
      expect([edit, refused.code]).toEqual([edit, "ERR_EDIT_INVALID"]);
    }
    for (const from of [one, `${one}|ένα`]) {
      const old = { path: "a.txt", digest: now, edits: [{ from, text: "x" }] };
      const lost = await call("edit", old);
      expect([lost.code, read(root, "a.txt")]).toEqual(["ERR_CODE_STOPPED", text]);
    }
  });

  it("of another version of the file are not shown, and a wrong piece is not written", async () => {
    const at = await edited("anchored", TEXT);
    const { call, intel, root } = at;
    const [one = ""] = await marksOf(at);
    const other = "κάτι άλλο\n";
    const now = () => read(root, "a.txt");
    // Somebody changes the file after our look at it and before the look of the program.
    intel.before = (what) => {
      if (what === "read") writeFileSync(join(root, "a.txt"), other);
    };
    expect((await call("read", { path: "a.txt" })).code).toBe("ERR_STALE_BASE");
    writeFileSync(join(root, "a.txt"), TEXT);
    intel.before = (what) => {
      if (what === "propose") writeFileSync(join(root, "a.txt"), other);
    };
    const values = { path: "a.txt", digest: digest(TEXT), edits: [{ from: one, text: "x" }] };
    expect([(await call("edit", values)).code, now()]).toEqual(["ERR_STALE_BASE", other]);
    writeFileSync(join(root, "a.txt"), TEXT);
    intel.before = () => undefined;
    // stands in: a piece that is damaged on its way. The program and the kernel make none.
    intel.damages = (piece) => ({ ...piece, insert_hex: `00${piece.insert_hex}` });
    expect([(await call("edit", values)).code, now()]).toEqual(["ERR_STALE_BASE", TEXT]);
  });

  it("go to a script too, and a page with them keeps its size", async () => {
    const long = `${Array.from({ length: 3_000 }, (_, index) => `γραμμή ${index}`).join("\n")}\n`;
    const { call } = await edited("anchored", long, {
      settings: { ...ALL_OFF, codeMode: true, outputBytes: 4_000 },
    });
    const script =
      'const part = await tools.read({ path: "a.txt", from: 5, lines: 2 }); const all = await tools.read({ path: "a.txt" }); return [part.marks, all.marks, all.total]';
    const [marks, ...rest] = JSON.parse((await call("code", { script })).text) as unknown[];
    expect(rest).toEqual([null, 3000]);
    const two = await call("read", { path: "a.txt", from: 5, lines: 2 });
    const shown = [...two.text.matchAll(/^(\S+)\|γραμμή (\d+)$/gm)];
    expect(shown.map(([, mark, number]) => [mark, number])).toEqual([
      [(marks as string[])[0], "4"],
      [(marks as string[])[1], "5"],
    ]);
    const page = await call("read", { path: "a.txt", from: 2_500 });
    expect(Buffer.byteLength(page.text)).toBeLessThanOrEqual(4_000);
    const last = /\n\S+\|γραμμή (\d+)\n\[more: read from (\d+)\]$/.exec(page.text);
    // The words begin with 0 and the lines with 1.
    expect(Number(last?.[2])).toBe(Number(last?.[1]) + 2);
  });
});

describe("a private key beside the lines that somebody wants", () => {
  const key = keyOf();
  const TEXT = ["a", ...key, "b", "c", "d", ""].join("\n");
  const showsNone = (text: string) => {
    for (const line of key.slice(1, -1)) expect(text).not.toContain(line);
  };

  it("is shown neither to a script nor behind anchors, and no edit shows it", async () => {
    const { call } = await edited("anchored", TEXT, { settings: { ...ALL_OFF, codeMode: true } });
    const script = 'return await tools.read({ path: "a.txt", from: 6 })';
    const given = await call("code", { script });
    expect(given.ok).toBe(true);
    expect(given.text).toContain("b\\nc\\nd");
    showsNone(given.text);
    const page = await call("read", { path: "a.txt", from: 6 });
    showsNone(page.text);
    const [mark = ""] = /\S+(?=\|b$)/m.exec(page.text) ?? [];
    const edits = [{ from: mark, text: "B" }];
    const done = await call("edit", { path: "a.txt", digest: digest(TEXT), edits });
    expect(done.text).toContain("|B");
    showsNone(done.text);
  });

  it("is not shown after a patch, or after a text that takes the place of another", async () => {
    const patched = await edited("patch", TEXT);
    const patch = "@@ -16,2 +16,2 @@\n-c\n+C\n d\n";
    const one = await patched.call("edit", { path: "a.txt", patch });
    const replaced = await edited("replace", TEXT);
    const other = await replaced.call("edit", {
      path: "a.txt",
      edits: [{ old: "b\nc", text: "x" }],
    });
    for (const { text } of [one, other]) showsNone(text);
    expect([one.ok, one.text.includes("|C")]).toEqual([true, true]);
  });
});

describe("text and patches", () => {
  it("need no digest, but one of another content is refused", async () => {
    const patch = "@@ -1 +1 @@\n-α α\n+β β\n";
    for (const [name, values, parts] of [
      [
        "replace",
        { edits: [{ old: "α", text: "β", times: 2 }] },
        [{ op: "replace_text", old: "α", new: "β", times: 2 }],
      ],
      ["patch", { patch }, [{ op: "patch", patch }]],
    ] as const) {
      const { call, intel, root } = await edited(name, "α α\n");
      expect((await call("read", { path: "a.txt" })).text).toContain("\n1|α α");
      const stale = await call("edit", { path: "a.txt", digest: digest("x"), ...values });
      expect([stale.code, intel.edits]).toEqual(["ERR_STALE_BASE", []]);
      const done = await call("edit", { path: "a.txt", ...values });
      expect([done.ok, done.text.endsWith("\n1|β β")]).toEqual([true, true]);
      expect([intel.edits, read(root, "a.txt")]).toEqual([[parts], "β β\n"]);
    }
  });
});

describe("a patch", () => {
  it("whose lines have moved is put where they are now, and the answer says so", async () => {
    const at = await edited("patch", "0\n0\n0\nένα\nδύο\nτρία\n");
    const patch = "@@ -1,3 +1,3 @@\n ένα\n-δύο\n+2\n τρία\n";
    const done = await at.call("edit", { path: "a.txt", patch });
    expect([done.ok, read(at.root, "a.txt")]).toEqual([true, "0\n0\n0\nένα\n2\nτρία\n"]);
    expect(done.text.split("\n").slice(-2)).toEqual([
      "6|τρία",
      "[hunk 1 names line 1 and was used at line 4, the only place where its lines stand]",
    ]);
  });
});

describe("every form", () => {
  it.each(["anchored", "replace", "patch"] as const)(
    "%s fits into the budget of the prompt",
    async (name) => {
      const { intel } = await codeWorld();
      const report = await measure([], undefined, editFormat(name, intel));
      expect(report.over).toEqual([]);
      expect(report.coreTokens).toBeLessThanOrEqual(CORE_TOKENS);
    },
  );
});

describe("the look after an edit", () => {
  it("adds its words to the answer, for a script too, and never holds up a stop", async () => {
    const { call, root, seen, behaves } = await codeWorld({
      files: { "a.py": "α = 1\n" },
      settings: { ...ALL_OFF, codeMode: true },
    });
    const edits = [{ from: 1, text: "κάτι()" }];
    const done = await call("edit", { path: "a.py", digest: digest("α = 1\n"), edits });
    const problems = "New problems after this change:\na.py:1:1 error [fake 7]: nobody has κάτι";
    expect(done.text.endsWith(`1|κάτι()\n${problems}`)).toBe(true);
    const script = 'return (await tools.write({ path: "b.py", text: "άλλο()" })).problems';
    expect((await call("code", { script })).text).toContain("b.py:1:1 error [fake 7]: nobody has");
    expect(seen).toEqual([
      [{ path: "a.py", before: "α = 1\n", after: "κάτι()\n" }],
      [{ path: "b.py", before: null, after: "άλλο()" }],
    ]);
    // Nothing is said about a change that was not made.
    writeFileSync(join(root, "a.py"), "δ = 1\n");
    await call("edit", { path: "a.py", digest: digest("κάτι()\n"), edits });
    expect(seen).toHaveLength(2);
    // The server says nothing more, and nobody waits for it after a stop. What was written is said.
    behaves({ silent: ["textDocument/diagnostic"] });
    const stop = new AbortController();
    const writing = call("write", { path: "c.py", text: "γ()" }, stop.signal);
    await expect.poll(() => seen.length).toBe(3);
    stop.abort();
    expect(await writing).toMatchObject({ ok: true, effect: "done" });
    expect(read(root, "c.py")).toBe("γ()");
  });
});
