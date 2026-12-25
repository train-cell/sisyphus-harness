/** Models that can do small things, and models with one answer for everything (plan S:A6), with real runs in a real kernel. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Exams, HANGS, jsonOf, ofFamilies, TELLING } from "./support/exams.ts";
import { alwaysNo, type Kind, neverNo, weak } from "./support/student.ts";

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

describe("a model that can do small things", () => {
  it("gets level 1, and hears what is missing for more", { timeout: HANGS }, async () => {
    await exams.play(weak, "weak:1b");
    const said = await exams.bench(["--json"]);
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

describe("a model with one answer for every task that may have no solution", () => {
  const fails = async (kind: Kind, name: string) => {
    await exams.play(kind, name);
    const said = await exams.bench(["--json"]);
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
