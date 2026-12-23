/** The tools that ask about code (plan §7.5): what the model reads, what a rename writes, and when it writes nothing. */
import { chmodSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonValue } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { CodeAccess, CodeFound, CodeImpact } from "../src/code-intel/access.ts";
import { LanguageServers } from "../src/code-intel/servers.ts";
import { codeTools, withEdits } from "../src/code-intel/tools.ts";
import { ToolError } from "../src/errors.ts";
import type { Change } from "../src/files/edit-watch.ts";
import { sha256Of } from "../src/files/text-file.ts";
import { ALL_OFF } from "../src/settings.ts";
import { type FakeOptions, FakeServer } from "./support/fake-server.ts";
import { ALLOWS, denies, read, removeFolders, world } from "./support/world.ts";

afterEach(removeFolders);

const IMPACT: CodeImpact = {
  ...{ asked: [], callers: [], tests: [], more_test_files: [] },
  ...{ is_complete: true, gaps: [], gap_count: 0, is_cut: false },
};
const FILES = {
  "a.fake": "def μέτρα\nuse μέτρα\n",
  "b/c.fake": "use μέτρα\r\nuse μέτραω\r\n",
  "other.txt": "μέτρα\n",
};

interface Given extends Partial<Pick<FakeOptions, "on" | "lies">> {
  readonly files?: Readonly<Record<string, string>>;
  readonly impact?: Partial<CodeImpact>;
  readonly found?: CodeFound["found"];
  readonly isWithoutServer?: boolean;
  readonly disk?: Map<string, string>;
}

/** Everything but the language of the server is real: the files, the pipeline and the record of what was written. */
async function tools({ files = FILES, impact, found = [], disk, ...given }: Given = {}) {
  const texts = Object.entries(files).filter(([path]) => path.endsWith(".fake"));
  const seen: (readonly Change[])[] = [];
  const asked: object[] = [];
  const started: FakeServer[] = [];
  const code: CodeAccess = {
    read: async (path, from, count) => {
      if (path.startsWith("b/")) throw new ToolError("ERR_DENIED", "not this one", "none");
      const text = files[path as keyof typeof files] ?? "";
      const lines = text.split("\n").map((line, index) => ({ line: index + 1, text: line }));
      const some = lines.slice(from - 1, from - 1 + count);
      const shown = some.map((line) => ({ ...line, anchor: `a${line.line}` }));
      return { sha256: sha256Of(text), count: lines.length, lines: shown, is_utf8: true };
    },
    propose: async () => {
      throw new Error("nobody asks this here");
    },
    search: async (text, limit) => {
      asked.push({ text, limit });
      return { found };
    },
    impact: async (about, hops) => {
      asked.push({ ...about, hops });
      return { ...IMPACT, ...impact };
    },
    changes: async () => ({ mark: "1", is_known: true, files: [] }),
    openServer: async (language) => {
      if (given.isWithoutServer === true)
        throw new ToolError("ERR_NOT_FOUND", `no server for ${language}`, "none");
      const on = given.on === undefined ? {} : { on: given.on };
      const lies = given.lies === undefined ? {} : { lies: given.lies };
      const about = { root: roots[0] ?? "", disk: disk ?? new Map(texts) };
      const server = new FakeServer({ ...about, ...on, ...lies });
      started.push(server);
      return server;
    },
  };
  const roots: string[] = [];
  const watch = {
    after: async (changes: readonly Change[]) => {
      seen.push(changes);
      return null;
    },
  };
  const made = await world({
    files,
    settings: ALL_OFF,
    fill: async ({ registry, kernel, contract }) => {
      const { root } = contract.project;
      roots.push(root);
      const servers = new LanguageServers(code, root);
      registry.replace("code_intel", codeTools({ kernel, code, servers, watch }));
    },
  });
  return { ...made, seen, asked, started };
}

describe("questions", () => {
  it("name symbols with their places, and say it when there is none", async () => {
    const symbol = { path: "a.py", line: 3, kind: "function", symbol: "Α.μέτρα" } as const;
    const { call, asked } = await tools({ found: [symbol] });
    expect((await call("code_search", { text: "μέτ" })).text).toBe("a.py:3 function Α.μέτρα");
    await call("code_search", { text: "x", limit: 5 });
    expect(asked).toEqual([
      { text: "μέτ", limit: 30 },
      { text: "x", limit: 5 },
    ]);
    expect((await call("code_search", { text: "x", limit: 0 })).ok).toBe(false);
    const empty = await tools();
    expect((await empty.call("code_search", { text: "x" })).text).toBe("no symbol has this name");
  });

  it("say who uses something, how sure that is, and what is not known", async () => {
    const use = { path: "a.py", symbol: "f", kind: null, line: 1, hop: 1, is_sure: true } as const;
    const { call, asked } = await tools({
      impact: {
        callers: [use, { ...use, line: 7, symbol: "", hop: 2, is_sure: false }],
        more_test_files: ["tests/x.py"],
        gaps: [{ path: "b.py", kind: "dynamic", line: 9 }] as never,
        ...{ gap_count: 12, is_complete: false, is_cut: true },
      },
    });
    const { text } = await call("code_impact", { paths: ["a.py"], hops: 2 });
    expect(text.split("\n")).toEqual([
      "Used by:",
      "a.py:1 f",
      "a.py:7 top of the file (hop 2, by name only)",
      "Tests: none found",
      "More test files: tests/x.py",
      "[Not complete: 12 places are not understood, and the list is cut. b.py:9 dynamic. Run all tests that could apply.]",
    ]);
    expect(asked).toEqual([{ paths: ["a.py"], symbols: [], hops: 2 }]);
    expect((await call("code_impact", {})).code).toBe("ERR_EDIT_INVALID");
  });

  it("list every use, with the words of the lines that this run may read", async () => {
    const { call, started } = await tools();
    const { text } = await call("find_references", { path: "a.fake", name: "μέτρα" });
    expect(text.split("\n")).toEqual([
      "a.fake:1 def μέτρα",
      "a.fake:2 use μέτρα",
      // The kernel gives nothing of this file. The place is known all the same.
      "b/c.fake:1",
    ]);
    const heard = started[0]?.heard.map(({ method }) => method) ?? [];
    expect(heard.slice(-3)).toEqual([
      "textDocument/didOpen",
      "textDocument/references",
      "textDocument/didClose",
    ]);
  });

  it("say what lies outside of the project, and take no empty list for a proof", async () => {
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
    const answers = (places: JsonValue) => ({
      lies: (method: string, truth: JsonValue) =>
        method === "textDocument/references" ? places : truth,
    });
    const asks = { path: "a.fake", name: "μέτρα" };
    const outside = await tools(answers([{ uri: "file:///elsewhere/x.fake", range }, 7]));
    const far = await outside.call("find_references", asks);
    expect(far.text).toBe("[2 more places are outside of the project, or have no place]");
    for (const nothing of [null, []]) {
      const { text } = await (await tools(answers(nothing))).call("find_references", asks);
      expect(text).toContain("not even the place where the name is made");
    }
  });

  it("without a server, or about a name that is not there, are an answer and no guess", async () => {
    const { call } = await tools({ isWithoutServer: true });
    const none = await call("find_references", { path: "a.fake", name: "μέτρα" });
    expect([none.code, none.text]).toEqual([
      "ERR_CODE_SERVER_NONE",
      expect.stringContaining("(no server for fake). Use code_impact"),
    ]);
    const other = await tools();
    // A part of a longer name is not the name.
    for (const [path, name, line] of [
      ["b/c.fake", "μέτρ", undefined],
      ["a.fake", "μέτρα", 3],
      ["a.fake", "use", 1],
    ] as const) {
      const at = { path, name, ...(line === undefined ? {} : { line }) };
      const done = await other.call("find_references", at);
      expect([name, done.code]).toEqual([name, "ERR_CODE_UNKNOWN"]);
    }
    const gone = await other.call("find_references", { path: "no.fake", name: "x" });
    expect(gone.code).toBe("ERR_FILE_MISSING");
  });
});

describe("a new name", () => {
  const NAMES = { path: "a.fake", name: "μέτρα", to: "count" };

  it("comes into every file, letter by letter only where the name stood", async () => {
    const { call, root, seen, kernel } = await tools();
    const done = await call("rename_symbol", NAMES);
    expect(done.text).toBe("μέτρα is count now: 3 places in 2 files.\na.fake\nb/c.fake");
    expect(read(root, "a.fake")).toBe("def count\nuse count\n");
    expect(read(root, "b/c.fake")).toBe("use count\r\nuse μέτραω\r\n");
    expect(read(root, "other.txt")).toBe("μέτρα\n");
    expect(seen[0]?.map(({ path, before }) => [path, before])).toEqual([
      ["a.fake", FILES["a.fake"]],
      ["b/c.fake", FILES["b/c.fake"]],
    ]);
    const written = kernel.asked.filter(({ permission }) => permission === "fs_write");
    expect(new Set(written.flatMap(({ paths }) => paths))).toEqual(
      new Set([join(root, "a.fake"), join(root, "b/c.fake")]),
    );
  });

  it("is written nowhere when one of the files is closed to this run", async () => {
    const { call, root, kernel, seen } = await tools();
    kernel.rule = ({ permission, paths }) =>
      permission === "fs_write" && paths?.[0]?.endsWith("c.fake") === true
        ? denies("outside the scope")
        : ALLOWS;
    const done = await call("rename_symbol", NAMES);
    expect([done.ok, done.text]).toEqual([false, expect.stringContaining("outside the scope")]);
    expect([read(root, "a.fake"), read(root, "b/c.fake"), seen]).toEqual([
      FILES["a.fake"],
      FILES["b/c.fake"],
      [],
    ]);
  });

  it("is written nowhere when the server means another version of a file", async () => {
    const old = new Map([
      ["a.fake", FILES["a.fake"]],
      ["b/c.fake", `νέα\nπερισσότερο\n${FILES["b/c.fake"]}`],
    ]);
    const { call, root } = await tools({ disk: old });
    const done = await call("rename_symbol", NAMES);
    expect([done.code, read(root, "a.fake")]).toEqual(["ERR_CODE_SERVER", FILES["a.fake"]]);
  });

  it("is written nowhere when the server says other words than the new name", async () => {
    const lies = (method: string, truth: JsonValue) =>
      method === "textDocument/rename"
        ? (JSON.parse(JSON.stringify(truth).replaceAll('"count"', '"count; steal()"')) as JsonValue)
        : truth;
    const { call, root } = await tools({ lies });
    const done = await call("rename_symbol", NAMES);
    expect([done.code, read(root, "a.fake")]).toEqual(["ERR_CODE_SERVER", FILES["a.fake"]]);
    expect(done.text).toContain("other words than the new name");
  });

  it("is written nowhere when one of the files changes between the plan and the writing", async () => {
    const { call, root, kernel } = await tools();
    const other = "use μέτρα\r\nsomebody else\r\n";
    let looks = 0;
    kernel.rule = ({ permission, paths }) => {
      if (permission === "fs_write" && paths?.[0]?.endsWith("c.fake") === true) {
        looks += 1;
        // The first look is for the plan.
        if (looks === 2) writeFileSync(join(root, "b/c.fake"), other);
      }
      return ALLOWS;
    };
    const done = await call("rename_symbol", NAMES);
    expect([looks > 1, done.ok, done.code]).toEqual([true, false, "ERR_STALE_BASE"]);
    expect([read(root, "a.fake"), read(root, "b/c.fake")]).toEqual([FILES["a.fake"], other]);
  });

  it("is taken back when one of the files cannot be written", async () => {
    const { call, root, seen } = await tools();
    chmodSync(join(root, "b"), 0o555);
    try {
      const done = await call("rename_symbol", NAMES);
      expect([done.ok, done.code]).toEqual([false, "ERR_FILE_UNWRITABLE"]);
      expect(done.text).toContain("have their old text again");
    } finally {
      chmodSync(join(root, "b"), 0o755);
    }
    expect([read(root, "a.fake"), read(root, "b/c.fake"), seen]).toEqual([
      FILES["a.fake"],
      FILES["b/c.fake"],
      [],
    ]);
    expect(readdirSync(root).filter((name) => name.endsWith(".part"))).toEqual([]);
  });

  it("that the server refuses changes nothing, and the server lets go of the file", async () => {
    const { "other.txt": _none, ...code } = FILES;
    const disk = new Map<string, string>(Object.entries(code));
    const { call, root, started } = await tools({ disk });
    const refused = await call("rename_symbol", { ...NAMES, to: "def" });
    expect([refused.ok, refused.text]).toEqual([
      false,
      expect.stringContaining("this cannot be a name"),
    ]);
    expect((await call("rename_symbol", { ...NAMES, to: "two words" })).code).toBe(
      "ERR_EDIT_INVALID",
    );
    expect(read(root, "a.fake")).toBe(FILES["a.fake"]);
    // Somebody else changes the file. A server that still held the old text would answer about that one.
    const now = "νέα\nνέα\ndef μέτρα\n";
    writeFileSync(join(root, "a.fake"), now);
    disk.set("a.fake", now);
    const { text } = await call("find_references", { path: "b/c.fake", name: "μέτρα" });
    expect(text.split("\n").map((line) => line.split(" ")[0])).toEqual(["a.fake:3", "b/c.fake:1"]);
    expect(started).toHaveLength(1);
  });

  it("survives a server that breaks once, and is given up when it breaks again", async () => {
    let left = 1;
    const on = (method: string) => {
      if (method !== "textDocument/rename" || left === 0) return undefined;
      left -= 1;
      return "dead" as const;
    };
    const once = await tools({ on });
    expect((await once.call("rename_symbol", NAMES)).ok).toBe(true);
    expect(once.started).toHaveLength(2);
    left = 9;
    const twice = await tools({ on });
    const done = await twice.call("rename_symbol", NAMES);
    expect([done.code, twice.started.length]).toEqual(["ERR_CODE_SERVER_ENDED", 2]);
    expect(read(twice.root, "a.fake")).toBe(FILES["a.fake"]);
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
