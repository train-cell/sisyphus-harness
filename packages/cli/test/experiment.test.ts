/**
 * `eval experiment` runs the real experiments of the project (plan §11.6): the Arena, the kernels, the sandbox and the program are the real
 * ones. stands in: the played models of the experiments, for real ones, which would cost money.
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, describe, expect, it } from "vitest";
import { cells } from "../src/show/look.ts";
import { cli } from "./support/terminal.ts";

// The program names the folder without links, and on macOS the usual temporary folder is behind one.
const folder = realpathSync(mkdtempSync(join(tmpdir(), "experiment-")));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const experiment = (words: readonly string[], interrupted?: AbortSignal) =>
  cli(["eval", "experiment", ...words], {
    cwd: folder,
    columns: 60,
    ...(interrupted === undefined ? {} : { interrupted }),
  });

const LONG = { timeout: 300_000 };

describe("eval experiment", () => {
  it("runs one of them and shows its numbers, for a person and for a program", LONG, async () => {
    const words = ["e4", "--quick", "--out", "τα αποτελέσματα"];
    const said = await experiment(words);
    expect([said.exit, said.err.includes("ERR_")]).toEqual([0, false]);
    // What it is doing is told while it works, and not in the result.
    expect(said.err).toContain("e4: registered as ");
    expect(said.err).not.toContain("experiments: ");
    const text = said.out.replace(/\s+/g, " ");
    expect(text).toContain("E4 · Words first and meaning when needed, or always both");
    // Three long names do not fit beside each other here.
    expect(text).toContain("A: words-first B: words-first-again C: always-both A B C");
    expect(text).toMatch(/solved 0 of 1 0 of 1 1 of 1/);
    expect(text).toContain("always-both: undecided");
    expect(text).toContain("tested-isolated: the models were played");
    expect(text).toContain("This says nothing about a real model.");
    // What this experiment is about has its own rows.
    expect(text).toMatch(/found first five 0 0 1/);
    expect(text).toMatch(/leaks 0 0 0/);
    // The path of a folder stays in one piece, and every other line keeps to the width of the terminal.
    const lines = said.out.split("\n");
    expect(lines).toContain(join(folder, "τα αποτελέσματα"));
    for (const line of lines.filter((one) => !one.includes(folder)))
      expect(cells(line)).toBeLessThanOrEqual(60);

    // The same command with the same folder goes on: here nothing is left to do.
    const again = await experiment([...words, "--json"]);
    expect(again.exit).toBe(0);
    expect(again.json()).toMatchObject({
      status: "tested-isolated",
      out: join(folder, "τα αποτελέσματα"),
      experiments: [{ id: "e4", is_quick: true, tasks: 1, repetitions: 1 }],
    });
    const { experiments } = again.json() as {
      experiments: { arms: { arm: string; solved: number; specials: object }[] }[];
    };
    expect(experiments[0]?.arms.map(({ arm, solved }) => [arm, solved])).toEqual([
      ["words-first", 0],
      ["words-first-again", 0],
      ["always-both", 1],
    ]);
  });

  it.each([
    ["e9", "e9"],
    ["πείραμα", "πείραμα"],
    ["../e1", "../e1"],
  ])("refuses %s, because there is no such experiment", async (name, named) => {
    const said = await experiment([name, "--json"]);
    expect(said.exit).toBe(2);
    expect(said.json()).toMatchObject({ error: { code: "ERR_USAGE", exit_code: 2 } });
    expect(said.err).toContain(named);
    expect(said.err).toContain("There are: e1, e2, e3, e4, e5");
  });

  it("says why each of them broke off when all of them run", LONG, async () => {
    const out = join(folder, "χαλασμένα");
    const names = ["e1", "e2", "e3", "e4"];
    for (const name of names) {
      mkdirSync(join(out, name), { recursive: true });
      writeFileSync(join(out, name, "registered.json"), "{");
    }
    const said = await experiment(["all", "--quick", "--out", out]);
    expect([said.exit, said.out]).toEqual([6, ""]);
    expect(said.err).toContain(`broke off: ${names.join(", ")}`);
    // Without its reason nobody could do anything about it.
    expect(said.err.split("registered.json cannot be read")).toHaveLength(names.length + 1);
  });

  it("ends everything with Ctrl-C, and the same command goes on", LONG, async () => {
    const [out, press] = [join(folder, "stopped"), new AbortController()];
    const words = ["e4", "--quick", "--out", out];
    const running = experiment(words, press.signal);
    const journal = join(out, "e4", "earlier", "attempts.jsonl");
    const begun = () => existsSync(journal) && readFileSync(journal, "utf8").includes('"start"');
    for (const end = Date.now() + 240_000; !begun() && Date.now() < end; ) await sleep(20);
    const registered = readFileSync(join(out, "e4", "registered.json"), "utf8");
    press.abort();
    const stopped = await running;
    expect([stopped.exit, stopped.out]).toEqual([130, ""]);
    // The person has pressed it, so nothing is called broken.
    expect(stopped.err).toContain(
      "stopped. The same command with --out and the same folder goes on",
    );
    expect(stopped.err).not.toContain("ERR_");
    const listed = execFileSync("ps", ["-axo", "command="], { encoding: "utf8" });
    expect(listed.split("\n").filter((line) => line.includes(out))).toEqual([]);

    const whole = await experiment([...words, "--json"]);
    expect(whole.exit).toBe(0);
    expect(whole.json()).toMatchObject({ experiments: [{ arms: [{}, {}, { solved: 1 }] }] });
    expect(readFileSync(join(out, "e4", "registered.json"), "utf8")).toBe(registered);
  });
});
