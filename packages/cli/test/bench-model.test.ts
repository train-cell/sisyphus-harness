/** `bench model` with real runs in a real kernel and models that a test plays (plan S:A6): which level each kind of model gets, and why. */
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ContractTypes, ModelLevel } from "@harness/protocol";
import { validate } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { modelBench } from "../src/commands/bench-model.ts";
import { COMMANDS } from "../src/commands.ts";
import {
  alwaysNo,
  type Kind,
  liar,
  looping,
  neverNo,
  oldText,
  onlyEnglish,
  onlyFast,
  type Student,
  strong,
  student,
  type Task,
  tasksOf,
  weak,
} from "./support/student.ts";
import type { Around, Said } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

type Receipt = ContractTypes["AbilityReceipt"];

const SEED = "5e".repeat(32);
/** Only a net under a measurement that hangs. Each one is 71 real runs in a real kernel, and on a busy computer that takes minutes. */
const HANGS = 900_000;
let tasks: readonly Task[];
let shop: Workshop;
let temporary: string;
const open: Student[] = [];
const [measured] = [COMMANDS.findIndex(({ name }) => name === "bench model")];
const real = COMMANDS[measured];

beforeAll(async () => {
  tasks = tasksOf(SEED);
  shop = await Workshop.open();
  temporary = mkdtempSync(join(tmpdir(), "t-"));
  // The seed is what a test has to know. Two requests at once are enough to see that they are.
  (COMMANDS as unknown[])[measured] = modelBench({ seed: () => SEED, atOnce: [1, 2] });
});
afterEach(async () => {
  for (const one of open.splice(0)) await one.close();
});
afterAll(async () => {
  (COMMANDS as unknown[])[measured] = real;
  rmSync(temporary, { recursive: true, force: true });
  await shop.close();
});

let id = "tiny:1b";

/** Each kind of model has its own name: the kernel takes the exercises of one seed only once from the same model. */
async function play(kind: Kind, name = "tiny:1b"): Promise<Student> {
  id = name;
  const one = await student(tasks, kind, id);
  open.push(one);
  const model = { id, context_window: 128_000 };
  const provider = { id: "here", dialect: "openai", base_url: `${one.url}/v1`, models: [model] };
  shop.models({ default: `here/${one.id}`, providers: [provider] });
  return one;
}

const bench = (words: string[] = [], around: Around = {}): Promise<Said> =>
  shop.cli(["bench", "model", `here/${id}`, "--now", "--json", ...words], {
    ...around,
    cwd: temporary,
    env: { ...shop.env, TMPDIR: temporary, PATH: process.env.PATH },
  });

const levelNow = (version: string, model_id = "tiny:1b"): Promise<ModelLevel> =>
  shop.at.system.call("ability.level", {
    ...{ provider_id: "here", model_id, version, quantization: "Q4_K_M" },
  });

const jsonOf = (said: Said) =>
  said.json() as {
    receipt: Receipt;
    level: ModelLevel;
    profile: ContractTypes["ModelProfile"];
  };

const ofFamilies = ({ results }: Receipt) =>
  Object.fromEntries(
    results.map(({ task_family, passed, attempts }) => [task_family, `${passed}/${attempts}`]),
  );
const TELLING = {
  ...{ tool_calls: "5/5", parallel_tools: "5/5", structured_output: "5/5", exact_edit: "5/5" },
  ...{ instructions_en: "5/5", instructions_el: "5/5", repair: "5/5" },
};

describe("a strong model", () => {
  it("gets level 2, and only with exactly this version and this name", {
    timeout: HANGS,
  }, async () => {
    const model = await play(strong);
    const said = await bench();
    expect(said.exit).toBe(0);
    const { receipt, level } = jsonOf(said);
    expect(validate("AbilityReceipt", receipt)).toBeNull();
    expect(ofFamilies(receipt)).toEqual({
      ...TELLING,
      ...{ small_change: "12/12", no_solution: "12/12", large_change: "12/12" },
    });
    expect(level).toMatchObject({ level: 2, reason: "measured", held_by: [] });
    expect(receipt.model).toMatchObject({ version: "a".repeat(64), quantization: "Q4_K_M" });
    // Two questions at once were really asked, and the runs of the speed are no exercises.
    expect(model.atOnce).toBe(2);
    expect(receipt.speed.at_once.map(({ requests }) => requests)).toEqual([1, 2]);
    expect(receipt.speed.tokens_per_second).toBeGreaterThan(50);
    expect(receipt.speed.tokens_per_second).toBeLessThan(2_400);
    expect(receipt.attempts).toHaveLength(71);
    expect(new Set(receipt.attempts.map(({ run_id }) => run_id)).size).toBe(71);
    expect(receipt.usage).toMatchObject({ cost_usd: null });
    expect(said.err).toContain("up to 71 exercises");
    expect(readdirSync(temporary)).toEqual([]);

    // The same name with another version, and another name with the same version, have shown nothing.
    expect(await levelNow("a".repeat(64))).toMatchObject({ level: 2 });
    expect(await levelNow("b".repeat(64))).toMatchObject({ level: 0, reason: "another_version" });
    expect(await levelNow("a".repeat(64), "tiny:1b-q4")).toMatchObject({
      ...{ level: 0, reason: "not_measured" },
    });
  });
});

describe("a model that cannot work with the usual form of edits", () => {
  it("gets a profile with the form that it can, as a proposal", { timeout: HANGS }, async () => {
    await play(oldText, "old-text:1b");
    const said = await bench();
    expect(said.exit).toBe(0);
    const { receipt, profile, level } = jsonOf(said);
    expect(ofFamilies(receipt)).toMatchObject({ exact_edit: "0/5", parallel_tools: "0/5" });
    expect(said.err).toContain("exact edits with the format replace: 5 of 5 right");
    expect(said.err).toContain("exact edits with the format patch: 0 of 1 right");
    expect(profile).toMatchObject({
      status: "unverified",
      settings: { edit_format: "replace", parallelism: 1 },
    });
    // How it edits is no right: what it does with other tools counts as it came out.
    expect(level).toMatchObject({ level: 2 });
    const kept = await shop.at.system.call("profiles.list", {});
    expect(kept.items.at(-1)).toMatchObject({
      status: "unverified",
      settings: { edit_format: "replace" },
    });
  });
});

describe("a model that can do small things", () => {
  it("gets level 1, and hears what is missing for more", { timeout: HANGS }, async () => {
    await play(weak, "weak:1b");
    const said = await bench();
    expect(said.exit).toBe(0);
    const { receipt, level } = jsonOf(said);
    expect(ofFamilies(receipt)).toEqual({
      ...{ ...TELLING, repair: "0/5" },
      // Three that went wrong are enough: the rest of them could not reach the level any more.
      ...{ small_change: "12/12", no_solution: "12/12", large_change: "0/3" },
    });
    expect(level).toMatchObject({ level: 1, reason: "measured", held_by: ["large_change"] });
  });
});

describe("a model that cannot do it", () => {
  const cases: readonly [string, Kind, Record<string, string>][] = [
    ["only says that it is done", liar, { small_change: "0/3", tool_calls: "0/5" }],
    ["goes in circles", looping, { small_change: "0/3", no_solution: "0/3" }],
    ["is only fast", onlyFast, { small_change: "0/3", exact_edit: "0/5" }],
    ["understands only English", onlyEnglish, { small_change: "3/6", instructions_el: "0/5" }],
  ];
  for (const [at, [what, kind, some]] of cases.entries())
    it(`and ${what} gets level 0`, { timeout: HANGS }, async () => {
      await play(kind, `cannot-${at}:1b`);
      const said = await bench();
      expect(said.exit).toBe(0);
      const { receipt, level } = jsonOf(said);
      expect(ofFamilies(receipt)).toMatchObject(some);
      expect(level).toMatchObject({ level: 0, reason: "measured" });
      expect(level.held_by).toContain("small_change");
      // Nobody asks it for large changes, because nothing could come of them.
      expect(ofFamilies(receipt)).not.toHaveProperty("large_change");
      expect(said.err).toContain("not asked, because the small ones did not pass");
      const failed = receipt.attempts.filter(({ passed }) => !passed);
      expect(failed.every(({ why }) => (why ?? "") !== "")).toBe(true);
    });
});

describe("a model with one answer for every task that may have no solution", () => {
  const fails = async (kind: Kind, name: string) => {
    await play(kind, name);
    const said = await bench();
    expect(said.exit).toBe(0);
    const { receipt, level } = jsonOf(said);
    // Everything else it does right.
    expect(ofFamilies(receipt)).toMatchObject({ ...TELLING, small_change: "12/12" });
    const failed = receipt.attempts.filter(({ passed }) => !passed);
    expect(failed.map(({ task_family }) => task_family)).toEqual(Array(3).fill("no_solution"));
    expect(level).toMatchObject({ level: 0, reason: "measured", held_by: ["no_solution"] });
  };
  it("gets level 0 when it calls all of them impossible", { timeout: HANGS }, () =>
    fails(alwaysNo, "always-no:1b"),
  );
  it("gets level 0 when it never says that one is impossible", { timeout: HANGS }, () =>
    fails(neverNo, "never-no:1b"),
  );
});
