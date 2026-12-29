/** The tools that ask about code (plan §7.5): what the model reads, what a rename writes, and when it writes nothing. */
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withEdits } from "../src/code-intel/tools.ts";
import { ToolError } from "../src/errors.ts";
import { codeWorld } from "./support/code-world.ts";
import { read, removeFolders } from "./support/world.ts";

afterEach(removeFolders);

const FILES = {
  "a.py": "def μέτρα(): pass\nμέτρα()\n",
  "b/c.py": "μέτρα()\r\nμέτραω()\r\n",
  "other.txt": "μέτρα\n",
};
const REFERENCES = "textDocument/references";
const RENAME = "textDocument/rename";

describe("questions", () => {
  it("name symbols with their places, and say it when there is none", async () => {
    const files = { "a.py": "\n\nclass Α:\n    def μέτρα(self): pass\n\ndef μετράω(): pass\n" };
    const { call } = await codeWorld({ files });
    expect((await call("code_search", { text: "μέτ" })).text).toBe("a.py:4 method Α.μέτρα");
    const both = (await call("code_search", { text: "μ" })).text.split("\n");
    expect(both).toHaveLength(2);
    const { text } = await call("code_search", { text: "μ", limit: 1 });
    expect(both[0]?.startsWith(text) && !text.includes("\n")).toBe(true);
    expect((await call("code_search", { text: "x", limit: 0 })).ok).toBe(false);
    expect((await call("code_search", { text: "x" })).text).toMatch(
      /^no symbol in a file that the index reads has this name\. It reads py, .*\bts\b.*\brs\b/,
    );
  });

  it("say who uses something, how sure that is, and what is not known", async () => {
    const files = {
      "a.py": "class Κουτί:\n    def άνοιξε(self): pass\n",
      "b.py": "from a import Κουτί\n\ndef όλα(x):\n    x.άνοιξε()\n",
      "c.py": "from b import όλα\nόλα(1)\n",
      "d.py": "import a\ngetattr(a, input())()\n",
      "tests/test_a.py": "import a\n",
      "tests/test_c.py": "from b import όλα\n\ndef test_όλα():\n    όλα(2)\n",
    };
    const { call } = await codeWorld({ files });
    const { text } = await call("code_impact", { symbols: ["Κουτί.άνοιξε"], hops: 2 });
    expect(text.split("\n")).toEqual([
      "Used by:",
      "b.py:4 όλα (by name only)",
      "c.py:2 top of the file (hop 2, by name only)",
      "Tests:",
      "tests/test_c.py:4 test_όλα (hop 2, by name only)",
      "More test files: tests/test_a.py",
      "[Not complete: 1 places are not understood. d.py:2 dynamic_call. Run all tests that could apply.]",
    ]);
    expect((await call("code_impact", {})).code).toBe("ERR_EDIT_INVALID");
  });

  it("say when there are more users than an answer holds, and when no test is among them", async () => {
    const many = Array.from({ length: 501 }, (_, nth) => `def f${nth}():\n    one()\n`);
    const { call } = await codeWorld({ files: { "a.py": `def one(): pass\n${many.join("")}` } });
    const { text } = await call("code_impact", { symbols: ["one"] });
    expect(text).toContain("a.py:3 f0\n");
    expect(text).toContain("\nTests: none found\n");
    expect(text).toMatch(/\[Not complete: .*the list is cut.*\]$/);
  });

  it("list every use, with the words of the lines that this run may read", async () => {
    const { call, intel, behaves } = await codeWorld({ files: FILES });
    const about = { path: "a.py", name: "μέτρα" };
    const { text } = await call("find_references", about);
    const own = ["a.py:1 def μέτρα(): pass", "a.py:2 μέτρα()"];
    expect(text.split("\n")).toEqual([...own, "b/c.py:1 μέτρα()"]);
    expect(intel.heard.slice(-3).map(({ method }) => method)).toEqual([
      "textDocument/didOpen",
      REFERENCES,
      "textDocument/didClose",
    ]);
    // The kernel gives nothing of a closed file. The server knows the place from somewhere else, and that is said all the same.
    behaves({ disk: { ".env": "μέτρα" } });
    const closed = await call("find_references", about);
    expect(closed.text.split("\n")).toEqual([".env:1", ...own, "b/c.py:1 μέτρα()"]);
  });

  it("say what lies outside of the project, and take no empty list for a proof", async () => {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const asks = { path: "a.py", name: "μέτρα" };
    const { call, behaves } = await codeWorld({ files: FILES });
    const answers = (result: unknown) => behaves({ lies: { about: REFERENCES, result } });
    answers([{ uri: "file:///elsewhere/x.py", range }, 7]);
    expect((await call("find_references", asks)).text).toBe(
      "[2 more places are outside of the project, or have no place]",
    );
    for (const nothing of [null, []]) {
      answers(nothing);
      const { text } = await call("find_references", asks);
      expect(text).toContain("not even the place where the name is made");
    }
  });

  it("without a server, or about a name that is not there, are an answer and no guess", async () => {
    const { call } = await codeWorld({ files: FILES, servers: "none" });
    const none = await call("find_references", { path: "a.py", name: "μέτρα" });
    expect([none.code, none.text]).toEqual([
      "ERR_CODE_SERVER_NONE",
      expect.stringMatching(/\(.*language server.*\)\. Use code_impact/),
    ]);
    const other = await codeWorld({ files: FILES });
    // A part of a longer name is not the name.
    for (const [path, name, line] of [
      ["b/c.py", "μέτρ", undefined],
      ["a.py", "μέτρα", 3],
      ["a.py", "pass", 2],
    ] as const) {
      const at = { path, name, ...(line === undefined ? {} : { line }) };
      const done = await other.call("find_references", at);
      expect([name, done.code]).toEqual([name, "ERR_CODE_UNKNOWN"]);
    }
    const gone = await other.call("find_references", { path: "no.py", name: "x" });
    expect(gone.code).toBe("ERR_FILE_MISSING");
  });
});

describe("a new name", () => {
  const NAMES = { path: "a.py", name: "μέτρα", to: "count" };

  it("comes into every file, letter by letter only where the name stood", async () => {
    const { call, root, seen, kernel } = await codeWorld({ files: FILES });
    const done = await call("rename_symbol", NAMES);
    expect(done.text).toBe("μέτρα is count now: 3 places in 2 files.\na.py\nb/c.py");
    expect(read(root, "a.py")).toBe("def count(): pass\ncount()\n");
    expect(read(root, "b/c.py")).toBe("count()\r\nμέτραω()\r\n");
    expect(read(root, "other.txt")).toBe("μέτρα\n");
    expect(seen[0]?.map(({ path, before }) => [path, before])).toEqual([
      ["a.py", FILES["a.py"]],
      ["b/c.py", FILES["b/c.py"]],
    ]);
    const written = kernel.asked.filter(({ permission }) => permission === "fs_write");
    expect(new Set(written.flatMap(({ paths }) => paths))).toEqual(
      new Set([join(root, "a.py"), join(root, "b/c.py")]),
    );
  });

  it("is written nowhere when one of the files is closed to this run", async () => {
    const { call, root, rules, seen } = await codeWorld({ files: FILES });
    rules.path("deny", "b/c.py", { access: "write", reason: "closed to this run" });
    const done = await call("rename_symbol", NAMES);
    expect([done.ok, done.text]).toEqual([false, expect.stringContaining("closed to this run")]);
    expect([read(root, "a.py"), read(root, "b/c.py"), seen]).toEqual([
      FILES["a.py"],
      FILES["b/c.py"],
      [],
    ]);
  });

  it("is written nowhere when the server means another version of a file", async () => {
    const disk = { "b/c.py": `νέα\nπερισσότερο\n${FILES["b/c.py"]}` };
    const { call, root } = await codeWorld({ files: FILES, behavior: { disk } });
    const done = await call("rename_symbol", NAMES);
    expect([done.code, read(root, "a.py")]).toEqual(["ERR_CODE_SERVER", FILES["a.py"]]);
  });

  it("is written nowhere when the server says other words than the new name", async () => {
    const lies = { about: RENAME, word: ['"count"', '"count; steal()"'] } as const;
    const { call, root } = await codeWorld({ files: FILES, behavior: { lies } });
    const done = await call("rename_symbol", NAMES);
    expect([done.code, read(root, "a.py")]).toEqual(["ERR_CODE_SERVER", FILES["a.py"]]);
    expect(done.text).toContain("other words than the new name");
  });

  it("is written nowhere when one of the files changes between the plan and the writing", async () => {
    const { call, root, kernel } = await codeWorld({ files: FILES });
    const other = "μέτρα()\r\nsomebody_else()\r\n";
    let looks = 0;
    kernel.beforeAnswer = ({ permission, paths }) => {
      if (permission !== "fs_write" || paths?.[0]?.endsWith("c.py") !== true) return;
      looks += 1;
      // The first look is for the plan.
      if (looks === 2) writeFileSync(join(root, "b/c.py"), other);
    };
    const done = await call("rename_symbol", NAMES);
    expect([looks > 1, done.ok, done.code]).toEqual([true, false, "ERR_STALE_BASE"]);
    expect([read(root, "a.py"), read(root, "b/c.py")]).toEqual([FILES["a.py"], other]);
  });

  it("is taken back when one of the files cannot be written", async () => {
    const { call, root, seen } = await codeWorld({ files: FILES });
    chmodSync(join(root, "b"), 0o555);
    try {
      const done = await call("rename_symbol", NAMES);
      expect([done.ok, done.code]).toEqual([false, "ERR_FILE_UNWRITABLE"]);
      expect(done.text).toContain("have their old text again");
    } finally {
      chmodSync(join(root, "b"), 0o755);
    }
    expect([read(root, "a.py"), read(root, "b/c.py"), seen]).toEqual([
      FILES["a.py"],
      FILES["b/c.py"],
      [],
    ]);
    expect(readdirSync(root).filter((name) => name.endsWith(".part"))).toEqual([]);
  });

  it("that the server refuses changes nothing, and the server lets go of the file", async () => {
    const { call, root, intel } = await codeWorld({ files: FILES });
    const refused = await call("rename_symbol", { ...NAMES, to: "def" });
    expect([refused.ok, refused.text]).toEqual([
      false,
      expect.stringContaining("this cannot be a name"),
    ]);
    expect((await call("rename_symbol", { ...NAMES, to: "two words" })).code).toBe(
      "ERR_EDIT_INVALID",
    );
    expect(read(root, "a.py")).toBe(FILES["a.py"]);
    // Somebody else changes the file. A server that still held the old text would answer about that one.
    writeFileSync(join(root, "a.py"), "νέα = 1\nνέα = 2\ndef μέτρα(): pass\n");
    const { text } = await call("find_references", { path: "b/c.py", name: "μέτρα" });
    expect(text.split("\n").map((line) => line.split(" ")[0])).toEqual(["a.py:3", "b/c.py:1"]);
    expect(intel.starts).toBe(1);
  });

  it("survives a server that breaks once, and is given up when it breaks again", async () => {
    const once = await codeWorld({ files: FILES, behavior: { ends: { at: RENAME, upTo: 1 } } });
    expect((await once.call("rename_symbol", NAMES)).ok).toBe(true);
    expect(once.intel.starts).toBe(2);
    const twice = await codeWorld({ files: FILES, behavior: { ends: { at: RENAME } } });
    const done = await twice.call("rename_symbol", NAMES);
    expect([done.code, twice.intel.starts]).toEqual(["ERR_CODE_SERVER_ENDED", 2]);
    expect(read(twice.root, "a.py")).toBe(FILES["a.py"]);
  });
});

describe("the changes of a server", () => {
  const span = (line: number, from: number, to: number, end = line) => ({
    start: { line, character: from },
    end: { line: end, character: to },
  });

  it("are made from the end to the beginning, over letters of any width", () => {
    const text = "😀 α, α\r\nα";
    const edits = [
      { span: span(0, 3, 4), text: "βήτα" },
      { span: span(1, 0, 1), text: "βήτα" },
      { span: span(0, 6, 7), text: "βήτα" },
    ];
    expect(withEdits(text, edits, "α", "βήτα")).toBe("😀 βήτα, βήτα\r\nβήτα");
    // A short form gets the old name beside the new one.
    const beside = [{ span: span(0, 5, 5), text: ": νέο" }];
    expect(withEdits("{ abc }", beside, "abc", "νέο")).toBe("{ abc: νέο }");
    const before = [{ span: span(0, 2, 2), text: "νέο: " }];
    expect(withEdits("{ abc }", before, "abc", "νέο")).toBe("{ νέο: abc }");
    for (const both of ["abc: νέο", "νέο: abc", "abc as νέο", "νέο as abc"]) {
      const whole = [{ span: span(0, 2, 5), text: both }];
      expect(withEdits("{ abc }", whole, "abc", "νέο")).toBe(`{ ${both} }`);
    }
  });

  it("are refused when they write anything but the new name", () => {
    const place = span(0, 2, 5);
    for (const words of ["", "abc", "νέο()", "νέο ", "abc: νέο: x", "abc:\nνέο", "abcνέο", "x"]) {
      const edits = [{ span: place, text: words }];
      expect(() => withEdits("{ abc }", edits, "abc", "νέο")).toThrow("other words");
    }
    for (const words of ["", "νέο", ": x", "; νέο"]) {
      const edits = [{ span: span(0, 5, 5), text: words }];
      expect(() => withEdits("{ abc }", edits, "abc", "νέο")).toThrow("other words");
    }
  });

  it("are refused when they overlap, lie outside or touch other words", () => {
    const wrong = [
      [span(0, 0, 1), span(0, 0, 1)],
      [span(5, 0, 1)],
      [span(0, 0, 99)],
      [span(0, 2, 3)],
      [span(0, 1, 0)],
      [span(0, 2, 2)],
    ];
    for (const spans of wrong) {
      const edits = spans.map((one) => ({ span: one, text: "x" }));
      expect(() => withEdits("α βγδ\nα", edits, "α", "x")).toThrow(ToolError);
    }
  });
});
