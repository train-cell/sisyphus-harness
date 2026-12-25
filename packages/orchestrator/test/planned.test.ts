/** A planner that plans and reviews, and an executor that works in the conversation of the task (plan §8.3). */
import type { TaskContract } from "@harness/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { VERDICT_FORM } from "../src/critic/verdict.ts";
import { answers, away, held, ran, spends, stuck, type Turn, wrote } from "./support/site.ts";
import { checkOf, Team, type Told } from "./support/team.ts";

const CHECK = "test -f νέο.txt";
let team: Team;
const begin = async (contract: Partial<TaskContract> = {}) => {
  team = await Team.open({ acceptance_checks: [checkOf(CHECK)], ...contract });
};
const end = async () => {
  await closeReplays();
  await team.close();
};
beforeEach(() => begin());
afterEach(end);

/** The agents come one after the other: the planner, the executor, the planner again for the review, and the executor for the repair. */
const go = (...agents: readonly (readonly Turn[])[]): Promise<Told> =>
  team.run({ way: "planned" }, { stage: agents });
const plan = [answers("1. Φτιάξε το νέο.txt")];
const works = wrote({ "νέο.txt": "καλό\n" }, "Έφτιαξα το νέο αρχείο.");
const good = [answers('Όλα σωστά.\n{"verdict": "good", "findings": []}')];
const repair = (...findings: string[]) => [
  answers(JSON.stringify({ verdict: "repair", findings })),
];
const contracts = async () => (await team.runs()).map(({ contract }) => contract);

describe("planner and executor", () => {
  it("plans without changing anything, works by the plan, and reviews the change in the same conversation", async () => {
    const { receipt, answer } = await go(plan, works, good);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έφτιαξα το νέο αρχείο.");
    const talk = team.site.session;
    const [first, second, third] = await contracts();
    expect(first).toMatchObject({ mode: "plan", editable_scope: [] });
    expect(first?.session_id).not.toBe(talk);
    expect(second).toMatchObject({ mode: "worktree", editable_scope: ["."], session_id: talk });
    expect(second?.goal).toContain("Όλη η δουλειά");
    expect(second?.goal).toContain("> 1. Φτιάξε το νέο.txt");
    expect(third).toMatchObject({
      ...{ mode: "plan", editable_scope: [], session_id: first?.session_id },
    });
    expect(third?.goal).toContain("These files are new. Read them:\nνέο.txt");
    expect(third?.goal).toContain("The checks of the task have passed.");
    expect(third?.goal).toContain(VERDICT_FORM);
    // The planner of the review has its own plan before it.
    const review = team.site.requests.at(-1)?.request.messages.map(({ text }) => text) ?? [];
    expect(review.join("\n")).toContain("1. Φτιάξε το νέο.txt");
    // The checks were run once: nothing has changed since.
    expect(await team.checked()).toEqual(["tests: passed"]);
    // The conversation of the task has the words of the executor, and nobody says them twice.
    const said = (await team.site.events()).filter(
      ({ payload }) => (payload as { phase?: unknown }).phase === "answer",
    );
    expect(said).toEqual([]);
  });

  it("lets the executor repair once what the review has found, and checks again", async () => {
    const { receipt, answer } = await go(
      ...[plan, works, repair("το νέο.txt δεν έχει τίτλο")],
      ran("printf 'Τίτλος\\nκαλό\\n' > νέο.txt", "Έβαλα τίτλο."),
    );
    expect(receipt.terminal_state).toBe("succeeded");
    expect(answer).toBe("Έβαλα τίτλο.");
    const last = (await contracts()).at(-1);
    expect(last).toMatchObject({ mode: "worktree", session_id: team.site.session });
    expect(last?.goal).toContain("- το νέο.txt δεν έχει τίτλο");
    expect(team.site.look("νέο.txt")).toBe("Τίτλος\nκαλό\n");
    expect(await team.checked()).toEqual(["tests: passed", "tests: passed"]);
  });

  it("repairs what a check says also when the review finds nothing, and the check has the last word", async () => {
    const lazy = [answers("Έγινε.")];
    const { receipt } = await go(plan, lazy, good, lazy);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "check_failed" });
    const goals = await team.site.goals();
    expect(goals).toHaveLength(4);
    expect(goals[2]).toContain(`> - Τα τεστ περνούν (${CHECK}): exit 1`);
    expect(goals[3]).toContain(`${CHECK}): exit 1`);
    expect(await team.checked()).toEqual(["tests: failed", "tests: failed"]);
  });

  it("is no success when the repair was cut off, because half of it can be there", async () => {
    const { receipt, answer } = await go(plan, works, repair("λείπει ο τίτλος"), away());
    expect(receipt).toMatchObject({
      terminal_state: "failed",
      state_reason: "provider_overloaded",
    });
    expect(receipt.checks).toMatchObject([{ outcome: "passed" }]);
    expect(answer).toBe("Έφτιαξα το νέο αρχείο.");
    expect(team.notes).toContain("the repair did not come to its end: provider_overloaded");
  });

  it("does the work without a plan when the planner cannot be asked, and nobody reviews then", async () => {
    const { receipt } = await go(away(), works);
    expect(receipt.terminal_state).toBe("succeeded");
    const goals = await team.site.goals();
    expect(goals).toHaveLength(2);
    expect(goals[1]).toBe("Όλη η δουλειά");
    expect(team.notes).toContain(
      "there is no plan, so the work begins without one: provider_overloaded",
    );
  });

  it("does not take a review for a yes that says nothing readable", async () => {
    for (const answer of [
      "Μου αρέσει!",
      '{"verdict": "repair", "findings": []}',
      '{"verdict": 1}',
    ]) {
      await end();
      await begin();
      const { receipt } = await go(plan, works, [answers(answer)]);
      expect(receipt.terminal_state).toBe("succeeded");
      expect(team.notes.join("\n")).toContain("no result that can be read");
    }
  });

  it("ends with the reason of the executor when that one fails", async () => {
    const { receipt } = await go(plan, stuck());
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "repeated_failure" });
    expect(team.notes.join("\n")).not.toContain("did not come to its end");
  });

  it("says in words why the executor could not begin, because the receipt has no place for them", async () => {
    await team.site.refuses("the work", "όχι τώρα");
    const { receipt } = await go(plan);
    expect(receipt).toMatchObject({ terminal_state: "failed", state_reason: "work_failed" });
    expect(team.notes.join("\n")).toContain(
      "the work did not come to its end: an agent was refused: the hook no-agent: όχι τώρα",
    );
  });

  it("ends everywhere when a common limit is reached", async () => {
    // Each agent asks twice, and the first answer of this one uses up what all of them may use together.
    const spent = (turns: readonly Turn[]) => [spends(turns[0] ?? {}, 200_000), ...turns.slice(1)];
    const cases = [
      [spent(ran("cat α.txt"))],
      [plan, spent(works)],
      [plan, works, spent(ran("cat α.txt"))],
    ];
    for (const agents of cases) {
      await end();
      await begin({ caps: { max_tokens: 200_000 } });
      const { receipt } = await go(...agents);
      expect(receipt).toMatchObject({
        ...{ terminal_state: "budget_exhausted", state_reason: "token_limit" },
      });
      expect(await team.runs()).toHaveLength(agents.length);
    }
  });

  it("goes on with a plan that is longer than a line of the record can be", async () => {
    // A letter of Greek has two bytes, and the kernel counts bytes.
    const long = `${"Βήμα προς βήμα, με κάθε λεπτομέρεια. ".repeat(1_600)}Τέλος σχεδίου.`;
    const { receipt } = await go([answers(long)], works, good);
    expect(receipt.terminal_state).toBe("succeeded");
    const [, work] = await team.site.goals();
    expect(work).toContain("Τέλος σχεδίου.");
  });

  it("asks nobody again after a crash whose answer is on the board", async () => {
    let isWaiting = false;
    team.site.hold = () => {
      isWaiting = true;
      return new Promise(() => undefined);
    };
    const waits = [held(answers())];
    await team.killed({ way: "planned" }, { stage: [plan, works, waits] }, async () => isWaiting);
    const before = await team.runs();
    expect(before).toHaveLength(3);
    const { receipt } = await team.run(null, { stage: [good] });
    expect(receipt.terminal_state).toBe("succeeded");
    // It is the same run: whoever was lost had begun it.
    expect((await team.runs()).map(({ run_id }) => run_id)).toEqual(
      before.map(({ run_id }) => run_id),
    );
    expect(team.site.requests).toHaveLength(1);
  });
});
