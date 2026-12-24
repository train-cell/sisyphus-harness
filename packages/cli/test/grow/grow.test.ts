/**
 * `grow` in a terminal, with a real kernel, the real kit and a played model. The model is a program
 * of ours that answers a plugin text, and a scripted model call of the run (stands in: the model,
 * which is outside of us and is played). The gaps are real: runs of the person's goals that call a
 * tool the program does not have, and the observer reads them. The stop is a real SIGINT to the
 * real command, which stops the program of the growth and its model.
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { Workshop } from "../support/workshop.ts";
import { Terminal } from "../tui/support/pty.ts";
import { KEY } from "../tui/support/virtual.ts";

const REPO = resolve(import.meta.dirname, "../../../..");
const PYTHON = resolve(REPO, ".venv/bin/python");
const PROGRAM = resolve(REPO, "packages/cli/src/bin.ts");
// The played answer of the Python tests: the same plugin text that the growth tests stage.
const ANSWER = `import json, sys
sys.path.insert(0, ${JSON.stringify(resolve(REPO, "python"))})
from tests.harness_evolve.grow.grow_support import played_answer
print(json.dumps(played_answer()))
`;
// A model that is asked, writes its process number to the file named in its first word, and waits.
const WAITING = `import os, sys, time
open(sys.argv[1], "w").write(str(os.getpid()))
sys.stdin.read()
time.sleep(120)
`;
// The model measured on this kernel, as the Python tests measure it: ability is measured, not assumed.
const MEASURE = `import sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(resolve(REPO, "python"))})
from harness_protocol.client import KernelClient
from harness_evolve.propose.writer import Model
from tests.harness_evolve.propose.propose_support import measured_in
home = Path(sys.argv[1])
with KernelClient.connect(home, "system") as system:
    measured_in(system, home, Model("local", "small", "rev-1"), "able", (12, 12, 12))
`;
const SLOW = 300_000;

let shop: Workshop;
let writer: string;

beforeAll(async () => {
  shop = await Workshop.open();
  writer = join(shop.at.home, "grow-writer.json");
  writeFileSync(
    writer,
    JSON.stringify({
      command: [PYTHON, "-c", ANSWER],
      provider_id: "local",
      model_id: "small",
      version: "rev-1",
      most_usd: 0,
    }),
  );
}, SLOW);
afterAll(() => shop.close());

/** The folders that the growth writes for a candidate: none is kept for a stopped attempt. */
const growFolders = (): string[] => {
  const folder = join(shop.at.home, "candidates");
  return existsSync(folder)
    ? readdirSync(folder).filter((name) => name.startsWith("toolpack-grow-"))
    : [];
};

const candidates = async () =>
  (await shop.at.system.call("promotion.candidates", { limit: 50 })).items;

/** The Python program, run with the words given in the repository, and its exit code. */
function python(code: string, ...words: string[]): Promise<number | null> {
  return new Promise((done) => {
    const program = spawn(PYTHON, ["-c", code, ...words], {
      cwd: REPO,
      env: { PATH: process.env.PATH ?? "", PYTHONPATH: resolve(REPO, "python") },
      stdio: "ignore",
    });
    program.once("close", done);
  });
}

async function switchedOn(): Promise<void> {
  await shop.at.owner.call("guards.set_killswitch", {
    evolution_enabled: true,
    growth_enabled: true,
  });
  expect((await shop.cli(["flags", "set", "evolve.propose", "on"])).exit).toBe(0);
  expect((await shop.cli(["flags", "set", "evolve.observe", "on"])).exit).toBe(0);
}

/** Two runs of the person's goals that call a tool the program does not have: a gap that stayed. */
async function gapOf(tool: string, goals: readonly string[]): Promise<void> {
  for (const [number, goal] of goals.entries()) {
    await shop.scene([
      calls(call(`c${number}`, tool), args({})),
      says(text("Αυτό το εργαλείο δεν υπάρχει εδώ.")),
    ]);
    expect((await shop.cli(["run", goal])).exit).toBe(0);
  }
  const gaps = (await openCases()).filter(([, at]) => at?.includes(tool));
  expect(gaps, `the observer reads the gap of ${tool}`).toHaveLength(1);
}

// The open cases of the observer, as the command reads them: the kind, the name of the thing and the
// number of occasions. A gap of the person's own runs is there with its name.
const OPEN_CASES = `import json, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(resolve(REPO, "python"))})
from harness_protocol.client import KernelClient
from harness_evolve.clock import SystemClock
from harness_evolve.observe.cases import open_cases
from harness_evolve.observe.observer import Observer
home = Path(sys.argv[1])
with KernelClient.connect(home, "system") as system:
    Observer(system, SystemClock()).look()
    cases = open_cases(system, SystemClock()).cases
    print(json.dumps([[one.kind, one.at, len(one.occasions)] for one in cases]))
`;

async function openCases(): Promise<[string, string | null, number][]> {
  return new Promise((done, fail) => {
    const program = spawn(PYTHON, ["-c", OPEN_CASES, shop.at.home], {
      cwd: REPO,
      env: { PATH: process.env.PATH ?? "", PYTHONPATH: resolve(REPO, "python") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    program.stdout.setEncoding("utf8").on("data", (piece: string) => (out += piece));
    program.stderr.setEncoding("utf8").on("data", (piece: string) => (err += piece));
    program.once("close", (code) => (code === 0 ? done(JSON.parse(out)) : fail(new Error(err))));
  });
}

const ENGLISH_STEP = /^(looked|asked|checked|proposed)/;

describe("grow", () => {
  it("wants to know which program writes the plugin, and asks nobody", async () => {
    const said = await shop.cli(["grow", "μέτρησε", "τις", "γραμμές"]);
    expect(said.exit).toBe(2);
    expect(said.err).toContain("grow needs --writer FILE");
    expect(await candidates()).toEqual([]);
  });

  it(
    "refuses a gap from a model that was not measured here, and stages nothing",
    async () => {
      await switchedOn();
      await gapOf("count_lines", ["count the lines", "count the lines of a file"]);
      const said = await shop.cli(["grow", "count", "the", "lines", "--writer", writer, "--json"]);
      expect(said.exit).toBe(0);
      expect(said.json()).toMatchObject({
        outcome: "none",
        code: "ERR_ABILITY_LEVEL",
        in_use: false,
      });
      expect(await candidates()).toEqual([]);
    },
    SLOW,
  );

  it("puts an archived plugin back only through the kernel: a plugin that is not archived is refused, and nothing changes", async () => {
    const before = (await candidates()).length;
    const said = await shop.cli(["grow", "--restore", "art-not-archived-here"]);
    expect(said.exit).not.toBe(0);
    // The kernel's own refusal, as the store says it: nothing is put back.
    expect(said.err).toContain("no archive of this artifact");
    expect(await candidates()).toHaveLength(before);
  });

  it.each([
    ["Greek", ["μέτρησε", "τις", "λέξεις"]],
    ["English", ["bake", "a", "cake"]],
  ])(
    "refuses a wish that no open failure of the person names, in %s, before the model is asked",
    async (_language, words) => {
      const said = await shop.cli(["grow", ...words, "--writer", writer, "--json"]);
      expect(said.exit).toBe(0);
      expect(said.json()).toMatchObject({ outcome: "none", code: "no_fix", in_use: false });
      // Only the look is a step: nothing was asked and no trial began.
      expect(said.err).not.toMatch(/asked the model|ζήτησα από το μοντέλο/);
      expect(said.err).not.toMatch(/proposed as|πρότεινα ως/);
      expect(await candidates()).toEqual([]);
    },
    SLOW,
  );

  it(
    "stages a plugin for an open English gap, the steps on standard error and the result alone on standard output",
    async () => {
      expect(await python(MEASURE, shop.at.home)).toBe(0);
      await gapOf("count_rows", ["count the rows", "count the rows of a table"]);
      const said = await shop.cli(["grow", "count", "the", "rows", "--writer", writer, "--json"]);
      expect(said.exit).toBe(0);
      expect(said.json()).toMatchObject({ outcome: "staged", in_use: false });
      const steps = said.err.split("\n").filter((line) => line.length > 0);
      expect(steps).toHaveLength(4);
      expect(steps[0]).toMatch(ENGLISH_STEP);
      expect(steps[3]).toMatch(/^proposed as /);
      expect(await candidates()).toHaveLength(1);
    },
    SLOW,
  );

  it(
    "stops at a real SIGINT: the model's program ends, no candidate is kept, the next attempt meets the cooldown",
    async () => {
      await gapOf("count_files", ["count the files", "count the files of a folder"]);
      const pidFile = join(shop.at.home, "waiting-model.pid");
      const waiting = join(shop.at.home, "waiting-writer.json");
      writeFileSync(
        waiting,
        JSON.stringify({
          command: [PYTHON, "-c", WAITING, pidFile],
          provider_id: "local",
          model_id: "small",
          version: "rev-1",
          most_usd: 0,
        }),
      );
      const before = (await candidates()).length;
      const foldersBefore = growFolders();
      const words = ["count", "the", "files"];
      const child = spawn(
        process.execPath,
        [PROGRAM, "grow", ...words, "--writer", waiting, "--json"],
        {
          env: { PATH: process.env.PATH ?? "", TMPDIR: process.env.TMPDIR ?? "", ...shop.env },
          cwd: shop.root,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let err = "";
      child.stderr.setEncoding("utf8").on("data", (piece: string) => (err += piece));
      const gone = new Promise<number | null>((done) => child.once("close", done));
      const until = Date.now() + 120_000;
      while (!existsSync(pidFile) && Date.now() < until)
        await new Promise((r) => setTimeout(r, 50));
      expect(existsSync(pidFile), "the model was asked and is waiting").toBe(true);
      const model = Number(readFileSync(pidFile, "utf8"));
      child.kill("SIGINT");
      expect(await gone).toBe(130);
      expect(err).toMatch(/stopped/);
      // The model's program is gone: its process number no longer names a process.
      expect(() => process.kill(model, 0)).toThrow();
      expect(await candidates()).toHaveLength(before);
      expect(growFolders()).toEqual(foldersBefore);
      // The lock is free: the kernel takes the lock before the cooldown, so a lock left by the stopped
      // attempt would have said busy. The next attempt meets the cooldown of the stopped one instead.
      const next = await shop.cli(["grow", ...words, "--writer", writer, "--json"]);
      expect(next.exit).toBe(0);
      expect(next.json()).toMatchObject({ outcome: "none", code: "cooldown", in_use: false });
      expect((next.json() as { why: string }).why).toContain("ERR_COOLDOWN");
    },
    SLOW,
  );
  it(
    "/grow typed in the terminal runs the same command, and the page says what was staged",
    async () => {
      await gapOf("count_pages", ["count the pages", "count the pages of a book"]);
      const before = (await candidates()).length;
      const at = new Terminal(shop);
      try {
        // The first screen shows the last run, or says there is none yet.
        await at.sees(/no run yet|last /);
        at.type(`/grow count the pages --writer ${writer}`, KEY.enter);
        // The steps show on the screen while the model answers; the page says what was staged at the end.
        await at.sees("looked:", 120_000);
        await at.sees("staged, not in use", 120_000);
        expect(await candidates()).toHaveLength(before + 1);
      } finally {
        await at.close();
      }
    },
    SLOW,
  );
});
