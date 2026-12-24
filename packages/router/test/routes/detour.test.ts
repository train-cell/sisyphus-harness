import { FAILURE_CLASSES, MAX_IDENTICAL_FAILURES } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { chooseRoute, type RouteChoice } from "../../src/routes/choose.ts";
import { escalationFrom, fallbackFrom, relayText } from "../../src/routes/detour.ts";
import type { Errand, Route } from "../../src/routes/route.ts";
import { defaultRules, type RouterRules } from "../../src/routes/rules.ts";
import { errand, local, remote } from "../support/routes.ts";

const [small, large] = [local("small"), local("large")];
const [here, there] = [remote("one"), remote("two")];
const rules = defaultRules();
const more = (fallback: number, escalation: number): RouterRules => ({
  ...rules,
  fallback: { ...rules.fallback, most: fallback },
  escalation: { most: escalation },
});

function choice(routes: readonly Route[], usual: Route, work: Partial<Errand> = {}): RouteChoice {
  const found = chooseRoute(errand(work), {
    ...{ routes, usual: usual.routeId, rules, outcomes: [], policyOf: () => "" },
  });
  if (found.selected === null) throw new Error(found.reason);
  return found;
}
const TIMES = MAX_IDENTICAL_FAILURES;

describe("a provider that fails", () => {
  it("is left for the next one, and the person hears what happened and who goes on", () => {
    const detour = fallbackFrom(choice([here, there], here), "overloaded", [here.routeId], rules);
    expect(detour).toMatchObject({
      ...{ kind: "fallback", waitMs: 2_000 },
      notice: "cloud/one is overloaded. The work goes on with cloud/two",
    });
  });

  it("is left for every reason of the table, and for no other one", () => {
    for (const failure of FAILURE_CLASSES) {
      const { to } = fallbackFrom(choice([here, there], here), failure, [here.routeId], rules);
      expect([failure, to !== null]).toEqual([failure, rules.fallback.after.includes(failure)]);
    }
  });

  it("does not send away what was said to a model of this computer", () => {
    const start = choice([small, here], small);
    const detour = fallbackFrom(start, "connection", [small.routeId], rules);
    expect(detour).toEqual({ to: null, why: "no other model that you allow may do this work" });
    const both = choice([small, here, large], small);
    const other = fallbackFrom(both, "connection", [small.routeId], rules);
    expect(other.to?.route.modelId).toBe("large");
    // The other direction tells nobody anything new.
    const back = fallbackFrom(choice([small, here], here), "timeout", [here.routeId], rules);
    expect(back.to?.route.modelId).toBe("small");
  });

  it("does not begin a tour through all models", () => {
    const start = choice([small, large, here], small);
    const tried = [small.routeId, large.routeId];
    const over = { to: null, why: "this task has had as many models as the rules allow" };
    expect(fallbackFrom(start, "timeout", tried, rules)).toEqual(over);
    expect(fallbackFrom(start, "timeout", [small.routeId], more(0, 0))).toEqual(over);
  });

  it("stays when the person has named the model", () => {
    const named = choice([here, there], here, { named: { routeId: here.routeId } });
    const { to, ...rest } = fallbackFrom(named, "timeout", [here.routeId], rules);
    expect([to, rest]).toEqual([
      null,
      { why: "you have named this model, so no other one is asked" },
    ]);
  });
});

describe("a model that fails again and again", () => {
  it("gives its place to the next stronger one in the order of the owner", () => {
    const start = choice([small, large, here], small);
    const detour = escalationFrom(start, TIMES, [small.routeId], rules);
    expect(detour).toMatchObject({
      ...{ kind: "escalation", waitMs: 0 },
      notice: "here/small failed 3 times in the same way. here/large takes over",
    });
  });

  it("does not go to a weaker one", () => {
    const start = choice([small, large], large);
    expect(escalationFrom(start, TIMES, [large.routeId], rules)).toEqual({
      ...{ to: null, why: "no stronger model that you allow may do this work" },
    });
  });

  it("believes finished tasks more than the order", () => {
    const start = choice([small, large], large);
    const record = { tries: 40, verified: 40, usdPerSuccess: 0, msPerSuccess: 1, like: "same" };
    const known = (bound: number) => ({
      ...start,
      eligible: start.eligible.map((one) =>
        one.route === small ? { ...one, record: { ...record, bound } as const } : one,
      ),
    });
    const after = (bound: number) =>
      escalationFrom(known(bound) as RouteChoice, TIMES, [large.routeId], rules).to;
    expect(after(0.9)?.route.modelId).toBe("small");
    expect(after(0)).toBeNull();
    // A smaller one that finishes half of such tasks is not stronger than one that nobody has measured.
    expect(after(0.5)).toBeNull();
  });
});

describe("the short handoff", () => {
  const relay = {
    goal: "Διόρθωσε τη σελιδοποίηση",
    failure: "AssertionError: περίμενα 3 σελίδες, βρήκα 2",
    ...{ times: 3, tried: ["read pager.py", "pytest (failed)"], changed: ["pager.py"] },
  };

  it("has the goal, the failure, what was tried and what is changed already", () => {
    expect(relayText(relay)).toBe(
      [
        "Task: Διόρθωσε τη σελιδοποίηση",
        "",
        "Another model worked on it and failed 3 times in the same way:",
        "AssertionError: περίμενα 3 σελίδες, βρήκα 2",
        "It had tried:",
        "- read pager.py",
        "- pytest (failed)",
        "Files that are changed already:",
        "- pager.py",
        "",
        "Look at the files as they are now, find the cause, and do not repeat what was tried.",
      ].join("\n"),
    );
  });

  it("has the whole task, however long it is: a part of it would be another task", () => {
    const goal = `${"Πρώτα διάβασε το σχέδιο. ".repeat(1_000)}Και μην αλλάξεις το API.`;
    expect(relayText({ ...relay, goal })).toContain(`Task: ${goal}\n`);
    // A contract holds 100,000 letters. What cannot stand in it is said to be missing.
    const text = relayText({ ...relay, goal: "ώ".repeat(100_000), failure: "x".repeat(9_000) });
    expect([...text].length).toBeLessThanOrEqual(100_000);
    expect(text).toMatch(/ώ…\n\[The last [\d,]+ letters of the task are missing here\.\]\n/);
  });

  it("stays short beside the task, and cuts no letter in two", () => {
    const text = relayText({
      ...{ goal: "ώ".repeat(1_000), failure: "🙂".repeat(50_000), times: 3 },
      tried: Array.from({ length: 300 }, (_, at) => `step ${at} ${"x".repeat(900)}`),
      changed: [],
    });
    expect([...text].length).toBeLessThan(6_500);
    expect(text).toContain("- and 288 before them");
    expect(text).toContain("step 299");
    expect(text).not.toContain("\u{fffd}");
    expect(text.isWellFormed()).toBe(true);
    expect(text).not.toContain("Files that are changed already");
  });
});
