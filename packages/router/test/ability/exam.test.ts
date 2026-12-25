/** The careful end of a result, what a measurement can cost at most, and what follows from it for the profile of a model. */
import { describe, expect, it } from "vitest";
import {
  type AbilityFamily,
  type AbilityResult,
  lowerBound,
  type ModelFacts,
  mostCost,
  mostReserved,
  otherFormats,
  proposedProfile,
} from "../../src/index.ts";

const resultOf = (task_family: AbilityFamily, passed: number, attempts: number): AbilityResult => ({
  ...{ task_family, passed, attempts, lower_bound: lowerBound(passed, attempts) },
});

describe("the careful end of the range", () => {
  it("is the one of Wilson, also at its edges", () => {
    // The same numbers stand in crates/harness-ledger/tests/ability.rs and in python/tests/harness_eval/ability.
    expect(lowerBound(0, 0)).toBe(0);
    expect(lowerBound(0, 8)).toBe(0);
    expect(lowerBound(5, 5)).toBeCloseTo(0.5655, 4);
    expect(lowerBound(7, 8)).toBeCloseTo(0.5291, 4);
    expect(lowerBound(6, 8)).toBeCloseTo(0.4093, 4);
    expect(lowerBound(10, 12)).toBeCloseTo(0.552, 4);
    expect(lowerBound(9, 12)).toBeCloseTo(0.4677, 4);
  });
});

describe("the most that it can cost", () => {
  it("is the dearest price for every token", () => {
    const price = {
      inputPerMtok: 3,
      cachedInputPerMtok: 0.3,
      outputPerMtok: 15,
      asOf: "2026-12-01",
    };
    expect(mostCost(2_000_000, price)).toBe(30);
    expect(mostCost(1_000_000, { ...price, cacheWritePerMtok: 18.75 })).toBe(18.75);
    // Nobody has said what it costs to write into the cache, and the kernel counts it twice too.
    expect(mostCost(1_000_000, { ...price, outputPerMtok: 4 })).toBe(6);
  });

  it("leaves a run enough money to reserve by the letters of what goes in", () => {
    const price = {
      inputPerMtok: 3,
      cachedInputPerMtok: 0.3,
      outputPerMtok: 15,
      asOf: "2026-12-01",
    };
    // Three letters for a token, and each one may be written into a cache, which can cost twice as much.
    expect(mostReserved(1_000_000, price)).toBe(18);
    expect(mostReserved(1_000_000, { ...price, outputPerMtok: 30 })).toBe(30);
    expect(mostReserved(1_000_000, { ...price, cacheWritePerMtok: 18.75 })).toBe(56.25);
  });
});

describe("the proposed profile", () => {
  const facts: ModelFacts = {
    provider: "local",
    model_id: "a-model",
    family: "ollama",
    revision: "sha256:1",
    quantization: "Q4",
    context_window: 32_768,
    trained_window: null,
    version: "sha256:1",
    sent_to: null,
    unknown: [],
  };
  const now = "2026-12-23T10:00:00.000Z";

  it("is the careful one, and unverified, when the exercises give no reason for another", () => {
    const good = resultOf("exact_edit", 5, 5);
    expect(otherFormats("anchored", good)).toEqual([]);
    const profile = proposedProfile(facts, [good, resultOf("parallel_tools", 1, 5)], [], now);
    expect(profile).toMatchObject({
      status: "unverified",
      model_id: "a-model",
      model_version: "sha256:1",
      settings: { edit_format: "anchored", code_mode: false },
    });
    expect(profile.settings.parallelism).toBeGreaterThan(1);
  });

  it("takes another edit format only when it was right every time", () => {
    const bad = resultOf("exact_edit", 3, 5);
    expect(otherFormats("anchored", bad)).toEqual(["replace", "patch"]);
    const trial = (format: "replace" | "patch", passed: number) => ({
      format,
      attempts: 5,
      passed,
    });
    const formatAfter = (...trials: ReturnType<typeof trial>[]) =>
      proposedProfile(facts, [bad], trials, now).settings.edit_format;
    expect(formatAfter(trial("replace", 4), trial("patch", 4))).toBe("anchored");
    expect(formatAfter(trial("replace", 4), trial("patch", 5))).toBe("patch");
    expect(formatAfter({ format: "patch", attempts: 0, passed: 0 })).toBe("anchored");
  });

  it("lets a model work with one tool after the other when it never made two calls together", () => {
    const never = resultOf("parallel_tools", 0, 5);
    expect(proposedProfile(facts, [never], [], now).settings.parallelism).toBe(1);
  });
});
