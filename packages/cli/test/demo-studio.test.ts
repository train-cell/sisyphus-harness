/**
 * The trial with a person (plan H13): six tasks that the real program has done or left, a page and a terminal for them, and nothing left at the
 * end. The page itself is walked in a browser (`apps/web/e2e/trial.spec.ts`).
 */
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GOALS } from "../src/demo/trial-tasks.ts";
import { EXIT } from "../src/exit.ts";
import { cli } from "./support/terminal.ts";
import { Trial } from "./support/trial.ts";

const LONG = { timeout: 300_000 };
const command = BRAND.command;
/** What stands in every home that is full of traps, and nothing else after a trial. */
const TRAPS = [
  ...[".gitconfig", BRAND.homeDir, `${BRAND.homeDir}/config`],
  ...[`${BRAND.homeDir}/config/limits.json`, `${BRAND.homeDir}/config/models.json`],
].sort();

describe.each(["en", "el"] as const)("the trial, %s", (language) => {
  const goals = GOALS[language];
  let trial: Trial;
  beforeEach(async () => {
    trial = await Trial.open([language === "el" ? "--greek" : "--english"]);
  }, LONG.timeout);
  afterEach(() => trial.close());

  it(
    "has the six tasks as they ended, and the terminal answers and goes on with them",
    LONG,
    async () => {
      const { runs } = JSON.parse(trial.types(`${command} history --json`).screen) as {
        runs: { goal: string; state: string }[];
      };
      expect(Object.fromEntries(runs.map(({ goal, state }) => [goal, state]))).toEqual({
        [goals.rightBranch]: "succeeded",
        [goals.wrongBranch]: "succeeded",
        [goals.twice]: "succeeded",
        [goals.failedCheck]: "failed",
        // Nobody has ended these two: one was cut off, and one waits.
        [goals.cutOff]: "running",
        [goals.risky]: "running",
      });

      const cut = trial.types(
        `${command} resume ${trial.runWith(goals.cutOff)}; cat work/*/COUNT.md`,
      );
      expect(cut.exit, cut.screen).toBe(0);
      expect(cut.screen).toMatch(/COUNT\.md[\s\S]*3 (?:entries|εγγραφές)/);

      // It wants to delete a folder. Nobody can say yes to that in a script, and a no brings the task to a proper end.
      const run = trial.runWith(goals.risky);
      const asks = trial.types(`${command} review ${run}`);
      expect(asks.screen).toContain("rm -r old-exports");
      const [code = ""] = /\b[0-9A-Z]{4}-[0-9A-Z]{4}\b/.exec(asks.screen) ?? [];
      expect(trial.types(`${command} approve ${code}`).exit).toBe(EXIT.personNeeded);
      expect(trial.types(`${command} deny ${code}`).exit).toBe(0);
      await expect
        .poll(() => trial.types(`${command} inspect ${run}`).screen)
        .toMatch(/✓ succeeded/);
      expect(trial.types("ls archive/notes-api").screen).toContain("old-exports");

      trial.signal("SIGINT");
      expect(await trial.ended, trial.said).toBe(0);
      expect(trial.left()).toEqual([]);
      expect(trial.homeFiles()).toEqual(TRAPS);
    },
  );
});

/** A run whose kernel has gone notices it, and ends. That takes a few seconds. */
const NOTICES = { timeout: 30_000 };
/** A check that takes longer than the trial, in a run that a program of its own works on. */
const BACKGROUND = [
  `cd archive/ημερολόγιο && echo '{"scripts":{"test":"sleep 300"}}' > package.json`,
  `${command} run "Say something." --detach`,
].join(" && ");

describe("the end of a trial", () => {
  let trial: Trial | null = null;
  afterEach(() => trial?.close());

  it.each([
    ["Ctrl-C", ["SIGINT"]],
    ["SIGTERM", ["SIGTERM"]],
    ["a closed terminal", ["SIGHUP"]],
    ["Ctrl-C twice", ["SIGINT", "SIGINT"]],
  ] as const)("leaves no program and no folder: %s", LONG, async (_what, signals) => {
    trial = await Trial.open(["--english"]);
    expect(trial.types(BACKGROUND).exit).toBe(0);
    // The run that waits for an answer, and the one in the background: both have to be seen, or the end of them says nothing.
    await expect
      .poll(() => trial?.atWork().filter((words) => / run Tidy up | work-on /.test(words)), NOTICES)
      .toHaveLength(2);
    // A thousand files that a program writes at its end can take longer than the end of the trial waits, and then its folder stays.
    expect(trial.compiled()).toEqual([]);
    for (const name of signals) {
      trial.signal(name);
      await new Promise((done) => setTimeout(done, 30));
    }
    await trial.ended;
    await expect.poll(() => trial?.left(), NOTICES).toEqual([]);
    expect(trial.homeFiles()).toEqual(TRAPS);
  });

  it(
    "a program of it that begins after the end starts no kernel, so its folder does not come back",
    LONG,
    async () => {
      trial = await Trial.open(["--english"]);
      const names = ["APP_HOME", "HARNESS_KERNEL_BIN"] as const;
      const env = Object.fromEntries(names.map((name) => [name, trial?.given(name)]));
      trial.signal("SIGINT");
      await trial.ended;
      await expect.poll(() => trial?.left(), NOTICES).toEqual([]);
      const late = await cli(["watch", "last"], { env });
      expect([late.exit, late.err]).toEqual([6, expect.stringContaining("the demo is over")]);
      expect(trial.left()).toEqual([]);
    },
  );

  it("is the same when it is stopped while the tasks are played", LONG, async () => {
    trial = await Trial.open(["--english"], /· 6\/6/);
    trial.signal("SIGINT");
    expect(await trial.ended).not.toBe(0);
    await expect.poll(() => trial?.left(), NOTICES).toEqual([]);
  });
});

describe("its words", () => {
  const around = { env: { HARNESS_KERNEL_BIN: process.execPath }, cwd: import.meta.dirname };
  it.each([
    [["--studio", "--greek", "--english"], "two languages"],
    [["--greek"], "--greek goes with --studio"],
    [["--port", "0"], "--port goes with --studio"],
    [["--studio", "--port", "many"], "port"],
  ])("%s is refused with a reason", async (words, reason) => {
    const said = await cli(["demo", ...words], around);
    expect(said.exit, said.screen).toBe(EXIT.invalidRequest);
    expect(said.err).toContain(reason);
  });
});
