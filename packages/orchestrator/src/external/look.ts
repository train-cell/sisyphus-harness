/**
 * Our own review of what an external worker has made (plan §8.6: "our own checks and review decide"). It comes after the checks and before the
 * work is taken. Without a verdict nothing is taken: the word of the program itself does not stand in for one.
 */
import type { TaskContract } from "@harness/runtime";
import type { CardNow } from "../board/state.ts";
import { criticStep } from "../critic/critic.ts";
import { verdictIn } from "../critic/verdict.ts";
import type { Steps } from "../lead/steps.ts";
import { changesBetween } from "../stage/changes.ts";
import type { Stage } from "../stage/stage.ts";
import { beginningOf } from "../text.ts";

/** A line of the record has room for so much, and so has whoever repairs it. */
const MOST_LETTERS = 12_000;

/** The key has the run, so each try is read once, also when somebody else goes on with the task. */
const keyOf = (card: string, run_id: string | undefined): string => `look:${card}:${run_id}`;

/** The part that this step of the board has read, or null when the step was for something else. */
export const readPart = (key: string): string | null => /^look:([^:]+):/.exec(key)?.[1] ?? null;

/** What is wrong with the work of this commit, which lies in the stage, or null. */
export type Look = (now: CardNow, commit: string) => Promise<string | null>;

export function lookWith(
  steps: Pick<Steps, "run">,
  stage: Pick<Stage, "folder" | "head">,
  { project }: Pick<TaskContract, "project">,
): Look {
  return async ({ card, owner }, commit) => {
    const { ok, text } = await steps.run(keyOf(card.id, owner?.run_id), async () => ({
      ...criticStep(
        { goal: card.goal, project },
        await changesBetween(stage.folder, await stage.head(), commit),
        ["nobody takes a part before somebody else has read it"],
      ),
      title: `a look at ${card.id}`,
    }));
    const verdict = ok ? verdictIn(text) : null;
    if (verdict === null)
      return `nobody could judge it: ${ok ? "the review has no verdict that can be read" : text}`;
    if (verdict.isGood) return null;
    const found = verdict.findings.map((one) => `- ${one}`).join("\n");
    return `another agent has read it and found this:\n${beginningOf(found, MOST_LETTERS, "(It has found more.)")}`;
  };
}
