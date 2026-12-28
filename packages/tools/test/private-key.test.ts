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
    ["found in several files", inside.map((line) => `certs/id_rsa:${line}`), gone(6)],
    [
      "found in several files with their numbers",
      inside.map((line, at) => `certs/id_rsa:${at + 4}:${line}`),
      gone(6),
    ],
    [
      "in a list of changes with colors",
      inside.map((line) => `\u001b[32m+${line}\u001b[m`),
      gone(6),
    ],
    [
      "found in several files with the first line and without the last",
      [open[0] ?? "", ...inside].map((line, at) => `certs/id_rsa:${at + 1}:${line}`),
      [`certs/id_rsa:1:-----${"BEGIN"} PRIVATE KEY-----`, ...gone(6)],
    ],
    ["with the end of each line shown", inside.map((line) => `${line}$`), gone(6)],
    ["with the ends of Windows shown", inside.map((line) => `${line}^M$`), gone(6)],
    ["with the ends of Windows", inside.map((line) => `${line}\r`), inside.map(() => "-\r")],
  ])("are found %s", (_, lines, left) => {
    expect(seen(...lines).map((line) => line.replace(KEY_REMOVED, "-"))).toEqual(left);
  });

  it.each([
    ["\\n", "a value of JSON"],
    ["\\r\\n", "one with the ends of Windows"],
    ["\\\\n", "JSON inside of JSON"],
  ])("are found when %j stands between them, as in %s", (between) => {
    const cut = [inside[0]?.slice(30) ?? "", ...inside.slice(1)].join(between).slice(0, -9);
    for (const [before, after] of [
      ["", ""],
      ['{"a": 1, "k": "', '", "b": 2}'],
      [`KEY="`, `"`],
    ] as const) {
      const left = withoutKeys(`a\n${before}${cut}${after}\nb`);
      expect(left).toBe(`a\n${before}${KEY_REMOVED}${after}\nb`);
    }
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
    [
      "one line of JSON with words and ends of lines",
      [JSON.stringify("a word\nand more\n".repeat(9))],
    ],
    ["a pattern in one line of JSON", [JSON.stringify("aB3/".repeat(16).concat("\n").repeat(4))]],
    ["a certificate in JSON", [JSON.stringify(pem("CERTIFICATE", inside).join("\n"))]],
    [
      "digests of files, each with its name",
      insideOfKey(4).map((line, at) => `"file-${at}.js": "sha384-${line}",`),
    ],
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

  /** The first bytes of a key say what it is, in whatever width it is written. The rest is made up. */
  const headOf = (...bytes: number[]) =>
    Buffer.concat([Buffer.from(bytes), Buffer.from(insideOfKey(8).join(""), "base64")]).toString(
      "base64",
    );
  const VERSION = [0x02, 0x01, 0x00];
  const RSA_ID = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];
  const EC_ID = [0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01];
  it.each<readonly [string, string]>([
    ["RSA", headOf(0x30, 0x82, 0x04, 0xa3, ...VERSION, 0x02, 0x82, 0x01, 0x01, 0x00)],
    ["RSA in the newer form", headOf(0x30, 0x82, 0x04, 0xbd, ...VERSION, ...RSA_ID, 0x05, 0x00)],
    ["a curve in the newer form", headOf(0x30, 0x81, 0x87, ...VERSION, ...EC_ID)],
    ["a curve", headOf(0x30, 0x77, 0x02, 0x01, 0x01, 0x04, 0x20)],
    [
      "Ed25519",
      headOf(
        0x30,
        0x2e,
        ...VERSION,
        0x30,
        0x05,
        0x06,
        0x03,
        0x2b,
        0x65,
        0x70,
        0x04,
        0x22,
        0x04,
        0x20,
      ),
    ],
    ["OpenSSH", headOf(...Buffer.from("openssh-key-v1\0"))],
    ["a whole file in letters", Buffer.from(keyOf("RSA ").join("\n")).toString("base64")],
    ["another file in letters", Buffer.from(keyOf("OPENSSH ").join("\n")).toString("base64")],
    ["a third file in letters", Buffer.from(keyOf().join("\n")).toString("base64")],
  ])("are found by the beginning of %s, in one line and in lines of any width", (_, key64) => {
    expect(seen(`tls.key: ${key64}`, "b")).toEqual([`tls.key: ${KEY_REMOVED}`, "b"]);
    const wide = key64.match(/.{1,76}/gu) ?? [];
    expect(seen("a", ...wide, "", "b")).toEqual(["a", ...wide.map(() => "-"), "", "b"]);
    // Behind a value that is whole comes something else.
    const next = "EntryNotFoundErrorOfTheProgram";
    expect(seen(`k: "${key64}",`, next)).toEqual([`k: "${KEY_REMOVED}",`, next]);
    expect(seen(key64, next)).toEqual(["-", next]);
  });

  it("are not seen in a certificate or a public key in letters", () => {
    for (const what of ["CERTIFICATE", "PUBLIC KEY"]) {
      const file = Buffer.from(pem(what, inside).join("\n")).toString("base64");
      expect(seen(`tls.crt: ${file}`)).toEqual([`tls.crt: ${file}`]);
    }
    const certificate = headOf(0x30, 0x82, 0x03, 0x4f, 0x30, 0x82, 0x02, 0x37, 0xa0, 0x03);
    expect(seen(certificate)).toEqual([certificate]);
  });

  it("are looked for in a long text without a long wait", () => {
    const began = performance.now();
    for (const long of ["MIIEow", "\\n", "\\", "A", "LS0tLS1CRUdJTi", `\\n${"A".repeat(63)}`])
      withoutKeys(long.repeat(Math.ceil((1 << 20) / long.length)));
    expect(performance.now() - began).toBeLessThan(5_000);
  });

  it("are found in a part of a text whose ends of the key lie outside of the part", () => {
    const text = ["before", ...keyOf("", 3), "after"].join("\n");
    const [from, to] = [text.indexOf("AAA0") - 10, text.indexOf("AAA1") + 4];
    expect(partWithoutKeys(text, from, to)).toBe(`${KEY_REMOVED}\n${KEY_REMOVED}`);
    expect(partWithoutKeys(text, 0, 6)).toBe("before");
    expect(partWithoutKeys(text, 0, text.length)).toBe(withoutKeys(text));
  });
});
