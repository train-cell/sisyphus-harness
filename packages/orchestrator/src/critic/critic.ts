/**
 * An independent look at a finished change (plan §8.3). The critic has a conversation of its own, may change nothing, and hears neither who has
 * made the change nor what that one says about it.
 */
import type { TaskContract } from "@harness/runtime";
import { paragraphs, quoted } from "../crew/words.ts";
import type { Step } from "../lead/steps.ts";
import { type Changes, changesText } from "../stage/changes.ts";
import { VERDICT_FORM } from "./verdict.ts";

export function criticStep(
  { goal, project }: Pick<TaskContract, "goal" | "project">,
  changes: Changes,
  reasons: readonly string[],
): Step {
  return {
    ...{ role: "planner", title: "a second look at the change", folder: project.root },
    ...{ scope: [], done: [], session_id: null, tools: [] },
    goal: paragraphs(
      "Judge a change that somebody has made in this project. You change nothing. Read the files around the change as far as you need them, and look for what is wrong: does it do what was asked, does it break something, is something unsafe?",
      `This was asked for:\n${quoted(goal)}`,
      `You are asked because ${reasons.join(", and ")}.`,
      changesText(changes),
      VERDICT_FORM,
    ),
  };
}
