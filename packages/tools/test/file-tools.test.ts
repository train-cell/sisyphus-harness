import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shortDigest } from "../src/files/edit-format.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { ALL_OFF } from "../src/settings.ts";
import { keyOf } from "./support/made-up-key.ts";
import { read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);
const digest = (text: string) => shortDigest(sha256Of(text));

describe("a private key in an ordinary file", () => {
  const key = keyOf("RSA ");
  const file = ["# notes", "a: 1", ...key, "b: 2", "c: 3", ""].join("\n");
  const inKey = key.slice(1, -1);
  const showsNone = (text: string) => {
    for (const line of inKey) expect(text).not.toContain(line);
  };

  it("is not shown by a page that begins inside of it, and the other lines keep their numbers", async () => {
    const { call } = await world({ files: { "notes.md": file } });
    for (const from of [3, 4, 9, 15, 16]) {
      const { ok, text } = await call("read", { path: "notes.md", from });
      expect(ok).toBe(true);
      showsNone(text);
      expect(text).toContain("17|b: 2");
      expect(text).toContain("private key removed");
    }
    const one = await call("read", { path: "notes.md", from: 7, lines: 2 });
    expect(one.text).toContain("7|[private key removed]\n8|[private key removed]");
    const after = await call("read", { path: "notes.md", from: 17 });
    expect(after.text).toContain("17|b: 2\n18|c: 3");
    expect(after.text).not.toContain("removed");
  });

  it("is not shown around an edit beside it", async () => {
    for (const [from, text] of [
      [17, "b: 3"],
      [2, "a: 2"],
    ] as const) {
      const { call } = await world({ files: { "notes.md": file } });
      const edits = [{ from, text }];
      const done = await call("edit", { path: "notes.md", digest: digest(file), edits });
      expect(done.ok).toBe(true);
      expect(done.text).toContain(`${from}|${text}`);
      showsNone(done.text);
    }
  });

  it("ends where the text goes on, also when nobody has closed it", async () => {
    const open = [...key.slice(0, -1), "", "fn main() {", "  run();", "}", ""].join("\n");
    const { call } = await world({ files: { "a.rs": open } });
    showsNone((await call("read", { path: "a.rs", from: 5 })).text);
    const code = await call("read", { path: "a.rs", from: 14 });
    expect(code.text).toContain("15|fn main() {\n16|  run();\n17|}");
  });

  it("is looked for in a strange text within a moment", async () => {
    const text = `${key[0]}\n${"\\n".repeat(200_000)}x${" ".repeat(1_000_000)}x\n`;
    const { call } = await world({ files: { "a.txt": text } });
    const began = performance.now();
    expect((await call("read", { path: "a.txt", from: 2 })).ok).toBe(true);
    // One that begins anew at each sign needs minutes.
    expect(performance.now() - began).toBeLessThan(10_000);
  });

  it("is no reason to hide code that knows both of its lines", async () => {
    const lines = ["const from = 1;", `const a = "${key[0]}";`, "const to = found(a);"];
    const code = [...lines, `const b = "${key.at(-1)}";`, "use(a, b);", ""].join("\n");
    const { call } = await world({ files: { "a.ts": code } });
    const { text } = await call("read", { path: "a.ts", from: 3 });
    expect(text).toContain("3|const to = found(a);");
    expect(text).toContain("5|use(a, b);");
  });

  it("is no reason to hide what only speaks of one", async () => {
    const lines = [
      `if (text.includes("${key[0]}")) stop();`,
      "const next = 1;",
      "aVeryLongNameThatLooksLikeAKeyAndIsNone",
      "",
    ];
    const { call } = await world({ files: { "a.ts": lines.join("\n") } });
    const { text } = await call("read", { path: "a.ts", from: 2 });
    expect(text).toContain("2|const next = 1;\n3|aVeryLongName");
  });

  it("is found when several stand one behind the other, also of PGP", async () => {
    // Without an end after its last line, as `cat a.pem b.pem` puts them together.
    const [first, second] = [keyOf(), keyOf("EC ", 3)];
    const both = [...first.slice(0, -1), `${first.at(-1)}${second[0]}`, ...second.slice(1), "x"];
    const pgp = keyOf("PGP ", 5).map((line) => line.replace("KEY-----", "KEY BLOCK-----"));
    const { call } = await world({
      files: { "both.txt": both.join("\n"), "mail.txt": pgp.join("\n") },
    });
    const { text } = await call("read", { path: "both.txt", from: 8 });
    showsNone(text);
    expect(text.split("\n").at(-1)).toBe(`${both.length}|x`);
    showsNone((await call("read", { path: "mail.txt", from: 3 })).text);
    showsNone((await call("read", { path: "mail.txt" })).text);
  });

  it("is found in a comment, in a text of YAML and with the ends of lines of Windows", async () => {
    for (const [before, end] of [
      ["# ", "\n"],
      ["    ", "\n"],
      ["", "\r\n"],
      ["  + ", "\n"],
    ]) {
      const lines = ["x: |", ...key.map((line) => `${before}${line}`), "y: 1", ""].join(end);
      const { call } = await world({ files: { "a.yaml": lines } });
      const { text } = await call("read", { path: "a.yaml", from: 5 });
      showsNone(text);
      expect(text).toContain("16|y: 1");
    }
  });
});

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
    const { call } = await world();
    expect((await call("bash", { command: "echo α; echo β; echo γ" })).ok).toBe(true);
    const sha256 = sha256Of("α\nβ\nγ\n");
    const shown = await call("read", { path: `evidence://${sha256}`, from: 2 });
    expect(shown.text).toBe(`evidence://${sha256}: lines 2-3 of 3\n2|β\n3|γ`);
    const unknown = await call("read", { path: `evidence://${"0".repeat(64)}` });
    expect([unknown.ok, unknown.code]).toEqual([false, "ERR_NOT_FOUND"]);
  });

  it("asks the kernel about the real place, and reads nothing when it says no", async () => {
    const { call, kernel, root } = await world({ files: { ".env": "KEY=1" } });
    const refused = await call("read", { path: "./x/../.env" });
    expect([refused.code, refused.text]).toEqual([
      "ERR_DENIED",
      "Files like this hold passwords and keys. (environment-files)",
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

  // Seen live on 2026-12-28: a model named the last line of a function as the place for a new one, and the function lost it.
  it("says which line is gone when something new took the place of one", async () => {
    const before = "def a():\n    return 1\n";
    const { call, root } = await world({ files: { "a.py": before } });
    const added = "\n\n# Why.\ndef b():\n    x = 2\n    return x";
    const lost = await call("edit", {
      path: "a.py",
      digest: digest(before),
      edits: [{ from: 2, text: added }],
    });
    const now = read(root, "a.py");
    expect(now).toBe(`def a():\n${added}\n`);
    expect(lost.text.split("\n").at(-1)).toBe(
      "[gone from the file: `    return 1`. If it should stay, put it back]",
    );
  });

  it.each<[string, string, number?]>([
    ["the line stands in the new text", "    return 1\n\n\ndef b():\n    x = 2\n    return x"],
    ["the line is only written in another way", "    x = 1\n    y = x\n    return y"],
    ["it was only moved in", "    if True:\n        # Why.\n        x = 1\n        return 1"],
    ["the lines are taken away", ""],
    ["the lines of a whole part are written anew", "1\n2\n3\n4\n5\n6\n7\n8", 5],
  ])("says nothing about it when %s", async (_, text, to = 2) => {
    const before = "def a():\n    return 1\nb\nc\nd\n";
    const { call } = await world({ files: { "a.py": before } });
    const edits = [{ from: 2, to, text }];
    const done = await call("edit", { path: "a.py", digest: digest(before), edits });
    expect([done.ok, done.text.includes("gone")]).toEqual([true, false]);
  });

  // The first one stands in a recorded task of E5: four of its thirty edits were told that a line is gone.
  it.each([
    [
      "    return round(cm / 2.54)",
      "    return round(cm / 2.54, 2)\n\n\ndef centimetres(inch):\n    x = inch * 2.54\n    y = round(x, 2)\n    return y",
    ],
    ["def f(a):", "def f(a, b=None):\n    if b:\n        g(b)\n        h(b)\n        i(b)"],
    ["    pass", "    x = 1\n    y = 2\n    z = x + y\n    return z"],
    [`    # TO${"DO"}: write it`, "    x = 1\n    y = 2\n    z = x + y\n    return z"],
    ['    raise NotImplementedError("later")', "    x = 1\n    y = 2\n    z = x + y\n    return z"],
  ])("says nothing about a line that was only changed or held a place: %s", async (line, text) => {
    const before = `a\n${line}\nz\n`;
    const { call } = await world({ files: { "a.py": before } });
    const edits = [{ from: 2, text }];
    const done = await call("edit", { path: "a.py", digest: digest(before), edits });
    expect([done.ok, done.text.includes("gone")]).toEqual([true, false]);
  });

  it("still names a line of signs alone, such as the end of a part", async () => {
    const before = "f() {\n  g();\n}\n";
    const { call } = await world({ files: { "a.ts": before } });
    const edits = [{ from: 3, text: "h(1);\ni(2);\nj(3);\nk(4);" }];
    const done = await call("edit", { path: "a.ts", digest: digest(before), edits });
    expect(done.text).toContain("[gone from the file: `}`.");
  });

  it("does not show a credential in the note that read has hidden", async () => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    // Longer than the note shows of a line, so its end is cut off, and what is left has not the form of a token any more.
    const token = `${part({ alg: "none" })}.${part({ sub: "x".repeat(150) })}.${"s".repeat(43)}`;
    const inside = "MIIEv".repeat(12);
    const [begin, end] = ["BEGIN", "END"].map((word) => `-----${word} PRIVATE KEY-----`);
    const key = [begin, inside, end];
    const before = ["a", `t: ${token}`, "b", "c", "d", ...key, "e", ""].join("\n");
    for (const [from, hidden] of [
      [2, token.slice(0, 40)],
      [7, inside],
    ] as const) {
      const { call } = await world({ files: { "a.txt": before } });
      const shown = await call("read", { path: "a.txt" });
      expect(shown.text).not.toContain(hidden);
      const edits = [{ from, text: "1\n2\n3\n4\n5" }];
      const done = await call("edit", { path: "a.txt", digest: digest(before), edits });
      expect(done.ok).toBe(true);
      expect(done.text.split("\n").at(-1)).toBe(
        "[gone from the file: a line with a credential that is not shown. If it should stay, put it back]",
      );
      expect(done.text).not.toContain(hidden);
    }
  });

  it("keeps the note about lost lines short, whatever they hold", async () => {
    const before = `a\n${"`x` ".repeat(400)}\nb\n`;
    const { call } = await world({ files: { "a.txt": before } });
    const edits = [{ from: 2, text: "1\n2\n3\n4\n5" }];
    const done = await call("edit", { path: "a.txt", digest: digest(before), edits });
    const note = done.text.split("\n").at(-1) ?? "";
    expect(note.startsWith("[gone from the file: `")).toBe(true);
    expect(Buffer.byteLength(note)).toBeLessThan(260);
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
    // The second round is the last look before the write.
    kernel.beforeAnswer = (_request, count) => {
      if (count === 3) writeFileSync(join(root, "a.ts"), "of somebody else\n");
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
    const contract = { editable_scope: ["src"] };
    const { call, kernel, root } = await world({ files: { "docs/a.txt": "x" }, contract });
    const refused = await call("write", { path: "docs/a.txt", text: "y" });
    expect(refused.code).toBe("ERR_DENIED");
    expect(kernel.asked.map(({ permission }) => permission)).toEqual(["fs_read", "fs_write"]);
    expect(read(root, "docs/a.txt")).toBe("x");
  });
});

describe("a write over a file that was read only in part", () => {
  const text = `${Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

  it("is refused while some line of it was never shown, and goes through once every line was", async () => {
    const { call, root } = await world({ files: { "long.md": text } });
    expect((await call("read", { path: "long.md", lines: 5 })).ok).toBe(true);
    const refused = await call("write", { path: "long.md", text: "short\n", digest: digest(text) });
    expect(refused.code).toBe("ERR_PART_READ");
    expect(read(root, "long.md")).toBe(text);
    expect((await call("read", { path: "long.md", from: 6, lines: 35 })).ok).toBe(true);
    const done = await call("write", { path: "long.md", text: "short\n", digest: digest(text) });
    expect(done.ok).toBe(true);
    expect(read(root, "long.md")).toBe("short\n");
  });

  it("does not hold back a second write of the text that the first one wrote", async () => {
    const { call, root } = await world({ files: { "a.txt": "one\ntwo\n" } });
    expect((await call("read", { path: "a.txt" })).ok).toBe(true);
    expect(
      (await call("write", { path: "a.txt", text: "three\n", digest: digest("one\ntwo\n") })).ok,
    ).toBe(true);
    const again = await call("write", { path: "a.txt", text: "four\n", digest: digest("three\n") });
    expect(again.ok).toBe(true);
    expect(read(root, "a.txt")).toBe("four\n");
  });

  it("goes through when this run has shown nothing of it: who knows its digest has read it before, as after a resume", async () => {
    const { call, root } = await world({ files: { "a.txt": "one\ntwo\n", "empty.md": "" } });
    const known = { path: "a.txt", text: "νέο\n", digest: digest("one\ntwo\n") };
    expect((await call("write", known)).ok).toBe(true);
    expect(read(root, "a.txt")).toBe("νέο\n");
    // An empty file has no line that could be lost, also when it was read.
    expect((await call("read", { path: "empty.md" })).ok).toBe(true);
    expect((await call("write", { path: "empty.md", text: "x\n", digest: digest("") })).ok).toBe(
      true,
    );
  });

  it("knows after an edit what the file is, when all of it was shown before, and not when a part was", async () => {
    const { call, root } = await world({ files: { "a.txt": "one\ntwo\n", "long.md": text } });
    const edits = [{ from: 2, text: "2" }];
    expect((await call("read", { path: "a.txt" })).ok).toBe(true);
    const edited = await call("edit", { path: "a.txt", digest: digest("one\ntwo\n"), edits });
    expect(edited.ok, edited.text).toBe(true);
    const done = await call("write", { path: "a.txt", text: "x\n", digest: digest("one\n2\n") });
    expect(done.ok, done.text).toBe(true);
    expect((await call("read", { path: "long.md", lines: 5 })).ok).toBe(true);
    expect((await call("edit", { path: "long.md", digest: digest(text), edits })).ok).toBe(true);
    const after = text.replace("line 2\n", "2\n");
    expect(read(root, "long.md")).toBe(after);
    const refused = await call("write", { path: "long.md", text: "x\n", digest: digest(after) });
    expect(refused.code).toBe("ERR_PART_READ");
  });

  it("is refused when the page cut the first line short, because the rest of that line was not shown", async () => {
    const long = `${"ω".repeat(10_000)}\n`;
    const { call, root } = await world({
      files: { "a.json": long },
      settings: { ...ALL_OFF, outputBytes: 4_000 },
    });
    const page = await call("read", { path: "a.json" });
    expect(page.text).toContain("[line 1 has 20000 bytes and is cut]");
    const refused = await call("write", { path: "a.json", text: "x\n", digest: digest(long) });
    expect(refused.code).toBe("ERR_PART_READ");
    expect(read(root, "a.json")).toBe(long);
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
