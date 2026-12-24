/** The way and everything that belongs to it are in the record, so another worker goes on without being told anything (plan §8.3). */
import { NO_USE } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { orchestrate, type Plan } from "../src/orchestrate.ts";
import { changesIn } from "../src/stage/changes.ts";
import type { WayChoice } from "../src/way.ts";
import { card, done, put, Site } from "./support/site.ts";
import { type Act, Team } from "./support/team.ts";

let site: Site;
let team: Team;
beforeEach(async () => {
  site = await Site.open();
  team = new Team(site);
});
afterEach(() => site.close());

const choice = (way: WayChoice["way"]): WayChoice => ({
  way,
  by: "person",
  why: "you have asked for it",
});
const go = (plan: Plan | null, act: Act, stage = true) => {
  const acts = new Proxy({}, { get: () => act }) as Record<string, Act>;
  const { command, contract, store, stop } = team;
  return orchestrate(plan === null ? null : { plan, choice: choice(plan.way) }, {
    ...{ contract, store, command, hands: () => team.hands(acts), signal: stop.signal, width: 2 },
    checks: {
      run: async (check, signal) => ({
        ...(await command(check.target, signal)),
        check_id: check.check_id,
      }),
    },
    stage: stage ? site.stage : null,
    changes: () => changesIn(site.stage.folder, site.base),
    usage: async () => NO_USE,
    note: (text) => team.notes.push(text),
  });
};
const plans: readonly Plan[] = [
  { way: "planned" },
  { way: "parallel", parts: [card("a", ["a"]), card("b", ["b"])] },
  { way: "scripted", script: `return (await tools.agent({ task: "β", scope: ["b"] })).text;` },
];

describe("a task that several agents do", () => {
  for (const plan of plans)
    it(`says in its record that it is ${plan.way}, and why, and another worker goes on with nothing else`, async () => {
      let isGone = true;
      const act: Act = ({ folder, scope, title }) => {
        if (isGone && title !== "the plan") throw new Error("the program is gone");
        for (const place of scope) put(folder, place === "." ? "a/x" : `${place}/x`, "x");
        return done('{"verdict": "good"}');
      };
      await expect(go(plan, act)).rejects.toThrow("the program is gone");
      isGone = false;
      team.takeOver();
      const { receipt } = await go(null, act);
      expect(receipt.terminal_state).toBe("succeeded");
      const ways = team.store.events
        .map(({ payload }) => payload as Record<string, unknown>)
        .filter(({ change }) => change === "way");
      expect(ways).toEqual([{ phase: "board", change: "way", ...choice(plan.way) }]);
    });

  it("cannot go on when the record does not say how, and cannot have parts without a stage", async () => {
    await expect(go(null, () => done())).rejects.toMatchObject({ code: "ERR_BOARD" });
    team = new Team(site);
    await expect(go({ way: "parallel", parts: null }, () => done(), false)).rejects.toMatchObject({
      code: "ERR_STAGE",
    });
  });
});
