/** `bench model` when it does not come to its end, and what it asks before: no yes, no money left, a server that breaks, another model behind the name. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Exams, HANGS } from "./support/exams.ts";
import { liar, strong } from "./support/student.ts";

const SEED = "c4".repeat(32);
const PRICE = {
  ...{ input_per_mtok: 1, cached_input_per_mtok: 1, output_per_mtok: 1, as_of: "2026-12-01" },
};
let exams: Exams;

beforeAll(async () => {
  exams = await Exams.open(SEED);
});
afterEach(async () => {
  // Whatever happened: no project of an exercise is left, and nobody has a result of it.
  expect(await exams.endOfTest()).toEqual([]);
});
afterAll(() => exams.close());

describe("before the first question", () => {
  it("shows the most that it can cost, and sends nothing without a yes", async () => {
    await exams.play(strong, undefined, { price: PRICE });
    const said = await exams.bench([]);
    expect(said.exit).toBe(3);
    // A token that goes into the cache costs a quarter more than any other one at this price.
    // How many of them are measured at once depends on the room that this computer has.
    expect(said.err).toMatch(/At most \$23\.(?:30|40|60), by the price of 2026-12-01/);
    expect(said.err).toContain("--yes");
    const smaller = await exams.bench(["--max-cost", "0.25"]);
    expect(smaller.err).toContain("At most $0.25");
    const no = await exams.bench([], { isTerminal: true, replies: [["Begin?", "n"]] });
    expect([no.exit, no.screen.includes("nothing was sent")]).toEqual([3, true]);
    expect(exams.model.answers).toBe(0);
    expect(await exams.levelNow()).toMatchObject({ level: 0, reason: "not_measured" });
  });

  it("refuses a limit of money for a model whose price nobody has said", async () => {
    await exams.play(strong);
    const said = await exams.bench(["--max-cost", "1", "--yes"]);
    expect([said.exit, said.err.includes("config/models.json")]).toEqual([2, true]);
    expect((await exams.bench(["--max-cost", "much"])).exit).toBe(2);
    expect(exams.model.answers).toBe(0);
  });
});

/** It has begun, so it counts as the newest one, and a model without a result has no level. */
const UNFINISHED = { level: 0, reason: "unfinished", newest: null };

describe("a measurement that breaks off has no result", () => {
  it("when the owner has not allowed any money for a day", { timeout: HANGS }, async () => {
    await exams.play(strong, undefined, { price: PRICE });
    const said = await exams.bench(["--max-cost", "0.5", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain(
      "config/limits.json stopped the measurement: today: no money is left",
    );
    expect(exams.model.answers).toBe(0);
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the money is used up", { timeout: HANGS }, async () => {
    await exams.play(strong, undefined, { price: PRICE });
    exams.shop.limits({ day: { max_cost_usd: 1 } });
    // Each answer costs 520 tokens, and the next one has to fit with all that it may write. So some exercises come to their end.
    const said = await exams.bench(["--max-cost", "0.1", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("money that you have allowed is used up");
    expect(exams.model.answers).toBeGreaterThan(3);
    expect(exams.model.answers * 520).toBeLessThan(0.1 * 1_000_000);
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });

  it("when nobody can say how much of the money is left", { timeout: HANGS }, async () => {
    await exams.play(strong, undefined, { price: PRICE });
    exams.shop.limits({ day: { max_cost_usd: 1 } });
    exams.model.tellsCache = false;
    const said = await exams.bench(["--max-cost", "0.5", "--yes"]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("Without --max-cost each exercise still has its own limit");
    expect(exams.model.answers).toBe(1);
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the server breaks", { timeout: HANGS }, async () => {
    await exams.play(strong);
    exams.model.breaksAt = 6;
    const said = await exams.bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("provider_refused");
    expect(said.err).toContain("not the doing of the model");
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });

  it("when another model answers to the name at the end", { timeout: HANGS }, async () => {
    await exams.play(liar, "changes:1b");
    const before = exams.model.digest;
    exams.model.onAnswer = (count) => {
      if (count === 5) exams.model.digest = "b".repeat(64);
    };
    const said = await exams.bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("another version");
    // Nobody has ever measured the other one. The one that was there at the beginning has a measurement without an end.
    expect(await exams.levelNow()).toMatchObject({ level: 0, reason: "not_measured" });
    exams.model.digest = before;
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
    // It is the newest one also for the lists of a person, and only another measurement ends that.
    expect((await exams.shop.cli(["models"])).out).toContain("without a result");
    exams.model.onAnswer = () => undefined;
    const whole = await exams.bench([]);
    expect(whole.exit).toBe(0);
    // What it has shown before it broke off is not forgotten either.
    expect(whole.out).toMatch(/of 2 measurements in 30\s+days, 1 of them broken off/);
    const now = await exams.levelNow();
    expect(now).toMatchObject({ level: 0, reason: "measured" });
    const small = ({ task_family }: { task_family: string }) => task_family === "small_change";
    const alone = now.newest?.receipt.results.find(small)?.attempts ?? 0;
    expect(alone).toBeGreaterThan(0);
    expect(now.evidence?.exercises.find(small)?.attempts).toBeGreaterThan(alone);
  });

  it("when another model was there for a while in the middle", { timeout: HANGS }, async () => {
    await exams.play(liar);
    const before = exams.model.digest;
    exams.model.onAnswer = (count) => {
      if (count === 5) exams.model.digest = "b".repeat(64);
      // Nobody asks it so many times when it is known that it is another one.
      if (count === 9) exams.model.digest = before;
    };
    const said = await exams.bench([]);
    expect(said.exit).not.toBe(0);
    expect(said.err).toContain("another version");
    exams.model.digest = before;
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });

  it("when the person stops it", { timeout: HANGS }, async () => {
    await exams.play(strong);
    const stop = new AbortController();
    exams.model.onAnswer = (count) => {
      if (count === 4) stop.abort();
    };
    const said = await exams.bench([], { interrupted: stop.signal });
    expect(said.exit).toBe(130);
    const { runs } = await exams.shop.at.system.call("run.list", {});
    expect(runs.filter(({ state }) => ["running", "verifying"].includes(state))).toEqual([]);
    expect(await exams.levelNow()).toMatchObject(UNFINISHED);
  });
});
