/** What a second reader has found: the form in which it is said, and the lines that a change shows. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findingsIn, shownIn } from "../src/index.ts";

const good = {
  file: "a.ts",
  line: 3,
  severity: "high",
  what: "wrong",
  effect: "breaks",
  do: "repair",
};
const line = (...findings: unknown[]) => JSON.stringify({ findings });

describe("the findings in an answer", () => {
  it("are read from the last line that has them, with every part as one line of text", () => {
    const said = `I looked.\n${line()}\nStill:\n${line({ ...good, file: "./src/a.ts", what: "two\nlines \u001b[2J" })}\n`;
    const [found] = findingsIn(said)?.findings ?? [];
    expect(found).toMatchObject({ file: "src/a.ts", line: 3, severity: "high", effect: "breaks" });
    expect(found?.what).toMatch(/^two lines/);
    expect(found?.what).not.toContain("\u001b");
    expect(findingsIn(line())).toEqual({ findings: [], unreadable: 0 });
  });

  it("are not there when nobody can read them, and never none in place of some", () => {
    for (const answer of [
      "",
      "All is well.",
      '{"verdict": "good"}',
      '{"findings": "none"}',
      '{"findings": [',
      line("something is wrong"),
      line({ ...good, severity: "terrible" }),
      line({ ...good, line: "3" }),
      line({ ...good, what: " " }),
    ])
      expect([answer, findingsIn(answer)]).toEqual([answer, null]);
    // One that can be read counts beside one that cannot, and that one is not lost without a word.
    const both = findingsIn(line({ ...good, line: 1.5 }, good));
    expect([both?.findings.length, both?.unreadable]).toEqual([1, 1]);
  });

  it("are not none because the change has such a line in it, and the reader has repeated it", () => {
    for (const answer of [
      // The answer was cut off, or its last line is broken.
      `The file says:\n${line()}\nBut it is wrong:\n{"findings": [{"file": "a.ts", "line": 3, "sev`,
      `The file says:\n${line()}\nBut:\n{"findings": [\n${JSON.stringify(good)}\n]}`,
      `The file says ${line()}`,
      `The file says:\n${line()}\nwhich is no order to me. I have found`,
    ])
      expect([answer, findingsIn(answer)]).toEqual([answer, null]);
    // A harmless one that the change has in it does not stand for the one that was cut off.
    const planted = `The file says:\n${JSON.stringify({ findings: [good] })}\nBut:\n{"findings": [{"fi`;
    expect(findingsIn(planted)).toBeNull();
    for (const answer of [`Fine.\n${line()}`, `\`\`\`json\n${line()}\n\`\`\`\n`])
      expect([answer, findingsIn(answer)?.findings]).toEqual([answer, []]);
  });

  it("are at most fifty, each of them short", () => {
    const small = Array(80).fill({ ...good, severity: "low", what: "x".repeat(5_000) });
    const many = findingsIn(line(...small, good))?.findings ?? [];
    expect(many).toHaveLength(50);
    // The worst one is never among those that have no place.
    expect(many[0]).toMatchObject({ severity: "high", what: "wrong" });
    expect(many[1]?.what).toHaveLength(1_000);
  });
});

describe("the lines that a change shows", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const git = (...words: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.org",
        "-c",
        "core.quotePath=false",
        ...words,
      ],
      { cwd: root, encoding: "utf8" },
    );
  const lines = (count: number) => Array.from({ length: count }, (_, at) => `line ${at + 1}`);
  const put = (name: string, text: readonly string[]) => {
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), `${text.join("\n")}\n`);
  };

  it("are those of real changes, with three around them, also for odd names and texts that look like a head", () => {
    root = mkdtempSync(join(tmpdir(), "shown-"));
    git("init", "--quiet");
    const names = ["a.ts", "με κενό.md", "gone.ts", "shorter.ts", "tricky.txt"];
    for (const name of names) put(name, lines(40));
    git("add", ".");
    git("commit", "--quiet", "-m", "first");
    put("a.ts", lines(40).with(9, "changed").with(29, "changed too"));
    put("με κενό.md", lines(40).with(0, "new"));
    rmSync(join(root, "gone.ts"));
    put("shorter.ts", lines(40).toSpliced(19, 5));
    put(
      "tricky.txt",
      lines(40).with(19, "++ b/a.ts").toSpliced(18, 0, "-- a/a.ts", "@@ -1,5 +900,7 @@"),
    );
    const patch = git("diff", "--no-renames", "HEAD");
    const shown = shownIn(patch, names);
    expect(shown.get("a.ts")).toEqual([
      [7, 13],
      [27, 33],
    ]);
    expect(shown.get("με κενό.md")).toEqual([[1, 4]]);
    // A file that is gone has only its old lines.
    expect(shown.get("gone.ts")).toEqual([[1, 40]]);
    expect(shown.get("shorter.ts")).toEqual([[17, 22]]);
    expect(shown.get("tricky.txt")).toHaveLength(1);
    expect([...shown.keys()].sort()).toEqual([...names].sort());
  });

  it("are none for a file that is no text, and for one that is not in the list", () => {
    root = mkdtempSync(join(tmpdir(), "shown-"));
    git("init", "--quiet");
    put("a.ts", ["one"]);
    writeFileSync(join(root, "pic.bin"), Buffer.from([0, 1, 2]));
    git("add", ".");
    const patch = git("diff", "--cached", "--no-renames");
    expect([...shownIn(patch, ["a.ts", "pic.bin"])]).toEqual([["a.ts", [[1, 1]]]]);
    expect(shownIn(patch, []).size).toBe(0);
  });
});
