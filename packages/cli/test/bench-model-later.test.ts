/** What a measurement leaves behind, one with a server that is busy, and the trial of another way to write an edit (plan J2). */
import type { ModelLevel } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Exams, HANGS } from "./support/exams.ts";
import { type Kind, liar } from "./support/student.ts";

const SEED = "c4".repeat(32);
let exams: Exams;

beforeAll(async () => {
  exams = await Exams.open(SEED);
});
afterEach(async () => {
  // Whatever happened: no project of an exercise is left, and nobody has a result of it.
  expect(await exams.endOfTest()).toEqual([]);
});
afterAll(() => exams.close());

describe("a trial of another way to write an edit", () => {
  it("counts nowhere, so its end takes nothing with it", { timeout: HANGS }, async () => {
    const breaksInTrial: Kind = (task, turn, tools) => {
      if (!tools.includes("old is exact text of the file")) return liar(task, turn, tools);
      // From here on the server answers nothing.
      exams.model.breaksAt = 0;
      return { calls: [{ name: "read", args: { path: "README.md" } }] };
    };
    await exams.play(breaksInTrial, "trial:1b");
    const said = await exams.bench([]);
    expect(said.exit, said.err).toBe(0);
    expect(said.err).toContain("exact edits with the format replace: not known");
    expect(said.err).toContain("not the doing of the model");
    expect(said.err).not.toContain("the format patch");
    expect(await exams.levelNow()).toMatchObject({ level: 0, reason: "measured" });
  });
});

describe("what is known of a model afterwards", () => {
  it("stands in the list of models and in the doctor", { timeout: HANGS }, async () => {
    await exams.play(liar, "λίγο:1b");
    expect((await exams.shop.cli(["models"])).out).toContain("not measured");
    const done = await exams.bench([]);
    expect(done.exit).toBe(0);
    expect(done.out).toContain("level 0");
    expect(done.out).toContain("Small changes of the harness");
    const { levels } = (await exams.shop.cli(["models", "--json"])).json() as {
      levels: Record<string, ModelLevel>;
    };
    expect(levels["here/λίγο:1b"]).toMatchObject({ level: 0, reason: "measured" });
    expect((await exams.shop.cli(["models"])).out).toContain("level 0");
    const { checks } = (await exams.shop.cli(["doctor", "--json"])).json() as {
      checks: { id: string; says: string }[];
    };
    expect(checks.find(({ id }) => id === "ability")?.says).toContain("may not change the harness");
    exams.model.digest = "c".repeat(64);
    expect((await exams.shop.cli(["models"])).out).toContain("measured no more");

    // The profile that it proposes is kept, and it stays a proposal.
    const { items } = await exams.shop.at.system.call("profiles.list", {});
    expect(items.map(({ model_id }) => model_id)).toContain("λίγο:1b");
    expect(items.every(({ status }) => status === "unverified")).toBe(true);
  });
});

describe("a server that has much to do", () => {
  it("does not lose its measurement when it is silent for a moment", {
    timeout: HANGS,
  }, async () => {
    await exams.play(liar, "busy:1b");
    exams.model.onAnswer = (count) => {
      if (count === 5) exams.model.silentFor = 3;
    };
    const said = await exams.bench([]);
    expect([said.exit, exams.model.silentFor]).toEqual([0, 0]);
    expect(await exams.levelNow()).toMatchObject({ level: 0, reason: "measured" });
    exams.model.digest = "d".repeat(64);
    expect(await exams.levelNow()).toMatchObject({ reason: "another_version" });
  });
});
