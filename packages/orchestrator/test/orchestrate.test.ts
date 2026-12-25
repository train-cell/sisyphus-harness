/** The way and everything that belongs to it are in the record, so another worker goes on without being told anything (plan §8.3). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import type { Plan } from "../src/orchestrate.ts";
import { answers, card, held, type Plays, wrote } from "./support/site.ts";
import { Team } from "./support/team.ts";

let team: Team;
beforeEach(async () => {
  team = await Team.open();
});
afterEach(async () => {
  await closeReplays();
  await team.close();
});

const waits = [held(answers())];
const isGood = answers('{"verdict": "good"}');
const agent = 'tools.agent({ task: "β", scope: ["b"] })';
/** The way, what the agents say before the program is gone, and what they say to whoever goes on. */
const plans: readonly (readonly [Plan, Plays, Plays])[] = [
  [
    { way: "planned" },
    { stage: [[answers("Το σχέδιο.")], waits] },
    { stage: [wrote({ "a/x": "x" }), [isGood]] },
  ],
  [
    { way: "parallel", parts: [card("a", ["a"]), card("b", ["b"])] },
    { a: [waits], b: [waits] },
    { a: [wrote({ "a/x": "x" })], b: [wrote({ "b/x": "x" })] },
  ],
  [
    { way: "scripted", script: `return (await ${agent}).text;` },
    { stage: [], any: [waits] },
    { any: [wrote({ "b/x": "x" })] },
  ],
];

describe("a task that several agents do", () => {
  for (const [plan, before, after] of plans)
    it(`says in its record that it is ${plan.way}, and why, and another worker goes on with nothing else`, async () => {
      let isWaiting = false;
      team.site.hold = () => {
        isWaiting = true;
        return new Promise(() => undefined);
      };
      await team.killed(plan, before, async () => isWaiting);
      const { receipt } = await team.run(null, after);
      expect(receipt.terminal_state).toBe("succeeded");
      const ways = (await team.site.events())
        .map(({ payload }) => payload as Record<string, unknown>)
        .filter(({ change }) => change === "way");
      const why = "the test wants it";
      expect(ways).toEqual([{ phase: "board", change: "way", way: plan.way, by: "person", why }]);
      expect(team.site.accepted(plan.way === "scripted" ? "b/x" : "a/x")).toBe(
        plan.way === "planned" ? null : "x",
      );
      if (plan.way === "planned") expect(team.site.look("a/x")).toBe("x");
    });

  it("cannot go on when the record does not say how, and cannot have parts without a stage", async () => {
    await expect(team.run(null, {})).rejects.toMatchObject({ code: "ERR_BOARD" });
    await team.close();
    // The conversation works in the folder of the person, and there is no copy that this program has made.
    team = await Team.open({}, true);
    await expect(team.run({ way: "parallel", parts: null }, {})).rejects.toThrow(
      "parts of a task come together in a copy of the project, and there is none",
    );
  });
});
