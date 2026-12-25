/** Models that cannot do it (plan S:A6), with real runs in a real kernel: none of them gets a right by being fast or by saying that it is done. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Exams, HANGS, jsonOf, ofFamilies } from "./support/exams.ts";
import { type Kind, liar, looping, onlyEnglish, onlyFast } from "./support/student.ts";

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

describe("a model that cannot do it", () => {
  const cases: readonly [string, Kind, Record<string, string>][] = [
    ["only says that it is done", liar, { small_change: "0/3", tool_calls: "0/5" }],
    ["goes in circles", looping, { small_change: "0/3", no_solution: "0/3" }],
    ["is only fast", onlyFast, { small_change: "0/3", exact_edit: "0/5" }],
    ["understands only English", onlyEnglish, { small_change: "3/6", instructions_el: "0/5" }],
  ];
  for (const [at, [what, kind, some]] of cases.entries())
    it(`and ${what} gets level 0`, { timeout: HANGS }, async () => {
      await exams.play(kind, `cannot-${at}:1b`);
      const said = await exams.bench(["--json"]);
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
