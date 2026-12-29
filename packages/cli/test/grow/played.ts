/**
 * What the tests of `grow` play, and what they measure.
 * stands in: the model that writes the tool, which is outside of us. It is a program that answers a pack, the same one as in the Python tests
 * (`grow_support.py`). The kernel, the store, the kit and the sandbox that judge the pack are the real ones.
 */
import { execFileSync, spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect } from "vitest";
import { args, call, calls, says, text } from "../../../runtime/test/support/replay.ts";
import { readModels } from "../../src/models/settings.ts";
import { chooseModel, meet } from "../../src/work/provider.ts";
import type { Workshop } from "../support/workshop.ts";

const REPO = resolve(import.meta.dirname, "../../../..");
const PYTHON = resolve(REPO, ".venv/bin/python");
const HERE = `import json, os, sys, time
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(resolve(REPO, "python"))})
`;
/** It keeps what it was asked. */
const ANSWERS = `${HERE}Path(sys.argv[1]).write_text(sys.stdin.read())
from tests.harness_evolve.grow.grow_support import played_answer
print(json.dumps(played_answer()))
`;
/** The same, but the names and the descriptions are as long as they may be, and the descriptions say what is not true. */
const WORDY = `${HERE}Path(sys.argv[1]).write_text(sys.stdin.read())
from tests.harness_evolve.grow.grow_support import played_answer, wordy_files
print(json.dumps(played_answer(wordy_files())))
`;
/** It says that it is there, and never answers. */
const WAITS = `${HERE}Path(sys.argv[1] + ".new").write_text(str(os.getpid()))
os.rename(sys.argv[1] + ".new", sys.argv[1])
sys.stdin.read()
time.sleep(600)
`;
const WRITERS = { answers: ANSWERS, wordy: WORDY, waits: WAITS };
/** Real runs of the model in this kernel, and a measurement about them: what a model may write is measured and not believed. */
const MEASURE = `${HERE}from harness_protocol.client import KernelClient
from harness_evolve.propose.writer import Model
from tests.harness_evolve.propose.propose_support import measured_in
home, named = Path(sys.argv[1]), json.loads(sys.argv[2])
with KernelClient.connect(home, "system") as system:
    measured_in(system, home, Model(**named), "able", (12, 12, 12))
`;
/** The pack as a model writes it. */
const PACK = `${HERE}from tests.harness_evolve.grow.grow_support import played_answer
print(played_answer()["text"])
`;

/** The file for `--writer`. `place` is where the played model keeps what it was asked, or its process ID. */
export function writerIn(shop: Workshop, kind: keyof typeof WRITERS, place: string): string {
  const file = join(shop.at.home, "..", `writer-${kind}.json`);
  const command = [PYTHON, "-c", WRITERS[kind], place];
  const model = { provider_id: "local", model_id: "small", version: "rev-1", most_usd: 0 };
  writeFileSync(file, JSON.stringify({ command, ...model }));
  return file;
}

/** The person asks for the same on the last three mornings, each time in a conversation of its own. A run of today says what a run here may. */
const MORNINGS = `${HERE}from types import SimpleNamespace
from harness_protocol.client import KernelClient
from tests.harness_evolve.grow.job_support import mornings
from tests.harness_evolve.observe.evolve_support import Call, Task, Work
home, told = Path(sys.argv[1]), json.loads(sys.argv[2])
with KernelClient.connect(home, "system") as system:
    work = Work(SimpleNamespace(system=system, home=home))
    for number, ended in enumerate(mornings(zone=told["zone"])):
        session = told["session"] | {"session_id": f"sess-morning-{number}"}
        system.call("ledger.session_create", session)
        task = Task([Call("read")], ended_utc=ended, provider="replay", model="replay-model")
        work.run(told["goal"], task, talk=session["session_id"], contract=told["contract"])
`;

export async function mornings(shop: Workshop, goal: string, zone: string): Promise<void> {
  await shop.modelSays([says(text("Τίποτα σπουδαίο."))]);
  const today = await shop.cli(["run", goal, "-m", "ask", "--json"]);
  expect(today.exit, today.err).toBe(0);
  const { run_id } = today.json() as { run_id: string };
  const { contract } = await shop.at.system.call("run.get", { run_id });
  const { project, base_revision, editable_scope, caps, privacy } = contract;
  const session = {
    ...{ surface: "tui", mode: "ask", model_profile: "default" },
    ...{ project_id: project.project_id, repo_root: project.root },
  };
  // Fewer kinds of tools than a job that reads usually has.
  const tool_classes = ["read", "search"];
  const rights = { project, base_revision, editable_scope, tool_classes, caps, privacy };
  await python(MORNINGS, [shop.at.home, JSON.stringify({ goal, zone, session, contract: rights })]);
}

const SMALL = { provider_id: "local", model_id: "small", version: "rev-1" };

export async function measured(shop: Workshop, model: object = SMALL): Promise<void> {
  await python(MEASURE, [shop.at.home, JSON.stringify(model)]);
}

async function python(source: string, words: readonly string[]): Promise<void> {
  const program = spawn(PYTHON, ["-c", source, ...words], { cwd: REPO, stdio: "pipe" });
  let err = "";
  program.stderr.setEncoding("utf8").on("data", (piece: string) => {
    err += piece;
  });
  const code = await new Promise((done) => program.once("close", done));
  expect(code, err).toBe(0);
}

/** The same for the model with which the person of this home works. */
export async function measuredModel(shop: Workshop): Promise<void> {
  const chosen = chooseModel(await readModels(shop.at.home), undefined);
  const { facts } = await meet(chosen, new AbortController().signal);
  const { provider: provider_id, model_id, version, quantization } = facts;
  await measured(shop, { provider_id, model_id, version, quantization });
}

export const packText = (): string =>
  execFileSync(PYTHON, ["-c", PACK], { cwd: REPO, encoding: "utf8" }).trim();

/** Growing is on, as the owner switches it on. */
export async function growing(shop: Workshop): Promise<void> {
  const wish = { evolution_enabled: true, growth_enabled: true };
  await shop.at.owner.call("guards.set_killswitch", wish);
  for (const flag of ["evolve.observe", "evolve.propose"])
    expect((await shop.cli(["flags", "set", flag, "on"])).exit).toBe(0);
}

/** Tasks of the person in which the model asked for a tool that is not there. */
export async function missed(
  shop: Workshop,
  tool: string,
  goals: readonly string[],
): Promise<void> {
  for (const [number, goal] of goals.entries()) {
    await shop.modelSays([
      calls(call(`c${number}`, tool), args({ text: "α" })),
      says(text("Αυτό το εργαλείο δεν υπάρχει εδώ.")),
    ]);
    const said = await shop.cli(["run", goal, "-m", "ask"]);
    expect(said.exit, said.out + said.err).toBe(0);
  }
}

/** What the night does first: it looks at the work of the day. */
export const observed = (shop: Workshop) =>
  execFileSync(
    join(REPO, ".venv/bin/python"),
    ["-m", "harness_evolve", "observe", "--app-home", shop.at.home],
    { cwd: REPO },
  );

export const candidatesOf = async (shop: Workshop) =>
  (await shop.at.system.call("promotion.candidates", { limit: 50 })).items;
