import { describe, expect, it } from "vitest";
import { chooseRoute } from "../../src/routes/choose.ts";
import { defaultRules, type RouterRules } from "../../src/routes/rules.ts";
import {
  type Compared,
  sampleForTrial,
  shadowOf,
  shareInRealWork,
} from "../../src/routes/shadow.ts";
import { errand, local, remote } from "../support/routes.ts";

const [small, large] = [local("small"), remote("large")];
const outcomes = [small, large].map((route) => ({
  ...{ provider_id: route.providerId, model_id: route.modelId, model_revision: "1", policy: "" },
  ...{ task_class: "bug_fix", language: "el", project_type: "python", tries: 100 },
  ...(route === small
    ? { verified: 85, cost_usd: 0, wall_ms: 100_000 }
    : { verified: 99, cost_usd: 19.8, wall_ms: 900_000 }),
}));
const input = {
  ...{ routes: [small, large], usual: large.routeId, rules: defaultRules(), outcomes },
  policyOf: () => "",
};
const lower: RouterRules = {
  ...defaultRules(),
  version: "trial-1",
  rules: [{ id: "all", when: {}, floor: 0.7, why: "a trial of a lower floor" }],
};

describe("rules on trial", () => {
  it("say what they would have done, and the task goes its own way", () => {
    const real = chooseRoute(errand(), input);
    if (real.selected === null) throw new Error(real.reason);
    expect(real.selected.route.modelId).toBe("large");
    const look = shadowOf(errand(), input, real, lower);
    expect(look).toMatchObject({ version: "trial-1", routeId: small.routeId, agrees: false });
    expect(look.moreUsd).toBeCloseTo(-0.2, 9);
    expect(shadowOf(errand(), input, real, defaultRules())).toMatchObject({
      agrees: true,
      moreUsd: 0,
    });
  });
});

const runs: readonly Compared[] = Array.from({ length: 200 }, (_, at) => ({
  ...{ runId: `run-${at}`, taskClass: at % 4 === 0 ? "feature" : "bug_fix", agrees: at % 10 !== 0 },
}));

describe("the sample for a fair comparison", () => {
  it("has the disagreements and a random part of the rest, each with what it stands for", () => {
    const sample = sampleForTrial(runs, { differing: 10, agreeing: 30 }, "seed");
    expect(sample.filter(({ agrees }) => !agrees)).toHaveLength(10);
    expect(sample.filter(({ agrees }) => agrees)).toHaveLength(30);
    expect(sample.reduce((sum, { weight }) => sum + weight, 0)).toBeCloseTo(200, 9);
    expect(sampleForTrial([...runs].reverse(), { differing: 10, agreeing: 30 }, "seed")).toEqual(
      sample,
    );
    expect(sampleForTrial(runs, { differing: 10, agreeing: 30 }, "other")).not.toEqual(sample);
    expect(sampleForTrial([], { differing: 10, agreeing: 30 }, "seed")).toEqual([]);
  });

  it("is weighed back to the real work", () => {
    const one = (taskClass: string, weight: number, isDone: boolean) => ({
      ...{ runId: `${taskClass}-${weight}`, taskClass, agrees: true, weight, isDone },
    });
    const sample = [one("bug_fix", 9, true), one("bug_fix", 1, false), one("feature", 5, false)];
    expect(shareInRealWork(sample, { bug_fix: 1 })).toBeCloseTo(0.9, 9);
    expect(shareInRealWork(sample, { bug_fix: 3, feature: 1 })).toBeCloseTo(0.675, 9);
    // Half of the real work has nobody in the sample.
    expect(shareInRealWork(sample, { bug_fix: 1, review: 1 })).toBeNull();
    expect(shareInRealWork(sample, { review: 0 })).toBeNull();
  });
});
