/** A task in parts, from the split to the receipt, and one agent for whatever the parts have not done (plan §8.3, H4). */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TaskContract } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bash } from "../../cli/test/support/workshop.ts";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import type { NewCard } from "../src/board/card.ts";
import { isClear } from "../src/modes/split.ts";
import {
  answers,
  away,
  card,
  held,
  type Plays,
  ran,
  STAGE,
  stuck,
  type Turn,
  wrote,
} from "./support/site.ts";
import { checkOf, isGood, Team } from "./support/team.ts";

let team: Team;
beforeEach(async () => {
  team = await Team.open();
});
const end = async () => {
  await closeReplays();
  await team.close();
};
afterEach(end);
/** Another task, with another contract. */
const anew = async (contract: Partial<TaskContract> = {}) => {
  await end();
  team = await Team.open(contract);
};

const go = (plays: Plays, parts: readonly NewCard[] | null) =>
  team.run({ way: "parallel", parts }, plays);
const good = (name: string) => wrote({ [name]: "καλό\n" });
const accepted = (...names: string[]) => names.map((name) => team.site.accepted(name));

describe("parts that the person has named", () => {
  it("come together, and the conversation of the task says what each one has done", async () => {
    const plays = { a: [good("a/1")], b: [good("b/1")] };
    const { receipt, answer } = await go(plays, [card("a", ["a"]), card("b", ["b"])]);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(accepted("a/1", "b/1")).toEqual(["καλό\n", "καλό\n"]);
    expect(answer).toContain("a (accepted): Μέρος a\n> Έγραψα το a/1.");
    // The words of the person and one answer. What the agents have said to each other is in their own conversations.
    const said = (await team.site.events()).flatMap(({ payload }) => {
      const { phase } = payload as { phase?: unknown };
      return phase === "input" || phase === "answer" ? [phase] : [];
    });
    expect(said).toEqual(["input", "answer"]);
    expect(team.notes.at(-1)).toContain(STAGE);
  });

  it("that break a check of the task go back, and one that was broken before is nobody's fault", async () => {
    await anew({ acceptance_checks: [checkOf(isGood("α.txt")), checkOf(isGood("αργά"), "late")] });
    const { receipt } = await go(
      { a: [ran("echo χαλασμένο > α.txt"), ran("echo καλό > α.txt")], b: [good("αργά")] },
      [card("a", ["α.txt"]), card("b", ["αργά"], { after: ["a"] })],
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(await team.site.parts()).toEqual(["a", "a", "b"]);
    const [, second] = await team.site.goals();
    expect(second).toContain("α.txt passed before this part came, and with it: ");
    expect(second).toContain("α.txt:χαλασμένο");
  });
});

describe("one agent for the rest", () => {
  it("goes on with everything accepted when a part has failed twice", async () => {
    const { receipt, answer } = await go(
      { a: [good("a/1")], b: [stuck(), stuck()], stage: [[bash("cat a/1"), ...good("b/1")]] },
      [card("a", ["a"]), card("b", ["b"]), card("c", ["c"], { after: ["b"] })],
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(await team.states()).toEqual([
      ...["a: accepted", "b: given_up", "c: waiting", "rest: accepted"],
    ]);
    const last = (await team.runs()).at(-1)?.contract;
    expect(last?.editable_scope).toEqual(["."]);
    expect(last?.goal).toMatch(/^Όλη η δουλειά\n\nSeveral agents have worked on this in parts/);
    expect(last?.goal).toContain("> these parts were not done: b, c");
    expect(last?.goal).toContain(
      "Keep them, and change them only where the task needs it:\n- a: Μέρος a",
    );
    expect(last?.goal).toContain("- b: Μέρος b. It was not taken: repeated_failure\n- c: Μέρος c");
    expect(accepted("a/1", "b/1")).toEqual(["καλό\n", "καλό\n"]);
    expect(answer).toContain("rest (accepted)");
  });

  it("repairs what only the parts together break", async () => {
    await anew({ acceptance_checks: [checkOf("test -f σύνολο")] });
    const plays = { a: [good("a/1")], stage: [good("σύνολο")] };
    const { receipt } = await go(plays, [card("a", ["a"])]);
    expect(receipt.terminal_state).toBe("succeeded");
    const last = (await team.runs()).at(-1)?.contract;
    expect(last?.goal).toContain("> - Τα τεστ περνούν (test -f σύνολο): exit 1");
    expect(last?.acceptance_checks.map(({ target }) => target)).toEqual(["test -f σύνολο"]);
  });

  it("that cannot do it either leaves the accepted parts, and the task fails with its check", async () => {
    await anew({ acceptance_checks: [checkOf("test -f σύνολο")] });
    const lazy = Array.from({ length: 2 }, () => [answers("Έτοιμο!")]);
    const { receipt } = await go({ a: [good("a/1")], stage: lazy }, [card("a", ["a"])]);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect(receipt.checks).toMatchObject([{ outcome: "failed" }]);
    expect(accepted("a/1")).toEqual(["καλό\n"]);
  });

  it("that cannot do it either is no success, also when no check of the task sees it", async () => {
    // A red check that is not required counts too, and it is what the person hears first (D219).
    for (const [check, state_reason] of [
      [checkOf("test -f α.txt"), "work_failed"],
      [{ ...checkOf("test -f no"), required: false }, "check_failed"],
    ] as const) {
      await anew({ acceptance_checks: [check] });
      const { receipt, answer } = await go(
        { a: [good("a/1")], b: [stuck(), stuck()], stage: [stuck(), stuck()] },
        [card("a", ["a"]), card("b", ["b"])],
      );
      expect(receipt).toMatchObject({ terminal_state: "failed", state_reason });
      expect(answer).toContain("rest (given up)");
      expect(accepted("a/1")).toEqual(["καλό\n"]);
    }
  });

  it("does not begin when nobody knows what became of a part", async () => {
    // The program dies in the middle of a command of the one part, and nobody can say how much of it was done.
    const parts = [card("a", ["a"]), card("b", ["b"])];
    const [first = {}] = good("a/1");
    const { folder } = team.site.placeFor("a", 1);
    await team.killed(
      { way: "parallel", parts },
      { a: [[first, bash("sleep 60 > a/2")]], b: [good("b/1")] },
      async () => existsSync(join(folder, "a/2")),
    );
    const { receipt } = await team.run(null, { b: [good("b/1"), good("b/1")] });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "effect_unknown" });
    expect(await team.states()).toEqual(["a: uncertain", "b: accepted"]);
  });
});

describe("a split by a planner", () => {
  const splits = (...parts: object[]): readonly Turn[] => [
    answers(`Να τα μέρη.\n${JSON.stringify({ parts })}`),
  ];
  const a = { id: "a", goal: "Κάνε το a", scope: ["a"], done: ["test -f a/1"] };
  const b = { id: "b", goal: "Κάνε το b", scope: ["./b/"] };

  it("that is clear gives the parts", async () => {
    const plays = { stage: [splits(a, b)], a: [good("a/1")], b: [good("b/1")] };
    const { receipt } = await go(plays, null);
    expect(receipt.terminal_state).toBe("succeeded");
    const [first] = await team.runs();
    expect(first?.contract).toMatchObject({ mode: "plan", editable_scope: [] });
    expect(await team.states()).toEqual(["a: accepted", "b: accepted"]);
    expect(accepted("a/1", "b/1")).toEqual(["καλό\n", "καλό\n"]);
  });

  const cases: readonly [string, readonly Turn[], RegExp][] = [
    ["one part", splits(a), /no parts that can be done at the same time/],
    [
      "a common place",
      splits(a, { ...b, scope: ["A/x"] }),
      /no parts that can be done at the same time/,
    ],
    ["no part", splits(), /no parts that can be done at the same time/],
    // Whoever names no place may change nothing, so nobody would do the work.
    [
      "a part without a place",
      splits(a, { ...b, scope: [] }),
      /no parts that can be done at the same time/,
    ],
    [
      "no place at all",
      splits({ id: "a", goal: "Κάνε το a" }, { id: "b", goal: "Κάνε το b" }),
      /no parts that can be done at the same time/,
    ],
    ["a place outside", splits(a, { ...b, scope: ["../b"] }), /is no place in the project/],
    ["a text for a list", splits(a, { ...b, scope: "b" }), /are not a list of texts/],
    ["an empty goal", splits(a, { ...b, goal: " " }), /does not say what to do/],
    ["a part that is not there", splits(a, { ...b, after: ["x"] }), /there is no such part/],
    ["a wrong name", splits(a, { ...b, id: "με κενό" }), /is no name of a part/],
    [
      "too many words",
      splits(a, { ...b, goal: "λέξη ".repeat(6_000) }),
      /are too long for the record/,
    ],
    ["only words", [answers("Δεν ξέρω.")], /could not be read/],
    ["a provider that is away", away(), /nobody could split the task: provider_overloaded/],
  ];
  it.each(cases)(
    "that is not clear, wrong or missing leaves the task to one agent[%s]",
    async (_what, splitting, why) => {
      const { receipt } = await go({ stage: [splitting, good("a/1")] }, null);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(await team.states()).toEqual(["rest: accepted"]);
      expect((await team.site.goals()).at(-1)).toMatch(why);
      expect(accepted("a/1")).toEqual(["καλό\n"]);
    },
  );

  it("gives no part a place that the task does not have", async () => {
    await anew({ editable_scope: ["a", "c"] });
    await go({ stage: [splits(a, b), good("a/1")] }, null);
    const last = (await team.runs()).at(-1)?.contract;
    expect(last?.goal).toContain("b wants b, which this task may not change");
    expect(last?.editable_scope).toEqual(["a", "c"]);
  });

  it("is not asked for again after a crash, and the parts go on", async () => {
    team.site.hold = () => new Promise(() => undefined);
    const waits = [held(answers())];
    await team.killed(
      { way: "parallel", parts: null },
      { stage: [splits(a, b)], a: [good("a/1")], b: [waits] },
      // The one part is there, and the worker of the other one waits for its model.
      async () =>
        team.site.accepted("a/1") !== null &&
        (await team.states()).join() === "a: accepted,b: working",
    );
    const { receipt } = await team.run(null, { b: [good("b/1")] });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(await team.told("Split this into parts")).toHaveLength(1);
    expect(await team.runs()).toHaveLength(3);
    expect(accepted("a/1", "b/1")).toEqual(["καλό\n", "καλό\n"]);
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
