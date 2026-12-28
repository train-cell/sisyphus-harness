/**
 * What `accept-edits` does without a question, and what `rewind` brings back of it (plan §6.2, §7.6), as the table of `docs/guides/CLI.md` says it:
 * the rows of the table are the rows of this test. Where nothing brings a file back a person is asked first, and the table names the exceptions.
 * The real program, kernel, sandbox and git; the replay server stands in for the model.
 */
import { createHash } from "node:crypto";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_KEPT_BYTES } from "@harness/runtime";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { bash, Workshop } from "./support/workshop.ts";

const GUIDE = readFileSync(join(import.meta.dirname, "../../../docs/guides/CLI.md"), "utf8");
const MINE = "my own words\n";
/** A file that git has, one that it does not have yet, and one that it ignores. */
const FILES = ["had.txt", "new.txt", "mine.local"] as const;

const digestOf = (words: string) => createHash("sha256").update(words).digest("hex").slice(0, 12);

type Back = "comes back" | "is lost";
interface Row {
  /** The first cell of the row in the guide. */
  readonly what: string;
  readonly isAsked: boolean;
  /** What becomes of each of the three files. */
  readonly back: readonly [Back, Back, Back];
  readonly turn: (file: string) => unknown;
  readonly isLarge?: true;
  /** It has not ended when the call has. */
  readonly isJob?: true;
}
const ALL = ["comes back", "comes back", "comes back"] as const;
const NOT_IGNORED = ["comes back", "comes back", "is lost"] as const;
const NONE = ["is lost", "is lost", "is lost"] as const;

const ROWS: readonly Row[] = [
  {
    what: "the tools `write` and `edit`",
    isAsked: false,
    back: ALL,
    turn: (path) => calls(call("c1", "write"), args({ path, text: "x\n", digest: digestOf(MINE) })),
  },
  {
    what: "`echo x > FILE`, `>>`",
    isAsked: false,
    back: ALL,
    turn: (file) => bash(`echo x > ${file}`),
  },
  {
    what: "`sed -i …`, `rm`, `mv`, `cp`, and every command that is not on the list",
    isAsked: true,
    back: ALL,
    turn: (file) => bash(`sed -i.old s/own/no/ ${file}`),
  },
  {
    what: "a test or a build of the list, such as `python3 -m unittest`, that writes FILE by itself",
    isAsked: false,
    back: NOT_IGNORED,
    turn: (file) => bash(`python3 -m unittest -q t_${file.split(".")[0]}`),
  },
  {
    what: "a script that writes FILE by itself: `sh write.sh`",
    isAsked: true,
    back: NOT_IGNORED,
    turn: (file) => bash(`sh ${file}.sh`),
  },
  {
    what: "`echo x > FILE`, when FILE has more than 16 MiB",
    isAsked: true,
    back: NONE,
    turn: (file) => bash(`echo x > ${file}`),
    isLarge: true,
  },
  {
    what: "`echo x > FILE` as a job in the background",
    isAsked: false,
    back: NONE,
    turn: (file) =>
      calls(call("c1", "bash"), args({ command: `echo x > ${file}`, background: true })),
    isJob: true,
  },
];

const lineOf = ({ what, isAsked, back }: Row): string =>
  `| ${[what, isAsked ? "yes" : "no", ...back].join(" | ")} |`;

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const read = (file: string) => readFileSync(shop.inProject(file), "utf8");

/** The project with the three files, and what the model does to one of them. */
async function sceneOf(row: Row, file: string) {
  const waits = bash("python3 -m unittest -q t_waits", "c2");
  await shop.scene([row.turn(file), ...(row.isJob ? [waits] : []), says(text("Done."))]);
  writeFileSync(shop.inProject(".gitignore"), "*.local\n");
  for (const name of FILES) {
    writeFileSync(shop.inProject(name), MINE);
    if (row.isLarge) truncateSync(shop.inProject(name), MAX_KEPT_BYTES + 1);
    writeFileSync(shop.inProject(`${name}.sh`), `echo x > ${name}\n`);
    const test = `import unittest\nclass T(unittest.TestCase):\n    def test_it(self):\n        open("${name}", "w").write("x")\n`;
    writeFileSync(shop.inProject(`t_${name.split(".")[0]}.py`), test);
  }
  // A loop of the shell would be asked about, and this one is not.
  const loop = `import time, unittest\nclass T(unittest.TestCase):\n    def test_it(self):\n        while "own" in open("${file}").read():\n            time.sleep(0.05)\n`;
  writeFileSync(shop.inProject("t_waits.py"), loop);
  shop.git("add", ".gitignore", FILES[0]);
  shop.git("commit", "--quiet", "-m", "one more");
}

describe.each(ROWS)("$what", (row) => {
  it("stands in the table of the guide like this", () => {
    expect(GUIDE).toContain(`\n${lineOf(row)}\n`);
  });

  it.each([0, 1, 2] as const)(
    "is asked about and comes back as the table says: file %i",
    async (at) => {
      const file = FILES[at];
      await sceneOf(row, file);
      const before = read(file);
      const said = await shop.cli(["run", "Do it", "-m", "accept-edits", "--json"], atTerminal());
      expect(said.exit, said.err).toBe(0);
      expect(said.screen.includes("Allow this once?")).toBe(row.isAsked);
      expect(read(file)).not.toBe(before);
      const { run_id } = said.json() as { run_id: string };
      const back = await shop.cli(["rewind", run_id, "--yes", "--json"]);
      const now = read(file) === before ? "comes back" : "is lost";
      expect(now, back.out + back.err).toBe(row.back[at]);
    },
  );
});

it("nobody there: what would be asked about is not done, and the file stays", async () => {
  const large = ROWS.find(({ isLarge }) => isLarge) as Row;
  await sceneOf(large, FILES[2]);
  const before = read(FILES[2]);
  const said = await shop.cli(["run", "Do it", "-m", "accept-edits", "--json"]);
  expect(said.exit).not.toBe(6);
  expect(read(FILES[2])).toBe(before);
});
