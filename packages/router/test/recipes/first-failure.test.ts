import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { failureText, firstFailure, type TestLog } from "../../src/recipes/first-failure.ts";
import { cook } from "../../src/recipes/recipe.ts";

const ROOT = "/work/pager";
/** What the real programs have written about the same small project. */
const logOf = (name: string) =>
  readFileSync(fileURLToPath(new URL(`logs/${name}.txt`, import.meta.url)), "utf8");
const calm = new AbortController().signal;

const filled = (line: number, text: string) => `${"\n".repeat(line - 1)}  ${text}\n`;
const files: Record<string, string> = {
  "tests/test_pager.py": filled(11, "assert pages(11, 5) == 3"),
  "test/pager.test.js": filled(8, "assert.equal(pages(11, 5), 3);"),
  "test/pager.test.ts": filled(10, "expect(pages(11, 5)).toBe(3);"),
  "src/lib.rs": filled(16, 'assert_eq!(pages(11, 5), 3, "μισή σελίδα");'),
};

const cooked = (text: string, more: Partial<TestLog> = {}) =>
  cook(
    firstFailure,
    { ...{ text, root: ROOT, read: async (path) => files[path] ?? null }, ...more },
    calm,
  );

const FOUND = {
  pytest: ["test_μισή_σελίδα", "assert 2 == 3", "tests/test_pager.py", 11],
  node: [
    "μισή σελίδα",
    "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:",
    "test/pager.test.js",
    8,
  ],
  vitest: [
    "pages > μισή σελίδα",
    "AssertionError: expected 2 to be 3 // Object.is equality",
    "test/pager.test.ts",
    10,
  ],
  cargo: ["tests::half", "assertion `left == right` failed: μισή σελίδα", "src/lib.rs", 16],
} as const;

describe("the first failure", () => {
  it.each(Object.entries(FOUND))("is found in what %s says", async (program, found) => {
    const [test, message, file, line] = found;
    const result = await cooked(logOf(program));
    expect(result).toEqual({
      isDone: true,
      output: { program, test, message, file, line, source: files[file]?.trim() },
    });
  });

  it("is found between colours and Windows line ends too", async () => {
    const coloured = logOf("pytest").replaceAll("E  ", "\u001b[31mE\u001b[0m  ");
    expect((await cooked(coloured)).isDone).toBe(true);
    expect((await cooked(logOf("cargo").replaceAll("\n", "\r\n"))).isDone).toBe(true);
  });

  it.each([
    ["one", "pytest-chain", 5],
    ["two", "pytest-chain-of-three", 8],
  ])(
    "is the error with which the test has ended, and not one that was caught before it (%s)",
    async (_caught, log, line) => {
      const source = 'raise ValueError("λείπει το μέγεθος")';
      const result = await cooked(logOf(log), { read: async () => filled(line, source) });
      expect(result).toMatchObject({
        isDone: true,
        output: { message: "ValueError: λείπει το μέγεθος", file: "config.py", line, source },
      });
    },
  );

  it("is not looked for in what the test itself has printed", async () => {
    const read = async (path: string) =>
      path === "tests/test_print.py" ? filled(4, "assert 1 == 2") : filled(3, "c = 3");
    expect(await cooked(logOf("pytest-printed"), { read })).toMatchObject({
      isDone: true,
      output: { message: "assert 1 == 2", file: "tests/test_print.py", line: 4 },
    });
  });

  it("is a small part of what the program has written", async () => {
    for (const program of Object.keys(FOUND)) {
      const result = await cooked(logOf(program));
      if (!result.isDone) throw new Error(result.why);
      const text = failureText(result.output);
      expect(text.length).toBeLessThan(logOf(program).length / 4);
      expect(text).toContain(`:${result.output.line}: `);
    }
  });

  // stands in: a file of the project that is another one or gone since the test has run
  const BACK: readonly (readonly [string, string, Partial<TestLog>, string])[] = [
    ["all is well", "12 passed in 0.03s\n", {}, "no test program that it knows"],
    ["nothing was said", "", {}, "no test program that it knows"],
    ["two programs have failed", `${logOf("cargo")}\n${logOf("pytest")}`, {}, "are both in it"],
    [
      "a test has panicked twice, because one of them can have been caught",
      logOf("cargo-caught"),
      { read: async () => filled(5, "panic!()") },
      "more than one panic",
    ],
    [
      "the file is not there",
      logOf("cargo"),
      { read: async () => null },
      "src/lib.rs is not in the project",
    ],
    [
      "the file is another version",
      logOf("cargo"),
      { read: async () => "one line\n" },
      "nothing in line 16",
    ],
    [
      "it broke outside",
      logOf("cargo").replaceAll("src/lib.rs", "/etc/lib.rs"),
      {},
      "outside of the project",
    ],
    [
      "the path climbs",
      logOf("cargo").replaceAll("src/lib.rs", "../x/lib.rs"),
      {},
      "outside of the project",
    ],
    [
      "the place is missing",
      logOf("vitest").replaceAll("❯", ">"),
      {},
      "vitest did not say where it broke",
    ],
    [
      "it is far too long",
      `${logOf("cargo")}${"x\n".repeat(400_000)}`,
      {},
      "more than this recipe reads",
    ],
  ];
  it.each(BACK)("gives the work back when %s", async (_name, text, more, why) => {
    const result = await cooked(text, more);
    expect(result).toMatchObject({ isDone: false, why: expect.stringContaining(why) });
  });

  it("does not need long for lines that nobody can read", async () => {
    const line = `___${" _".repeat(200_000)}`;
    const begin = performance.now();
    const result = await cooked(`${line}\n${"E ".repeat(50_000)}\n${"❯ ".repeat(40_000)}\n`);
    expect(result.isDone).toBe(false);
    expect(performance.now() - begin).toBeLessThan(500);
  });
});
