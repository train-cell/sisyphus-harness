/** `bench model` when it does not come to its end, and what it asks before: no yes, no money left, a server that breaks, another model behind the name. */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelLevel } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  type Kind,
  kernelsDraw,
  liar,
  type Student,
  strong,
  student,
  type Task,
  tasksOf,
} from "./support/student.ts";
import type { Around } from "./support/terminal.ts";
import { Workshop } from "./support/workshop.ts";

const SEED = "c4".repeat(32);
const PRICE = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1, as_of: "2026-12-01" },
};
/** Only a net under a measurement that hangs: on a busy computer its real runs take minutes. */
const HANGS = 900_000;
let tasks: readonly Task[];
let shop: Workshop;
let temporary: string;
/** Of the seed. The other folder has to be empty after each test. */
let place: string;
let model: Student;

beforeAll(async () => {
  tasks = tasksOf(SEED);
  place = mkdtempSync(join(tmpdir(), "t-"));
  kernelsDraw(place, SEED);
  shop = await Workshop.open();
  temporary = mkdtempSync(join(tmpdir(), "t-"));
});
afterEach(async () => {
  await model.close();
  shop.limits({});
  // Whatever happened: no project of an exercise is left, and nobody has a result of it.
  expect(readdirSync(temporary)).toEqual([]);
});
afterAll(async () => {
  for (const folder of [place, temporary]) rmSync(folder, { recursive: true, force: true });
  await shop.close();
});

async function play(kind: Kind, more: object = {}, id = "tiny:1b"): Promise<void> {
  model = await student(tasks, kind, id);
  const settings = { id, context_window: 128_000, ...more };
  const provider = {
    ...{ id: "here", dialect: "openai", base_url: `${model.url}/v1`, models: [settings] },
  };
  shop.models({ default: `here/${id}`, providers: [provider] });
}

const bench = (words: string[], around: Around = {}) =>
  shop.cli(["bench", "model", `here/${model.id}`, "--now", ...words], {
    ...around,
    cwd: temporary,
    env: { ...shop.env, TMPDIR: temporary, PATH: process.env.PATH },
  });

const levelNow = (): Promise<ModelLevel> =>
  shop.at.system.call("ability.level", {
    ...{ provider_id: "here", model_id: model.id },
    ...{ version: model.digest, quantization: "Q4_K_M" },
  });

describe("before the first question", () => {
  it("shows the most that it can cost, and sends nothing without a yes", async () => {
    await play(strong, { price: PRICE });
    const said = await bench([]);
    expect(said.exit).toBe(3);
    // A token that goes into the cache costs a quarter more than any other one at this price.
    // How many of them are measured at once depends on the room that this computer has.
    expect(said.err).toMatch(/At most \$23\.(?:30|40|60), by the price of 2026-12-01/);
    expect(said.err).toContain("--yes");
    const smaller = await bench(["--max-cost", "0.25"]);
    expect(smaller.err).toContain("At most $0.25");
    const no = await bench([], { isTerminal: true, replies: [["Begin?", "n"]] });
    expect([no.exit, no.screen.includes("nothing was sent")]).toEqual([3, true]);
    expect(model.answers).toBe(0);
    expect(await levelNow()).toMatchObject({ level: 0, reason: "not_measured" });
  });

  it("refuses a limit of money for a model whose price nobody has said", async () => {
    await play(strong);
    const said = await bench(["--max-cost", "1", "--yes"]);
    expect([said.exit, said.err.includes("config/models.json")]).toEqual([2, true]);
    expect((await bench(["--max-cost", "much"])).exit).toBe(2);
    expect(model.answers).toBe(0);
  });
});

/** It has begun, so it counts as the newest one, and a model without a result has no level. */
const UNFINISHED = { level: 0, reason: "unfinished", newest: null };

describe("a measurement that breaks off has no result", () => {
  it("when the owner has not allowed any money for a day", { timeout: HANGS }, async () => {
    await play(strong, { price: PRICE });
    const said = await bench(["--max-cost", "0.5", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain(
      "config/limits.json stopped the measurement: today: no money is left",
    );
    expect(model.answers).toBe(0);
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the money is used up", { timeout: HANGS }, async () => {
    await play(strong, { price: PRICE });
    shop.limits({ day: { max_cost_usd: 1 } });
    // Each answer costs 520 tokens, and the next one has to fit with all that it may write. So some exercises come to their end.
    const said = await bench(["--max-cost", "0.1", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("money that you have allowed is used up");
    expect(model.answers).toBeGreaterThan(3);
    expect(model.answers * 520).toBeLessThan(0.1 * 1_000_000);
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });

  it("when nobody can say how much of the money is left", { timeout: HANGS }, async () => {
    await play(strong, { price: PRICE });
    shop.limits({ day: { max_cost_usd: 1 } });
    model.tellsCache = false;
    const said = await bench(["--max-cost", "0.5", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("Without --max-cost each exercise still has its own limit");
    expect(model.answers).toBe(1);
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the server breaks", { timeout: HANGS }, async () => {
    await play(strong);
    model.breaksAt = 6;
    const said = await bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("provider_refused");
    expect(said.err).toContain("not the doing of the model");
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });

  it("when another model answers to the name at the end", { timeout: HANGS }, async () => {
    await play(liar, {}, "changes:1b");
    const before = model.digest;
    model.onAnswer = (count) => {
      if (count === 5) model.digest = "b".repeat(64);
    };
    const said = await bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("another version");
    // Nobody has ever measured the other one. The one that was there at the beginning has a measurement without an end.
    expect(await levelNow()).toMatchObject({ level: 0, reason: "not_measured" });
    model.digest = before;
    expect(await levelNow()).toMatchObject(UNFINISHED);
    // It is the newest one also for the lists of a person, and only another measurement ends that.
    expect((await shop.cli(["models"])).out).toContain("without a result");
    model.onAnswer = () => undefined;
    const whole = await bench([]);
    expect(whole.exit).toBe(0);
    // What it has shown before it broke off is not forgotten either.
    expect(whole.out).toMatch(/of 2 measurements in 30\s+days, 1 of them broken off/);
    const now = await levelNow();
    expect(now).toMatchObject({ level: 0, reason: "measured" });
    const small = ({ task_family }: { task_family: string }) => task_family === "small_change";
    const alone = now.newest?.receipt.results.find(small)?.attempts ?? 0;
    expect(alone).toBeGreaterThan(0);
    expect(now.evidence?.exercises.find(small)?.attempts).toBeGreaterThan(alone);
  });

  it("when another model was there for a while in the middle", { timeout: HANGS }, async () => {
    await play(liar);
    const before = model.digest;
    model.onAnswer = (count) => {
      if (count === 5) model.digest = "b".repeat(64);
      // Nobody asks it so many times when it is known that it is another one.
      if (count === 9) model.digest = before;
    };
    const said = await bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("another version");
    model.digest = before;
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the person stops it", { timeout: HANGS }, async () => {
    await play(strong);
    const stop = new AbortController();
    model.onAnswer = (count) => {
      if (count === 4) stop.abort();
    };
    const said = await bench([], { interrupted: stop.signal });
    expect(said.exit).toBe(130);
    const { runs } = await shop.at.system.call("run.list", {});
    expect(runs.filter(({ state }) => ["running", "verifying"].includes(state))).toEqual([]);
    expect(await levelNow()).toMatchObject(UNFINISHED);
  });
});

describe("a trial of another way to write an edit", () => {
  it("counts nowhere, so its end takes nothing with it", { timeout: HANGS }, async () => {
    const breaksInTrial: Kind = (task, turn, tools) => {
      if (!tools.includes("old is exact text of the file")) return liar(task, turn, tools);
      // From here on the server answers nothing.
      model.breaksAt = 0;
      return { calls: [{ name: "read", args: { path: "README.md" } }] };
    };
    await play(breaksInTrial, {}, "trial:1b");
    const said = await bench([]);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("exact edits with the format replace: not known");
    expect(said.err).toContain("not the doing of the model");
    expect(said.err).not.toContain("the format patch");
    expect(await levelNow()).toMatchObject({ level: 0, reason: "measured" });
  });
});

describe("what is known of a model afterwards", () => {
  it("stands in the list of models and in the doctor", { timeout: HANGS }, async () => {
    mkdirSync(temporary, { recursive: true });
    await play(liar, {}, "λίγο:1b");
    expect((await shop.cli(["models"])).out).toContain("not measured");
    const done = await bench([]);
    expect(done.exit).toBe(0);
    expect(done.out).toContain("level 0");
    expect(done.out).toContain("Small changes of the harness");
    const { levels } = (await shop.cli(["models", "--json"])).json() as {
      levels: Record<string, ModelLevel>;
    };
    expect(levels["here/λίγο:1b"]).toMatchObject({ level: 0, reason: "measured" });
    expect((await shop.cli(["models"])).out).toContain("level 0");
    const { checks } = (await shop.cli(["doctor", "--json"])).json() as {
      checks: { id: string; says: string }[];
    };
    expect(checks.find(({ id }) => id === "ability")?.says).toContain("may not change the harness");
    model.digest = "c".repeat(64);
    expect((await shop.cli(["models"])).out).toContain("measured no more");

    // The profile that it proposes is kept, and it stays a proposal.
    const { items } = await shop.at.system.call("profiles.list", {});
    expect(items.map(({ model_id }) => model_id)).toContain("λίγο:1b");
    expect(items.every(({ status }) => status === "unverified")).toBe(true);
  });
});

describe("a server that has much to do", () => {
  it("does not lose its measurement when it is silent for a moment", {
    timeout: HANGS,
  }, async () => {
    await play(liar, {}, "busy:1b");
    model.onAnswer = (count) => {
      if (count === 5) model.silentFor = 3;
    };
    const said = await bench([]);
    expect([said.exit, model.silentFor]).toEqual([0, 0]);
    expect(await levelNow()).toMatchObject({ level: 0, reason: "measured" });
    model.digest = "d".repeat(64);
    expect(await levelNow()).toMatchObject({ reason: "another_version" });
  });
});
