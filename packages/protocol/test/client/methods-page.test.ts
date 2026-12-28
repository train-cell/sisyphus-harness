/**
 * What the pages for a person say about the methods of the kernel: `crates/harness-kernel/README.md` names every one of
 * them in the row of its namespace, and nothing that is not there, and the numbers of that page and of the decision about
 * the kernel are those of the table. The table itself is compared with the kernel's own in `methods-table.test.ts`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { METHODS } from "../../src/client/methods.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8").replace(/\s+/gu, " ");
const README = read("crates/harness-kernel/README.md");
const DECISION = read("docs/decisions/0002-kernel.md");
const WORDS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(
    " ",
  );

const methods = Object.entries(METHODS);
const repeated = (rule: string): number =>
  methods.filter(([, method]) => method.repeat === rule).length;

/** The number that stands in the one place of a page that the pattern finds. */
function told(page: string, pattern: RegExp): number {
  const word = pattern.exec(page)?.[1] ?? `nothing fits ${String(pattern)}`;
  return WORDS.includes(word) ? WORDS.indexOf(word) : Number(word);
}

/** The names behind each "`namespace.*`" of the list, up to the next one. */
function listed(): Map<string, string[]> {
  const list = README.slice(README.indexOf("Registered now, by namespace"));
  const starts = [...list.matchAll(/`([a-z]+)\.\*`/gu)].filter(
    // "the two of `provider.*`" in a sentence begins no row: a row begins the line, or comes after another one.
    ({ index }) => /(?:- |\. )$/u.test(list.slice(0, index)),
  );
  return new Map(
    starts.map((start, at) => {
      const words = list.slice(
        start.index,
        starts[at + 1]?.index ?? list.indexOf("`store.approve_and_promote`"),
      );
      return [
        start[1] ?? "",
        [...words.matchAll(/`([a-z0-9_]+)`/gu)].map(([, name]) => name ?? ""),
      ];
    }),
  );
}

describe("the page of the kernel", () => {
  it("names every method in the row of its namespace, and none that is not there", () => {
    const rows = listed();
    const named = [...rows].flatMap(([space, names]) => names.map((name) => `${space}.${name}`));
    // A row can name one twice: once for who may call it.
    expect([...new Set(named)].toSorted()).toEqual(methods.map(([name]) => name).toSorted());
  });

  it("has the numbers of the table", () => {
    expect({
      all: told(README, /by namespace \((\d+) methods\)/u),
      reads: told(README, /In this build (\d+) methods are reads/u),
      commands: told(README, /reads, (\d+) writes take a `command_id`/u),
      nothing: told(README, /only for the (\w+) methods that take nothing/u),
    }).toEqual({
      all: methods.length,
      reads: repeated("none"),
      commands: repeated("command_id"),
      nothing: methods.filter(([, { types }]) => types.params === null).length,
    });
  });
});

describe("the decision about the kernel", () => {
  it("has the numbers of the table", () => {
    expect({
      reads: told(DECISION, /at this build: (\d+) reads/u),
      commands: told(DECISION, /reads, (\d+) writes with a `command_id`/u),
      not_safe: told(DECISION, /one same-key write and (\w+) `not_safe` methods/u),
      again: told(DECISION, /`command_id` \((\d+) writes, every write except/u),
      others: told(DECISION, /every write except the (\w+) below\)/u),
    }).toEqual({
      reads: repeated("none"),
      commands: repeated("command_id"),
      not_safe: repeated("not_safe"),
      again: repeated("command_id"),
      others: repeated("not_safe") + repeated("same_key"),
    });
  });
});
