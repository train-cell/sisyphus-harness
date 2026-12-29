import { describe, expect, it } from "vitest";
import { chooseRoute } from "../../src/routes/choose.ts";
import { defaultRules, type RouterRules } from "../../src/routes/rules.ts";
import { shadowOf } from "../../src/routes/shadow.ts";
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
