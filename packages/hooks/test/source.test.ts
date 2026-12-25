/** Reading a hook from the disk: what its manifest and its script may be (plan H2 `hook`, H5). */
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { fitsTool, patternProblem } from "../src/pattern.ts";
import { commandText, MAX_COMMAND_BYTES, quoted, systemNode, wordsOf } from "../src/program.ts";
import { MAX_SCRIPT_BYTES, readHook } from "../src/source.ts";
import { newFolder, removeFolders, SCRIPT, writeHook } from "./support/folder.ts";

afterEach(removeFolders);

const refused = async (place: string) => {
  const error = await readHook(place).then(
    () => null,
    (reason: { code: string; message: string }) => reason,
  );
  return `${error?.code}: ${error?.message}`;
};

describe("a manifest", () => {
  it("gets 2 seconds for a security hook and 10 for another, when it names no limit", async () => {
    const folder = newFolder();
    const of = async (extra: object) => {
      const { manifest } = await readHook(writeHook(folder, "one", { ...extra }));
      return manifest.timeout_ms;
    };
    expect(await of({})).toBe(2_000);
    expect(await of({ event: "PreToolUse", security: false })).toBe(2_000);
    expect(await of({ event: "UserPromptSubmit", security: true })).toBe(2_000);
    expect(await of({ event: "UserPromptSubmit", security: false })).toBe(10_000);
    expect(await of({ event: "Stop", security: false })).toBe(10_000);
    expect(await of({ timeout_ms: 700 })).toBe(700);
  });

  const WRONG: [string, object, string][] = [
    ["an unknown event", { event: "BeforeEverything" }, "ERR_HOOK_MANIFEST"],
    ["a priority of 1000", { priority: 1_000 }, "ERR_HOOK_MANIFEST"],
    ["no command", { command: [] }, "ERR_HOOK_MANIFEST"],
    ["an unknown member", { ring: "2A" }, "ERR_HOOK_MANIFEST"],
    ["another ID than its folder", { hook_id: "two" }, "the folder one has a hook with the ID two"],
    ["a guard after the fact", { event: "PostToolUse" }, "can refuse nothing at PostToolUse"],
    [
      "a tool for an event without one",
      { event: "Stop", security: false, tool_pattern: "edit" },
      "is about no tool",
    ],
    ["a pattern with other signs", { tool_pattern: "edit|(a+)+$" }, "is no name of a tool"],
  ];
  it.each(WRONG)("with %s is refused", async (_name, extra, wanted) => {
    expect(await refused(writeHook(newFolder(), "one", extra))).toContain(wanted);
  });

  it("that is missing, no JSON, a link or has a key twice is refused", async () => {
    const folder = newFolder();
    const place = writeHook(folder, "one");
    const file = join(place, "hook.json");
    const text = readFileSync(file, "utf8");
    writeFileSync(file, `${text.slice(0, -1)},"priority":1}`);
    expect(await refused(place)).toContain("ERR_JSON_DUPLICATE_KEY");
    writeFileSync(file, "{");
    expect(await refused(place)).toContain("ERR_HOOK_MANIFEST");
    expect(await refused(join(folder, "nothing"))).toContain("there is no hook.json");
    mkdirSync(join(folder, "link"));
    symlinkSync(file, join(folder, "link", "hook.json"));
    expect(await refused(join(folder, "link"))).toContain("ERR_HOOK_MANIFEST");
  });
});

describe("a command", () => {
  it("is a node script of the hook, and its digest changes with every letter of both files", async () => {
    const folder = newFolder();
    const first = await readHook(writeHook(folder, "one"));
    expect(first.script).toBe(SCRIPT);
    expect((await readHook(writeHook(folder, "one"))).sha256).toBe(first.sha256);
    const other = await readHook(
      writeHook(folder, "one", {}, SCRIPT.replace("εντάξει", "εντάξεi")),
    );
    expect(other.sha256).not.toBe(first.sha256);
    const slower = await readHook(writeHook(folder, "one", { timeout_ms: 2_001 }));
    expect(slower.sha256).not.toBe(first.sha256);
  });

  const WRONG: [string, object, string | null, string][] = [
    ["a script that is not there", {}, null, "ERR_HOOK_FILE: the file guard.mjs is missing"],
    ["an empty script", {}, " \n", "is empty"],
    ["a zero byte in the script", {}, "a\0b", "zero byte"],
    ["a script that is too long", {}, "x".repeat(MAX_SCRIPT_BYTES + 1), "ERR_HOOK_FILE"],
    ["no script for node", { command: ["node", "-e", "1"] }, SCRIPT, "needs a file of the hook"],
    ["a script outside", { command: ["node", "../guard.mjs"] }, SCRIPT, "ERR_HOOK_FILE"],
    ["a file for another program", { command: ["python3", "guard.mjs"] }, SCRIPT, "only node"],
    ["a program of the project", { command: ["./check.sh"] }, null, "is no program of the system"],
    ["a program of the user", { command: ["/Users/example/x"] }, null, "no program of the system"],
    ["a way around", { command: ["/usr/bin/../../tmp/x"] }, null, "no program of the system"],
  ];
  it.each(WRONG)("with %s is refused", async (_name, extra, script, wanted) => {
    expect(await refused(writeHook(newFolder(), "one", extra, script))).toContain(wanted);
  });

  it("that names a file somewhere else is refused, because nobody would notice a change of it", async () => {
    const outside = newFolder();
    const file = join(outside, "guard.pl");
    writeFileSync(file, "print 1;");
    symlinkSync(file, join(outside, "link"));
    for (const word of [
      file,
      join(outside, "link"),
      `${outside}/./guard.pl`,
      `/usr/../${file}`,
      `--file=${file}`,
      `-f${file}`,
      `@${file}`,
    ]) {
      const command = ["/usr/bin/perl", word];
      const place = writeHook(newFolder(), "one", { command }, null);
      expect([word, await refused(place)]).toEqual([word, expect.stringContaining("could change")]);
    }
    // Neither the words of a program nor what belongs to the system are files that a run can change.
    for (const words of [["/etc/;p"], ["-n", "/x/p"], ["/usr/bin/env"], ["/dev/null"], [outside]]) {
      const command = ["/usr/bin/sed", ...words];
      expect(await refused(writeHook(newFolder(), "one", { command }, null))).toBe(
        "undefined: undefined",
      );
    }
  });

  it("with a link for a script is refused, and with bytes that are no text", async () => {
    const folder = newFolder();
    const place = writeHook(folder, "one", {}, null);
    writeFileSync(join(folder, "other.mjs"), SCRIPT);
    symlinkSync(join(folder, "other.mjs"), join(place, "guard.mjs"));
    expect(await refused(place)).toContain("lies outside the folder");
    const second = writeHook(folder, "two");
    writeFileSync(join(second, "guard.mjs"), Buffer.from([0xff, 0xfe, 0x41]));
    expect(await refused(second)).toContain("no UTF-8 text");
  });

  it("can be a program of the system, and then it runs as it is written", async () => {
    const command = ["/usr/bin/jq", "-c", ".a"];
    const source = await readHook(writeHook(newFolder(), "one", { command }, null));
    expect(source.script).toBeNull();
    expect(wordsOf(source, () => "unused")).toEqual(command);
  });
});

describe("the text for the kernel", () => {
  it("has the script and the input as one quoted word each", async () => {
    const script = `const a = 'it''s "x" $HOME \`id\` \\\\';\n`;
    const source = await readHook(
      writeHook(newFolder(), "one", { command: ["node", "guard.mjs", "--require", "x"] }, script),
    );
    const words = wordsOf(source, () => "/usr/bin/node");
    expect(words).toEqual([
      "/usr/bin/node",
      "--permission",
      "--input-type=module",
      "-e",
      script,
      "--",
      "--require",
      "x",
    ]);
    const input = `{"prompt":"it's; rm -rf / 'Καλημέρα'"}`;
    const text = commandText(words, input);
    expect(text.startsWith(`printf %s '{"prompt":"it'\\''s; rm`)).toBe(true);
    // Without its quoted words nothing is left that a shell could read as an order.
    const bare = text.replaceAll(/'[^']*'(?:\\''[^']*')*/g, "Q");
    expect(bare).toBe("printf %s Q | Q Q Q Q Q Q Q Q");
    expect(quoted("")).toBe("''");
  });

  it("is refused when the kernel would not read all of it", () => {
    const words = ["/usr/bin/true"];
    const room = MAX_COMMAND_BYTES - commandText(words, "").length;
    expect(Buffer.byteLength(commandText(words, "a".repeat(room)))).toBe(MAX_COMMAND_BYTES);
    expect(() => commandText(words, "a".repeat(room + 1))).toThrow("1 bytes longer");
    expect(() => commandText(words, "ω".repeat(room / 2 + 1))).toThrow("smaller steps");
  });

  it("starts the node that runs us, by a name in a folder of the system", () => {
    expect(systemNode()).toMatch(/^\/(?:usr|opt)\//);
    expect(() => systemNode("/Users/example/.nvm/node")).toThrow("the sandbox starts no program");
  });
});

describe("a pattern of tools", () => {
  it("fits whole names, and a star stands for any letters", () => {
    const fits: [string | undefined, string, boolean][] = [
      [undefined, "anything", true],
      ["edit|write", "write", true],
      ["edit|write", "rewrite", false],
      ["edit", "Edit", false],
      ["mcp__*", "mcp__github__push", true],
      ["mcp__*", "xmcp__a", false],
      ["*__push", "mcp__github__push", true],
      ["mcp__*__push", "mcp__push", false],
      ["mcp__*__push", "mcp__a__push", true],
      ["*a*a*", "aba", true],
      ["*a*a*", "aab", true],
      ["*a*a*", "ab", false],
      ["*", "edit", true],
    ];
    for (const [pattern, tool, wanted] of fits) {
      expect([pattern, tool, fitsTool(pattern, tool)]).toEqual([pattern, tool, wanted]);
    }
    expect(patternProblem("edit|")).not.toBeNull();
    expect(patternProblem("ανάγνωση")).not.toBeNull();
    expect(patternProblem("edit|mcp__*")).toBeNull();
  });
});

describe("the hooks of the product", () => {
  const folder = fileURLToPath(new URL("../../../defaults/hooks/", import.meta.url));
  it.each(["protected-path", "secret-in-command"])("%s can be read", async (name) => {
    const { manifest, script } = await readHook(join(folder, name));
    expect(manifest).toMatchObject({ event: "PreToolUse", security: true, timeout_ms: 2_000 });
    expect(script).not.toBeNull();
  });
});
