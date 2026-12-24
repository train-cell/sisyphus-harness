import { describe, expect, it } from "vitest";
import { RouterError } from "../../src/errors.ts";
import { defaultRules, ruleFor, rulesIn } from "../../src/routes/rules.ts";
import { errand } from "../support/routes.ts";

const PLACE = "config/router.json";
type Table = Record<string, unknown>;
const table = (change: (table: Table) => void = () => undefined): string => {
  const copy = structuredClone(defaultRules()) as unknown as Table;
  change(copy);
  return JSON.stringify(copy);
};
const first = (value: Table) => (value.rules as Table[])[0] as Table;

const WRONG: readonly (readonly [string, (table: Table) => void, string])[] = [
  ["another format", (t) => (t.format = "router_rules/2"), "format is not router_rules/1"],
  ["an unknown member", (t) => (t.allow = ["cloud"]), 'the table: "allow" means nothing'],
  ["a missing member", (t) => delete t.fallback, "the table: fallback is missing"],
  [
    "so few tries that luck decides",
    (t) => (t.min_tries = 2),
    "min_tries is a whole number from 5",
  ],
  ["no rule", (t) => (t.rules = []), "rules is a list"],
  ["a floor below a half", (t) => (first(t).floor = 0.4), "risky: floor is a number"],
  ["a floor that nobody reaches", (t) => (first(t).floor = 1), "risky: floor is a number"],
  ["no reason", (t) => (first(t).why = ""), "risky: why is a sentence for people"],
  [
    "a condition that does not exist",
    (t) => (first(t).when = { mood: ["good"] }),
    '"mood" means nothing',
  ],
  [
    "a word that does not exist",
    (t) => (first(t).when = { risk: ["huge"] }),
    "risk is a list of low, high",
  ],
  ["the same name twice", (t) => (first(t).id = "question"), "two rules are called question"],
  [
    "an end that does not fit everything",
    (t) => (t.rules as Table[]).pop(),
    "the last rule (small-work) fits everything",
  ],
  ["too many models", (t) => ((t.fallback as Table).most = 9), "fallback.most is 0 to 3"],
  [
    "a failure that does not exist",
    (t) => ((t.fallback as Table).after = ["boredom"]),
    "fallback.after is a list of",
  ],
];

describe("the table of rules", () => {
  it("is shipped whole, and each row has a reason for people", () => {
    const rules = defaultRules();
    expect(rulesIn(table(), PLACE)).toEqual(rules);
    for (const { why } of rules.rules) expect(why.split(" ").length).toBeGreaterThan(4);
  });

  it("finds the first row that fits", () => {
    const rules = defaultRules();
    const id = (more: Parameters<typeof errand>[0]) => ruleFor(errand(more), rules).id;
    expect(id({ risk: "high", taskClass: "question" })).toBe("risky");
    expect(id({ projectSize: "large", taskClass: "refactor" })).toBe("large-project");
    expect(id({ projectSize: "large", taskClass: "question" })).toBe("question");
    expect(id({ taskClass: "bulk" })).toBe("small-work");
    expect(id({ taskClass: "feature" })).toBe("everything-else");
  });

  it.each(WRONG)("is refused as a whole with %s", (_name, change, why) => {
    expect(() => rulesIn(table(change), PLACE)).toThrow(RouterError);
    expect(() => rulesIn(table(change), PLACE)).toThrow(why);
    expect(() => rulesIn(table(change), PLACE)).toThrow(PLACE);
  });

  it("is refused when it is no JSON, or has a name twice", () => {
    for (const text of ["", "{", "[]", "null", '{"format": 1, "format": 2}'])
      expect(() => rulesIn(text, PLACE)).toThrow(PLACE);
  });
});
