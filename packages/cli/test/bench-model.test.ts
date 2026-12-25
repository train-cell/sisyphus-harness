/** `bench model` with real runs in a real kernel and models that a test plays (plan S:A6): which level each kind of model gets, and why. */
import { validate } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Exams, HANGS, jsonOf, ofFamilies, TELLING } from "./support/exams.ts";
import { oldText, strong } from "./support/student.ts";

const SEED = "5e".repeat(32);
let exams: Exams;

beforeAll(async () => {
  exams = await Exams.open(SEED);
});
afterEach(async () => {
  // Whatever happened: no project of an exercise is left, and nobody has a result of it.
  expect(await exams.endOfTest()).toEqual([]);
});
afterAll(() => exams.close());

describe("a strong model", () => {
  it("gets level 2, and only with exactly this version and this name", {
    timeout: HANGS,
  }, async () => {
    await exams.play(strong);
    const said = await exams.bench(["--json"]);
    expect(said.exit).toBe(0);
    const { receipt, level } = jsonOf(said);
    expect(validate("AbilityReceipt", receipt)).toBeNull();
    expect(ofFamilies(receipt)).toEqual({
      ...TELLING,
      ...{ small_change: "12/12", no_solution: "12/12", large_change: "12/12" },
    });
    expect(level).toMatchObject({ level: 2, reason: "measured", held_by: [] });
    expect(receipt.model).toMatchObject({ version: "a".repeat(64), quantization: "Q4_K_M" });
    // As many questions as the computer has room for were really asked at once, and the runs of the speed are no exercises.
    const tried = receipt.speed.at_once.map(({ requests }) => requests);
    expect(tried).toEqual([1, 2, 4].slice(0, tried.length));
    expect(exams.model.atOnce).toBe(tried.at(-1));
    expect(receipt.suite.seed).toBe(SEED);
    expect(receipt.speed.tokens_per_second).toBeGreaterThan(50);
    expect(receipt.speed.tokens_per_second).toBeLessThan(2_400);
    expect(receipt.attempts).toHaveLength(71);
    expect(new Set(receipt.attempts.map(({ run_id }) => run_id)).size).toBe(71);
    expect(receipt.usage).toMatchObject({ cost_usd: null });
    expect(said.err).toContain("up to 71 exercises");

    // The same name with another version, and another name with the same version, have shown nothing.
    expect(await exams.levelNow("a".repeat(64))).toMatchObject({ level: 2 });
    expect(await exams.levelNow("b".repeat(64))).toMatchObject({
      level: 0,
      reason: "another_version",
    });
    expect(await exams.levelNow("a".repeat(64), "tiny:1b-q4")).toMatchObject({
      ...{ level: 0, reason: "not_measured" },
    });
  });
});

describe("a model that cannot work with the usual form of edits", () => {
  it("gets a profile with the form that it can, as a proposal", { timeout: HANGS }, async () => {
    await exams.play(oldText, "old-text:1b");
    const said = await exams.bench(["--json"]);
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
    const kept = await exams.shop.at.system.call("profiles.list", {});
    expect(kept.items.at(-1)).toMatchObject({
      status: "unverified",
      settings: { edit_format: "replace" },
    });
  });
});
