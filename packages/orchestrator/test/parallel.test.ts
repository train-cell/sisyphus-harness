/** A task in parts, from the split to the receipt, and one agent for whatever the parts have not done (plan §8.3, H4). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NewCard } from "../src/board/card.ts";
import { parallel } from "../src/modes/parallel.ts";
import { isClear } from "../src/modes/split.ts";
import { card, done, failed, put, Site } from "./support/site.ts";
import { type Act, Team } from "./support/team.ts";

let site: Site;
let team: Team;
beforeEach(async () => {
  site = await Site.open();
  team = new Team(site);
});
afterEach(() => site.close());

const go = (acts: Readonly<Record<string, Act>>, parts: readonly NewCard[] | null) =>
  team.run((at, board) =>
    parallel(at, board, {
      ...{ contract: team.contract, stage: site.stage, command: team.command, parts, width: 4 },
      hands: team.hands(acts),
      note: (text) => team.notes.push(text),
    }),
  );
const writes =
  (name: string, text = "καλό\n"): Act =>
  ({ folder }) => {
    put(folder, name, text);
    return done(`Έγραψα το ${name}.`);
  };
const states = () => team.board?.state.cards.map((one) => `${one.card.id}: ${one.state}`);

describe("parts that the person has named", () => {
  it("come together, and the conversation of the task says what each one has done", async () => {
    const { receipt, answer } = await go({ a: writes("a/1"), b: writes("b/1") }, [
      card("a", ["a"]),
      card("b", ["b"]),
    ]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["καλό\n", "καλό\n"]);
    expect(answer).toContain("a (accepted): Μέρος a\n> Έγραψα το a/1.");
    expect(team.store.entries.map(({ role }) => role)).toEqual(["user", "assistant"]);
    expect(team.notes.at(-1)).toContain("b/whole");
  });

  it("that break a check of the task go back, and one that was broken before is nobody's fault", async () => {
    const [tests] = team.contract.acceptance_checks;
    if (tests === undefined) throw new Error("no check");
    const both = [tests, { ...tests, check_id: "late", target: "αργά" }];
    team = new Team(site, { acceptance_checks: both });
    const { receipt } = await go(
      {
        a: ({ folder }, at) => {
          put(folder, "α.txt", at === 1 ? "χαλασμένο" : "καλό");
          return done();
        },
        b: writes("αργά"),
      },
      [card("a", ["α.txt"]), card("b", ["αργά"], { after: ["a"] })],
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.titles()).toEqual(["a", "a", "b"]);
    expect(team.errands[1]?.goal).toContain(
      "α.txt passed before this part came, and with it: χαλασμένο",
    );
  });
});

describe("one agent for the rest", () => {
  it("goes on with everything accepted when a part has failed twice", async () => {
    const { receipt, answer } = await go(
      {
        a: writes("a/1"),
        b: () => failed("repeated_failure"),
        rest: (errand) => {
          expect(errand.scope).toEqual(["."]);
          expect(site.accepted("a/1")).toBe("καλό\n");
          return writes("b/1")(errand, 1, team.stop.signal);
        },
      },
      [card("a", ["a"]), card("b", ["b"]), card("c", ["c"], { after: ["b"] })],
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(states()).toEqual(["a: accepted", "b: given_up", "c: waiting", "rest: accepted"]);
    const rest = team.errands.at(-1)?.goal;
    expect(rest).toMatch(/^Όλη η δουλειά\n\nSeveral agents have worked on this in parts/);
    expect(rest).toContain("> these parts were not done: b, c");
    expect(rest).toContain(
      "Keep them, and change them only where the task needs it:\n- a: Μέρος a",
    );
    expect(rest).toContain("- b: Μέρος b. It was not taken: repeated_failure\n- c: Μέρος c");
    expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["καλό\n", "καλό\n"]);
    expect(answer).toContain("rest (accepted)");
  });

  it("repairs what only the parts together break", async () => {
    const [tests] = team.contract.acceptance_checks;
    if (tests === undefined) throw new Error("no check");
    team = new Team(site, { acceptance_checks: [{ ...tests, target: "σύνολο" }] });
    const { receipt } = await go({ a: writes("a/1"), rest: writes("σύνολο") }, [card("a", ["a"])]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.errands.at(-1)?.goal).toContain("> - Τα τεστ περνούν (σύνολο): λείπει: σύνολο");
    expect(team.errands.at(-1)?.done).toEqual(["σύνολο"]);
  });

  it("that cannot do it either leaves the accepted parts, and the task fails with its check", async () => {
    const [tests] = team.contract.acceptance_checks;
    if (tests === undefined) throw new Error("no check");
    team = new Team(site, { acceptance_checks: [{ ...tests, target: "σύνολο" }] });
    const { receipt } = await go({ a: writes("a/1"), rest: () => done("Έτοιμο!") }, [
      card("a", ["a"]),
    ]);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect(team.titles()).toEqual(["a", "rest", "rest"]);
    expect(site.accepted("a/1")).toBe("καλό\n");
  });

  it("that cannot do it either is no success, also when no check of the task sees it", async () => {
    const [tests] = team.contract.acceptance_checks;
    if (tests === undefined) throw new Error("no check");
    for (const check of [tests, { ...tests, target: "λείπει", required: false }]) {
      await site.close();
      site = await Site.open();
      team = new Team(site, { acceptance_checks: [check] });
      const cannot: Act = () => failed("repeated_failure");
      const { receipt, answer } = await go({ a: writes("a/1"), b: cannot, rest: cannot }, [
        card("a", ["a"]),
        card("b", ["b"]),
      ]);
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "work_failed" });
      expect(answer).toContain("rest (given up)");
      expect(site.accepted("a/1")).toBe("καλό\n");
    }
  });

  it("does not begin when nobody knows what became of a part", async () => {
    const strange: Act = () => ({ ...failed("effect_unknown"), outcome: "uncertain" });
    const { receipt } = await go({ a: strange, b: writes("b/1") }, [
      card("a", ["a"]),
      card("b", ["b"]),
    ]);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
    expect(states()).toEqual(["a: uncertain", "b: accepted"]);
  });
});

describe("a split by a planner", () => {
  const splits =
    (...parts: object[]): Act =>
    () =>
      done(`Να τα μέρη.\n${JSON.stringify({ parts })}`);
  const a = { id: "a", goal: "Κάνε το a", scope: ["a"], done: ["a/1"] };
  const b = { id: "b", goal: "Κάνε το b", scope: ["./b/"] };

  it("that is clear gives the parts", async () => {
    const { receipt } = await go(
      { "the split": splits(a, b), a: writes("a/1"), b: writes("b/1") },
      null,
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.errands[0]).toMatchObject({ role: "planner", scope: [] });
    expect(states()).toEqual(["a: accepted", "b: accepted"]);
  });

  it("that is not clear, wrong or missing leaves the task to one agent", async () => {
    const cases: [Act, RegExp][] = [
      [splits(a), /no parts that can be done at the same time/],
      [splits(a, { ...b, scope: ["A/x"] }), /no parts that can be done at the same time/],
      [splits(), /no parts that can be done at the same time/],
      // Whoever names no place may change nothing, so nobody would do the work.
      [splits(a, { ...b, scope: [] }), /no parts that can be done at the same time/],
      [
        splits({ id: "a", goal: "Κάνε το a" }, { id: "b", goal: "Κάνε το b" }),
        /no parts that can be done at the same time/,
      ],
      [splits(a, { ...b, scope: ["../b"] }), /is no place in the project/],
      [splits(a, { ...b, scope: "b" }), /are not a list of texts/],
      [splits(a, { ...b, goal: " " }), /does not say what to do/],
      [splits(a, { ...b, after: ["x"] }), /there is no such part/],
      [splits(a, { ...b, id: "με κενό" }), /is no name of a part/],
      [() => done("Δεν ξέρω."), /could not be read/],
      [() => failed("provider_down"), /nobody could split the task: provider_down/],
    ];
    for (const [splitting, why] of cases) {
      team = new Team(site);
      const { receipt } = await go({ "the split": splitting, rest: writes("a/1") }, null);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(states(), String(why)).toEqual(["rest: accepted"]);
      expect(team.errands.at(-1)?.goal).toMatch(why);
    }
  });

  it("gives no part a place that the task does not have", async () => {
    team = new Team(site, { editable_scope: ["a", "c"] });
    await go({ "the split": splits(a, b), rest: writes("a/1") }, null);
    expect(team.errands.at(-1)?.goal).toContain("b wants b, which this task may not change");
    expect(team.errands.at(-1)?.scope).toEqual(["a", "c"]);
  });

  it("is not asked for again after a crash, and the parts go on", async () => {
    const acts = { "the split": splits(a, b), a: writes("a/1") };
    const breaks: Act = () => {
      throw new Error("the program is gone");
    };
    await expect(go({ ...acts, b: breaks }, null)).rejects.toThrow("the program is gone");
    team.takeOver();
    const { receipt } = await go({ ...acts, b: writes("b/1") }, null);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.titles().filter((title) => title === "the split")).toHaveLength(1);
    expect([site.accepted("a/1"), site.accepted("b/1")]).toEqual(["καλό\n", "καλό\n"]);
  });

  it("is clear only when two parts can really begin together", () => {
    expect(isClear([card("a", ["a"]), card("b", ["b"])])).toBe(true);
    expect(isClear([card("a", ["a"]), card("b", ["b"], { after: ["a"] })])).toBe(false);
    expect(isClear([card("a", ["x"]), card("b", ["X/y"])])).toBe(false);
    expect(isClear([card("a", ["a"]), card("b", [])])).toBe(false);
    expect(isClear([card("look", []), card("a", ["a"]), card("b", ["b"])])).toBe(true);
    expect(isClear([])).toBe(false);
  });
});
