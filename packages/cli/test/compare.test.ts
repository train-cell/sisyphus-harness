/** `eval compare` over a real run of the arena with two scripted arms (plan H12). */
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cells } from "../src/show/look.ts";
import { cli } from "./support/terminal.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const TASKS = ["none-limits-conflict", "none-cache-key-readonly"];
let folder = "";
let suite = "";
let run = "";

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "compare-"));
  suite = join(folder, "σουίτα");
  run = join(folder, "a:run");
  for (const task of TASKS)
    await cp(join(ROOT, "evals/dev/tasks", task), join(suite, "tasks", task), { recursive: true });
  const python = (args: readonly string[]) =>
    execFileSync(join(ROOT, ".venv/bin/python"), args, { cwd: ROOT, encoding: "utf8" });
  const code =
    "import json,sys;from pathlib import Path;from harness_eval.report.arms import scripted_arms;print(json.dumps(scripted_arms(Path('evals/dev/arms').resolve(),Path(sys.argv[1]))))";
  await writeFile(join(folder, "arms.json"), python(["-c", code, suite]));
  python(
    [
      ["-m", "harness_eval.arena", "run", "--suite", suite, "--out", run],
      ["--arms-file", join(folder, "arms.json"), "--arms", "baseline,worse"],
      ["--repeat", "1", "--seed", "1", "--suite-id", "small", "--tmp-base", join(folder, "tmp")],
      ["--prices", join(ROOT, "evals/dev/arms/prices.json")],
    ].flat(),
  );
}, 60_000);
afterAll(() => rm(folder, { recursive: true, force: true }));

const compare = (...words: string[]) =>
  cli(["eval", "compare", ...words, "--suite", suite], { cwd: folder, columns: 60 });

describe("eval compare", () => {
  it("shows two arms task by task, for a person and for a program", async () => {
    const said = await compare("a:run:baseline", "a:run:worse");
    expect([said.exit, said.err]).toEqual([0, ""]);
    expect(said.out).toMatch(/A: baseline +B: worse/);
    expect(said.out).toContain("B is better in 0, worse in 1");
    expect(said.out).toMatch(/1\/1 +0\/1 +none-limits-conflict/);
    for (const line of said.out.split("\n")) expect(cells(line)).toBeLessThanOrEqual(60);
    const { json, exit } = await compare("a:run:baseline", "a:run:worse", "--json");
    expect(exit).toBe(0);
    expect(json()).toMatchObject({ verdict: null, second_worse: 1, solved_difference: {} });
  });

  it("names no winner, and says why", async () => {
    const { out } = await compare("a:run:baseline", "a:run:worse");
    expect(out.replace(/\s+/g, " ")).toContain("No winner: nothing was declared before the run");
    expect(out).toContain("- each task was tried once");
  });

  it.each([
    [["a:run", "a:run:worse"], "has more than one arm. There are: baseline, worse"],
    [["a:run:καλύτερο", "a:run:worse"], "has no arm"],
    [["not-here", "a:run:worse"], "there is no run of the arena in"],
  ])("refuses %j", async (words, why) => {
    const { exit, err, out } = await compare(...words);
    expect([exit, out]).toEqual([2, ""]);
    expect(err).toContain(why);
  });

  it("stops with Ctrl-C", async () => {
    const words = ["eval", "compare", "a:run:baseline", "a:run:worse", "--suite", suite];
    const { exit, out } = await cli(words, { cwd: folder, interrupted: AbortSignal.abort() });
    expect([exit, out]).toEqual([130, ""]);
    const program = await cli([...words, "--json"], {
      cwd: folder,
      interrupted: AbortSignal.abort(),
    });
    expect(program.json()).toMatchObject({ error: { code: "ERR_INTERRUPTED", exit_code: 130 } });
  });
});
