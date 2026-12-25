/**
 * From the word of a person to a candidate that waits for the gate (plan §9.2, §10.1): the real learner writes the lesson into the
 * real kernel, and the real program of the engine, `python -m harness_evolve learned`, makes the proposal of it.
 */
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Learned } from "../../src/learning/learned.ts";
import { type KernelHome, kernelHome } from "../support/kernel-run.ts";
import { closeReplays } from "../support/replay.ts";
import {
  correctedIn,
  endOf,
  HARD,
  HARD_HABIT,
  habit,
  hardShop,
  INSTALL,
  learnerFor,
  memoryProgram,
  never,
  PNPM,
  pnpm,
  promoted,
  runs,
  switches,
  Talk,
  versionsOf,
} from "./kernel-support.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const YARN = "Χρησιμοποίησε `yarn`, όχι `pnpm`.";
let at: KernelHome;

interface Said {
  readonly artifact_id: string;
  readonly proposed: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly change?: string;
  readonly candidate_id?: string;
}

/** What the engine says of each lesson that waits. */
function proposals(): Said[] {
  const done = spawnSync(
    join(ROOT, ".venv/bin/python"),
    ["-m", "harness_evolve", "learned", "--app-home", at.home],
    { cwd: join(ROOT, "python"), encoding: "utf8", timeout: 100_000 },
  );
  if (done.status !== 0) throw new Error(done.stderr);
  return JSON.parse(done.stdout) as Said[];
}

const about = (learned: Learned): Said | undefined =>
  proposals().find(({ artifact_id }) => artifact_id === learned.proposal?.artifact_id);

/** The proposal that was made, or the whole answer when none was. */
function made(learned: Learned): Said {
  const said = about(learned);
  if (said?.proposed !== true) throw new Error(`no proposal: ${JSON.stringify(said)}`);
  return said;
}

const candidatesOf = async (learned: Learned) =>
  (
    await at.system.call("promotion.candidates", {
      limit: 100,
      artifact_id: learned.proposal?.artifact_id ?? "",
    })
  ).items;

const reject = (candidate_id = "") =>
  at.owner.call("promotion.reject", { candidate_id, reason: "δεν το θέλω" });

/** The owner lets the engine propose (`evolve.propose`), or learn from what a person said (`learning.corrections`). */
async function letIt(is_on: boolean, flag_id = "evolve.propose"): Promise<void> {
  const known = (await at.owner.call("flags.list", {})).items;
  const before = known.find((item) => item.flag_id === flag_id)?.updated_at;
  await at.owner.call("flags.set", {
    ...{ flag_id, model_id: "*", value: { kind: "switch", value: is_on } },
    ...{ default_value: { kind: "switch", value: false }, proven_benefit: false },
    ...(before === undefined ? {} : { expected: before }),
  });
}

async function taught(project: string): Promise<{ talk: Talk; learned: Learned }> {
  const talk = await correctedIn(at, project);
  const { learner } = learnerFor(at, project, pnpm);
  const learned = await learner.watch({ runs: talk.runs }, never);
  expect(learned.code).toBe("proposed");
  return { talk, learned };
}

beforeAll(async () => {
  at = await kernelHome();
  await switches(at, true);
  await letIt(true);
  await letIt(true, "learning.corrections");
});
afterEach(closeReplays);
afterAll(() => endOf(at));

describe("a lesson of a person", () => {
  it("becomes one candidate with its test, its undo and nobody else as author", async () => {
    const { learned } = await taught("first");
    expect(made(learned).change).toBe(PNPM);
    const [kept, ...more] = await candidatesOf(learned);
    expect(more).toEqual([]);
    const { test, artifact_id, sha256 } = learned.proposal ?? {};
    expect(kept).toMatchObject({
      candidate: {
        ...{
          mode: "organic_growth",
          cluster_id: expect.stringContaining(test?.test_id ?? "-"),
          artifact_id,
        },
        ...{ baseline_sha256: null, candidate_sha256: sha256, trust_ring: "ring_2a" },
      },
      contract: {
        weakness: "Χωρίς αυτό το μάθημα το ίδιο αίτημα πήγε πάλι λάθος, όταν δοκιμάστηκε.",
        change: PNPM,
        expected_fixes: [{ task_id: test?.test_id }],
      },
      economics: { exempt_reason: "correctness" },
      authors: [],
    });
    expect(kept?.contract.expected_risks).toHaveLength(3);
    expect(kept?.contract.undo[0]?.action).toContain("store.archive_organ");
    // Nothing is in use, and the same call again makes no second one.
    const listed = await at.system.call("store.list_artifacts", { limit: 200 });
    expect(listed.items.find((one) => one.artifact_id === artifact_id)?.current_sha256).toBeNull();
    expect(about(learned)).toBeUndefined();
    expect(await candidatesOf(learned)).toHaveLength(1);
  });

  it("is not proposed again after the owner refused it", async () => {
    const { learned } = await taught("refused");
    await reject(made(learned).candidate_id);
    expect(about(learned)).toBeUndefined();
    expect(await candidatesOf(learned)).toHaveLength(1);
  });

  it("gives way to a later one that takes it back", async () => {
    const { talk } = await taught("taken-back");
    await talk.say("Όχι pnpm, βάλε yarn αντί για pnpm.", runs("yarn install")());
    const other = learnerFor(at, "taken-back", habit(YARN, "yarn install", "pnpm install"));
    const second = await other.learner.watch({ runs: talk.runs }, never);
    expect(second).toMatchObject({ code: "proposed", proposal: { version: "1.1.0", line: YARN } });
    expect(made(second).change).toBe(YARN);
    const [kept, ...more] = await candidatesOf(second);
    expect(more).toEqual([]);
    expect(kept?.candidate.candidate_sha256).toBe(second.proposal?.sha256);
  });

  it("changes a rule that is in use, and the way back is the version of now", async () => {
    const { learned } = await taught("in-use");
    const { artifact_id = "", sha256 = "" } = learned.proposal ?? {};
    at = { ...at, kernel: await promoted(at, artifact_id, sha256) };
    // The person wants something else, in another conversation.
    const talk = new Talk(at, "in-use");
    await talk.say(INSTALL, runs("pnpm install")());
    await talk.say("Όχι pnpm, βάλε yarn αντί για pnpm.", runs("yarn install")());
    const other = learnerFor(at, "in-use", habit(YARN, "yarn install", "pnpm install"));
    const second = await other.learner.watch({ runs: talk.runs }, never);
    expect(second).toMatchObject({ code: "proposed", proposal: { artifact_id, line: YARN } });
    expect(made(second).change).toBe(YARN);
    const [kept] = await candidatesOf(second);
    expect(kept).toMatchObject({
      candidate: {
        ...{ mode: "repair_optimize", baseline_sha256: sha256 },
        // One line went and one came, in the text and in the list of lessons. Nothing new is asked for.
        summary: { asks_for: [], files: ["RULE.md", "lessons.json"] },
      },
      contract: { undo: [{ action: expect.stringContaining("store.rollback") }] },
    });
  });
});

describe("two lessons in one skill", () => {
  it("get their turn one after the other, and the refused one does not come along", async () => {
    const [wrong, right] = ["git log --oneline -10", "git log -5"];
    const line = `Χρησιμοποίησε \`${right}\`, όχι \`${wrong}\`.`;
    const skills = memoryProgram(at.home);
    const taughtIn = async (project: string): Promise<Learned> => {
      const talk = new Talk(at, project);
      await talk.say("Γράψε ένα commit message για τις αλλαγές.", runs(wrong)());
      await talk.say(`Όχι \`${wrong}\`, βάλε \`${right}\`.`, runs(right)());
      const { learner } = learnerFor(at, project, habit(line, right, wrong), { skills });
      return learner.watch({ runs: talk.runs }, never);
    };
    try {
      const [one, other] = [await taughtIn("one"), await taughtIn("other")];
      expect([one.code, other.code]).toEqual(["proposed", "proposed"]);
      expect(other.proposal?.artifact_id).toBe(one.proposal?.artifact_id);
      const { candidate_id } = made(one);
      expect(about(other)).toBeUndefined();
      await reject(candidate_id);
      // One part has one trial a day (plan §10.6), unless the owner says something else.
      expect(about(other)).toMatchObject({ proposed: false, code: "rests" });
      const limits = join(at.home, "config", "limits.json");
      await writeFile(limits, JSON.stringify({ trials: { cooldown_hours: 0 } }), { mode: 0o600 });
      const next = made(other).candidate_id;
      const kept = (await candidatesOf(other)).find(
        ({ candidate }) => candidate.candidate_id === next,
      );
      expect(kept?.contract.expected_fixes).toMatchObject([
        { task_id: other.proposal?.test.test_id },
      ]);
      const versions = await versionsOf(at, one.proposal?.artifact_id ?? "");
      const text = versions.find(
        ({ manifest }) => manifest.sha256 === kept?.candidate.candidate_sha256,
      )?.texts["SKILL.md"];
      expect(text).toContain(`- Στο project \`other\`: ${line}`);
      expect(text).not.toContain("`one`");
    } finally {
      await skills.close();
    }
  });
});

describe("the steps of a hard task", () => {
  const able = { model: "local/able", model_version: "rev-1", model_quantization: "Q4" };
  const learnedBy = async (project: string, setup?: Record<string, string | null>) => {
    const talk = new Talk(at, project);
    const more = setup === undefined ? {} : { setup };
    await talk.say("Χτίσε το project.", HARD, { shop: hardShop(), ...more });
    const { learner } = learnerFor(at, project, { ...HARD_HABIT, shop: hardShop });
    const learned = await learner.watch({ runs: talk.runs }, never);
    expect(learned).toMatchObject({ code: "proposed", way: "experience" });
    return learned;
  };
  const refusedFor = async (learned: Learned, why: string) => {
    expect(about(learned)).toMatchObject({ proposed: false, code: "level" });
    expect(about(learned)?.reason).toContain(why);
    expect(await candidatesOf(learned)).toEqual([]);
  };

  it("are no proposal while nobody knows exactly which model chose them", async () => {
    await refusedFor(await learnedBy("hard-unknown"), "δεν είναι γνωστό ποιο ακριβώς μοντέλο");
  });

  it("need the level of exactly this model, and carry its name", async () => {
    const learned = await learnedBy("hard-known", able);
    await refusedFor(learned, "Το μοντέλο δεν επιτρέπεται");
    // Real runs in this kernel, of which the model has done all small exercises right.
    measure("Model('local', 'able', 'rev-1', 'Q4')");
    made(learned);
    const [kept] = await candidatesOf(learned);
    expect(kept).toMatchObject({
      candidate: { artifact_type: "skill", organ_kind: "skill_hook" },
      authors: [{ provider_id: "local", model_id: "able", version: "rev-1", quantization: "Q4" }],
    });
    // With other weights it is another model.
    await refusedFor(
      await learnedBy("hard-other", { ...able, model_quantization: "Q8" }),
      "Το μοντέλο δεν επιτρέπεται",
    );
  });
});

/** The examination of a model as the tests of the engine write it: 36 runs and the receipt about them. */
function measure(model: string): void {
  const code = `
from pathlib import Path
from harness_evolve.propose import Model
from harness_protocol.client import KernelClient
from tests.harness_evolve.propose.propose_support import measured_in
home = Path(${JSON.stringify(at.home)})
with KernelClient.connect(home, "system") as system:
    measured_in(system, home, ${model}, "able", (12, 12, 0))
`;
  const done = spawnSync(join(ROOT, ".venv/bin/python"), ["-c", code], {
    ...{ cwd: join(ROOT, "python"), encoding: "utf8", timeout: 100_000 },
  });
  if (done.status !== 0) throw new Error(done.stderr);
}

describe("the switch of the owner", () => {
  it("stops the proposal of what a person said while learning.corrections is off", async () => {
    const { learned } = await taught("switched-off");
    await letIt(false, "learning.corrections");
    expect(about(learned)).toMatchObject({ proposed: false, code: "learning_off" });
    expect(about(learned)?.reason).toBe(
      "το learning.corrections είναι κλειστό, οπότε δεν προτείνεται τίποτα",
    );
    await letIt(true, "learning.corrections");
    expect(await candidatesOf(learned)).toEqual([]);
    made(learned);
  });
});
