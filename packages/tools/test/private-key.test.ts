/** Which lines of a text belong to a private key, when its first or its last line, or both, are there (Appendix B). */

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { goneNote } from "../src/files/gone.ts";
import { KEY_REMOVED, partWithoutKeys, withoutKeys } from "../src/run/private-key.ts";
import { insideOfKey, keyOf } from "./support/made-up-key.ts";

const REST = ["fn main() {", "  run();", "}"];
/** The lines of a text, where `-` stands for each one that was taken out. */
const seen = (...lines: string[]): string[] =>
  withoutKeys(lines.join("\n"))
    .split("\n")
    .map((line) => (line === KEY_REMOVED ? "-" : line));
const key = keyOf("", 3);
const open = key.slice(0, -1);

describe("the lines of a private key", () => {
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ["with both ends", ["a", ...key, "b"], ["a", "-", "-", "-", "-", "-", "b"]],
    ["without its last line", [...open, ...REST], ["-", "-", "-", "-", ...REST]],
    [
      "without its last line, and with a short one at the end",
      [...open, "Qw==", "", ...REST],
      ["-", "-", "-", "-", "-", "", ...REST],
    ],
    [
      "without its last line, and with words before the first letters",
      [open[0] ?? "", "Proc-Type: 4,ENCRYPTED", "DEK-Info: AES-256-CBC,00", "", ...open.slice(1)],
      ["-", "-", "-", "", "-", "-", "-"],
    ],
    [
      "the end of one before a whole one",
      [...key.slice(2), "b", ...key, "c"],
      ["-", "-", "-", "b", "-", "-", "-", "-", "-", "c"],
    ],
    [
      "of PGP, without its last line",
      [(open[0] ?? "").replace("KEY-----", "KEY BLOCK-----"), "Version: 1", "", ...open.slice(1)],
      ["-", "-", "", "-", "-", "-"],
    ],
    ["in one line of a program", [`k = "${key.join("\\n")}"`, "b"], [`k = "${KEY_REMOVED}"`, "b"]],
  ])("are found %s", (_, lines, left) => {
    // Beside a key on the same line the other words stay.
    const shown = seen(...lines);
    expect(shown).toEqual(left);
  });

  it("are no reason to hide what stands behind them from the note about a lost line", () => {
    const before = [...open, "", ...REST, ""].join("\n");
    const after = before.replace("  run();", "  a();\n  b();\n  c();\n  d();");
    expect(goneNote(before, after)).toContain("`  run();`");
  });
});

const inside = insideOfKey(6);
const gone = (count: number) => Array.from({ length: count }, () => "-");

describe("lines out of the middle of a private key, with neither of its ends", () => {
  it.each<readonly [string, readonly string[], readonly string[]]>([
    ["alone", inside, gone(6)],
    ["as wide as those of OpenSSH", insideOfKey(3, 70), gone(3)],
    ["between other words", ["the key:", ...inside, "done"], ["the key:", ...gone(6), "done"]],
    ["with the number of each line", inside.map((line, at) => `    ${at + 4}\t${line}`), gone(6)],
    ["found with their numbers", inside.map((line, at) => `${at + 4}:${line}`), gone(6)],
    ["in a list of changes", inside.map((line) => `+${line}`), gone(6)],
    ["in the source of a program", inside.map((line) => `  "${line}\\n" +`), gone(6)],
    [
      "cut in the middle of a line at both ends",
      [inside[0]?.slice(20) ?? "", ...inside.slice(1, 5), inside[5]?.slice(0, 30) ?? ""],
      gone(6),
    ],
    [
      "cut out of a text, with one whole line",
      ["words", inside[0] ?? "", `${inside[1]?.slice(0, 9)}…`],
      ["words", ...gone(2)],
    ],
    [
      "cut out of a text, with one whole line at its end",
      [`…${inside[0]?.slice(-4)}`, inside[1] ?? "", "words"],
      [...gone(2), "words"],
    ],
    [
      "with the short last one",
      [...inside, "c2hvcnQgbGFzdCBsaW5l", "", "b"],
      [...gone(7), "", "b"],
    ],
    ["with a last one of two letters", [...inside, "Qw==", "b"], [...gone(7), "b"]],
  ])("are found %s", (_, lines, left) => {
    expect(seen(...lines)).toEqual(left);
  });

  const pem = (what: string, lines: readonly string[]) => [
    `-----${"BEGIN"} ${what}-----`,
    ...lines,
    `-----${"END"} ${what}-----`,
  ];
  it.each<readonly [string, readonly string[]]>([
    ["a certificate", pem("CERTIFICATE", inside)],
    ["a certificate without its last line", pem("CERTIFICATE", inside).slice(0, -1)],
    ["a certificate without its first line", pem("CERTIFICATE", inside).slice(1)],
    ["a public key", pem("PUBLIC KEY", inside)],
    ["one line, which can be a digest", ["a", inside[0] ?? "", "b"]],
    ["one line before words that go on", ["a", inside[0] ?? "", "and more words…"]],
    ["a list of digests", inside.map((line) => Buffer.from(line).toString("hex").slice(0, 64))],
    ["the same letter again and again", ["a".repeat(64), "a".repeat(64), "/".repeat(64)]],
    ["a pattern of few letters", ["aB3/".repeat(16), "aB3/".repeat(16)]],
    ["the lines of a mail, which are wider", insideOfKey(6, 76)],
    ["more lines than a key has", insideOfKey(140)],
    ["words behind it", ["EntryNotFoundErrorOfTheProgram"]],
  ])("are not seen in %s", (_, lines) => {
    expect(seen(...lines)).toEqual(lines);
  });

  it("are not seen in the lock files of this project", async () => {
    for (const name of ["pnpm-lock.yaml", "Cargo.lock", "uv.lock"]) {
      const text = await readFile(
        fileURLToPath(new URL(`../../../${name}`, import.meta.url)),
        "utf8",
      );
      expect(withoutKeys(text) === text, name).toBe(true);
    }
  });

  it("are found in a part of a text whose ends of the key lie outside of the part", () => {
    const text = ["before", ...keyOf("", 3), "after"].join("\n");
    const [from, to] = [text.indexOf("AAA0") - 10, text.indexOf("AAA1") + 4];
    expect(partWithoutKeys(text, from, to)).toBe(`${KEY_REMOVED}\n${KEY_REMOVED}`);
    expect(partWithoutKeys(text, 0, 6)).toBe("before");
    expect(partWithoutKeys(text, 0, text.length)).toBe(withoutKeys(text));
  });
});
