/** A planner that plans and reviews, and an executor that works in the conversation of the task (plan §8.3). */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VERDICT_FORM } from "../src/critic/verdict.ts";
import { planned } from "../src/modes/planned.ts";
import { changesIn } from "../src/stage/changes.ts";
import { done, failed, over, put, Site } from "./support/site.ts";
import { type Act, Team } from "./support/team.ts";

let site: Site;
let team: Team;
beforeEach(async () => {
  site = await Site.open();
  team = new Team(site, {
    acceptance_checks: [
      {
        ...{ check_id: "tests", kind: "command", description: "Τα τεστ περνούν" },
        ...{ target: "νέο.txt", required: true },
      },
    ],
  });
});
afterEach(() => site.close());

const go = (acts: Readonly<Record<string, Act>>) =>
  team.run((at, board) =>
    planned(at, board, {
      contract: team.contract,
      hands: team.hands(acts),
      changes: () => changesIn(site.stage.folder, site.base),
      note: (text) => team.notes.push(text),
    }),
  );
const good = (text = "Όλα σωστά.") => done(`${text}\n{"verdict": "good", "findings": []}`);
const repair = (...findings: string[]) => done(JSON.stringify({ verdict: "repair", findings }));
const works: Act = ({ folder }) => {
  put(folder, "νέο.txt", "καλό\n");
  return done("Έφτιαξα το νέο αρχείο.");
};
const plan: Act = () => done("1. Φτιάξε το νέο.txt");

describe("planner and executor", () => {
  it("plans without changing anything, works by the plan, and reviews the change in the same conversation", async () => {
    const { receipt, answer } = await go({
      "the plan": plan,
      "the work": works,
      "the review": () => good(),
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έφτιαξα το νέο αρχείο.");
    const [first, second, third] = team.errands;
    expect(first).toMatchObject({ role: "planner", scope: [], session_id: null });
    expect(second).toMatchObject({ role: "worker", scope: ["."], session_id: "talk" });
    expect(second?.goal).toContain("Όλη η δουλειά");
    expect(second?.goal).toContain("> 1. Φτιάξε το νέο.txt");
    expect(third).toMatchObject({ role: "planner", scope: [], session_id: `s-${first?.run_id}` });
    expect(third?.goal).toContain("These files are new. Read them:\nνέο.txt");
    expect(third?.goal).toContain("The checks of the task have passed.");
    expect(third?.goal).toContain(VERDICT_FORM);
    // The checks were run once: nothing has changed since.
    expect(team.commands).toEqual(["νέο.txt"]);
    // The conversation of the task has the words of the executor, and nobody says them twice.
    expect(team.store.entries).toEqual([]);
  });

  it("lets the executor repair once what the review has found, and checks again", async () => {
    const { receipt, answer } = await go({
      "the plan": plan,
      "the work": works,
      "the review": () => repair("το νέο.txt δεν έχει τίτλο"),
      "the repair": ({ folder }) => {
        put(folder, "νέο.txt", "Τίτλος\nκαλό\n");
        return done("Έβαλα τίτλο.");
      },
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έβαλα τίτλο.");
    expect(team.errands.at(-1)).toMatchObject({ role: "worker", session_id: "talk" });
    expect(team.errands.at(-1)?.goal).toContain("- το νέο.txt δεν έχει τίτλο");
    expect(team.commands).toEqual(["νέο.txt", "νέο.txt"]);
  });

  it("repairs what a check says also when the review finds nothing, and the check has the last word", async () => {
    const lazy: Act = () => done("Έγινε.");
    const { receipt } = await go({
      ...{ "the plan": plan, "the work": lazy, "the review": () => good() },
      "the repair": lazy,
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    expect(team.titles()).toEqual(["the plan", "the work", "the review", "the repair"]);
    expect(team.errands[2]?.goal).toContain("> - Τα τεστ περνούν (νέο.txt): λείπει: νέο.txt");
    expect(team.errands[3]?.goal).toContain("λείπει: νέο.txt");
  });

  it("is no success when the repair was cut off, because half of it can be there", async () => {
    const { receipt, answer } = await go({
      ...{ "the plan": plan, "the work": works, "the review": () => repair("λείπει ο τίτλος") },
      "the repair": () => failed("provider_down"),
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "provider_down" });
    expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    expect(answer).toBe("Έφτιαξα το νέο αρχείο.");
    expect(team.notes).toEqual(["the repair did not come to its end: provider_down"]);
  });

  it("does the work without a plan when the planner cannot be asked, and nobody reviews then", async () => {
    const { receipt } = await go({ "the plan": () => failed("provider_down"), "the work": works });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.errands[1]?.goal).toBe("Όλη η δουλειά");
    expect(team.notes).toEqual(["there is no plan, so the work begins without one: provider_down"]);
  });

  it("does not take a review for a yes that says nothing readable", async () => {
    for (const answer of [
      "Μου αρέσει!",
      '{"verdict": "repair", "findings": []}',
      '{"verdict": 1}',
    ]) {
      team = new Team(site, { acceptance_checks: team.contract.acceptance_checks });
      const { receipt } = await go({
        ...{ "the plan": plan, "the work": works, "the review": () => done(answer) },
      });
      expect(receipt.terminal_state).toBe("succeeded");
      expect(team.notes[0]).toContain("no result that can be read");
    }
  });

  it("ends with the reason of the executor when that one fails", async () => {
    const { receipt } = await go({
      ...{ "the plan": plan, "the work": () => failed("repeated_failure") },
    });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    expect(team.notes).toEqual([]);
  });

  it("says in words why the executor could not begin, because the receipt has no place for them", async () => {
    const why = "an agent was refused: όχι τώρα";
    const { receipt } = await go({ ...{ "the plan": plan, "the work": () => failed(why) } });
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "work_failed" });
    expect(team.notes).toEqual([`the work did not come to its end: ${why}`]);
  });

  it("ends everywhere when a common limit is reached", async () => {
    for (const title of ["the plan", "the work", "the review"]) {
      team = new Team(site);
      const acts = { "the plan": plan, "the work": works, "the review": () => good() };
      const { receipt } = await go({ ...acts, [title]: () => over("token_limit") });
      expect(receipt).toMatchObject({
        ...{ terminal_state: "budget_exhausted", state_reason: "token_limit" },
      });
      expect(team.titles().at(-1)).toBe(title);
    }
  });

  it("asks nobody again after a crash whose answer is on the board", async () => {
    const acts = { "the plan": plan, "the work": works };
    await expect(
      go({
        ...acts,
        "the review": () => {
          throw new Error("the program is gone");
        },
      }),
    ).rejects.toThrow("the program is gone");
    team.takeOver();
    const { receipt } = await go({ ...acts, "the review": () => good() });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(team.titles()).toEqual(["the plan", "the work", "the review", "the review"]);
    // It is the same run: whoever was lost had begun it.
    expect(team.errands[3]?.run_id).toBe(team.errands[2]?.run_id);
  });
});
