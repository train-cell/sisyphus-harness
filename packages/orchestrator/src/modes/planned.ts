/**
 * Planner and executor (plan §8.3): a strong model plans and reviews, and the model of the task edits and tests. The executor works in the
 * conversation of the task, so somebody can go on with it as with any other. The checks decide as always. A review that finds something
 * leads to one repair, and not to a talk without an end.
 */
import type { Lead, Leading, TaskContract } from "@harness/runtime";
import { TaskOver } from "@harness/runtime";
import type { Board } from "../board/board.ts";
import type { Hands } from "../crew/hands.ts";
import { paragraphs, quoted } from "../crew/words.ts";
import { VERDICT_FORM, verdictIn } from "../critic/verdict.ts";
import { type Step, Steps } from "../lead/steps.ts";
import { type Changes, changesText } from "../stage/changes.ts";

export interface PlannedOptions {
  readonly contract: TaskContract;
  readonly hands: Hands;
  /** What was changed so far. Null in a folder without git. */
  readonly changes: () => Promise<Changes | null>;
  readonly note: (text: string) => void;
}

export async function planned(
  at: Leading,
  board: Board,
  { contract, hands, changes, note }: PlannedOptions,
): ReturnType<Lead> {
  const { goal, project, editable_scope, session_id } = contract;
  const steps = new Steps({ board, hands, signal: at.signal });
  const reads = { role: "planner", scope: [], done: [], folder: project.root, tools: [] } as const;
  const works = {
    ...{ role: "worker", scope: editable_scope, done: [], folder: project.root, tools: [] },
    session_id,
  } as const satisfies Partial<Step>;

  const plan = await steps.run("plan", () => ({
    ...{ ...reads, title: "the plan", session_id: null, knowsTalk: true },
    goal: paragraphs(
      goal,
      "Make the plan for this, and change nothing yourself. Somebody else does the work after you and has only your plan and the project: name the files, what has to change in each of them, in which order, what has to stay as it is, and how one sees that it is right. Look at the project first. Leave out what is not needed.",
    ),
  }));
  if (!plan.ok) note(`there is no plan, so the work begins without one: ${plan.text}`);

  const work = await steps.run("work", () => ({
    ...{ ...works, title: "the work" },
    goal: plan.ok
      ? paragraphs(
          goal,
          `Another agent has looked at the project and made this plan. Follow it where it is right. Where the project shows that it is wrong, do what the task needs and say so:\n${quoted(plan.text)}`,
        )
      : goal,
  }));
  if (!work.ok) {
    const reason = reasonIn(work.text);
    if (reason !== work.text) note(`the work did not come to its end: ${work.text}`);
    throw new TaskOver("failed", reason);
  }
  const problem = await at.check();

  const review = plan.ok
    ? await steps.run("review", async () => {
        const seen = await changes();
        return {
          ...{ ...reads, title: "the review", session_id: plan.session_id },
          goal: paragraphs(
            "The work is done. Compare it with the task and with your plan. You change nothing.",
            seen === null ? "Read the files that your plan names." : changesText(seen),
            problem === null
              ? "The checks of the task have passed."
              : `The checks of the task:\n${quoted(problem)}`,
            VERDICT_FORM,
          ),
        };
      })
    : null;
  const verdict = review?.ok === true ? verdictIn(review.text) : null;
  if (review !== null && verdict === null)
    note("the review has no result that can be read, so only the checks decide");

  const findings = verdict?.isGood === false ? verdict.findings : [];
  if (findings.length === 0 && problem === null) return { text: work.text, isSaid: true };
  await at.goOn();
  const repair = await steps.run("repair", () => ({
    ...{ ...works, title: "the repair" },
    goal: paragraphs(
      problem ?? "",
      findings.length === 0
        ? ""
        : `Another agent has read your work and found this. Look at each point yourself, correct what is wrong, and say of the others why they are right:\n${findings.map((one) => `- ${one}`).join("\n")}`,
      "Then answer for the person: what was done.",
    ),
  }));
  if (repair.ok) return { text: repair.text, isSaid: true };
  note(`the repair did not come to its end: ${repair.text}`);
  // Half of it can be there, and the checks need not see that.
  return { text: work.text, isSaid: true, left: reasonIn(repair.text) };
}

const REASON = /^[a-z][a-z0-9_]{0,63}$/;

export const WORK_FAILED = "work_failed";
/** The reason of the run itself, when it is one that the record knows. */
export const reasonIn = (text: string): string => (REASON.test(text) ? text : WORK_FAILED);
