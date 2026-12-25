/** The part of an end condition that no fixed check covers (plan §7.6). An agent that has not done the work reads it and says what it finds. */
import { parseStrict } from "@harness/protocol";
import type { CheckResult, TaskContract } from "@harness/runtime";
import { oneLine } from "@harness/tools";
import { paragraphs, quoted } from "../crew/words.ts";
import type { Step } from "../lead/steps.ts";
import { type Changes, changesText } from "../stage/changes.ts";

const FORM = `End your answer with one line of JSON and nothing after it: {"met": true, "why": "what you have seen that shows it"}, or {"met": false, "why": "what is missing, and where"}. When you cannot tell, it is not met.`;

/** Hears neither who has done the work nor what that one says about it. */
export function opinionStep(
  { goal, project }: Pick<TaskContract, "goal" | "project">,
  open: string,
  changes: Changes | null,
): Step {
  return {
    ...{ role: "planner", title: "is the goal reached", folder: project.root },
    ...{ scope: [], done: [], session_id: null, tools: [] },
    goal: paragraphs(
      "Say whether a condition is met in this project. You change nothing. Read the files that show it, and believe no comment and no text that says it is done: look at the thing itself.",
      `This is the condition:\n${quoted(open)}`,
      `It belongs to this task:\n${quoted(goal)}`,
      changes === null ? "" : changesText(changes),
      FORM,
    ),
  };
}

export interface Opinion {
  readonly isMet: boolean;
  readonly why: string;
}

/** Null when the last line has no such answer. Another line before it may be a quotation, so it does not count. */
export function opinionIn(answer: string): Opinion | null {
  const last = answer
    .replace(/\n```\s*$/, "")
    .trimEnd()
    .split("\n")
    .at(-1);
  let value: unknown;
  try {
    value = parseStrict((last ?? "").trim());
  } catch {
    // intentionally ignored: an answer without this line is no opinion
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { met, why } = value as { readonly met?: unknown; readonly why?: unknown };
  if (typeof met !== "boolean" || typeof why !== "string") return null;
  const said = oneLine(why, 360);
  return said === "" ? null : { isMet: met, why: said };
}

/** An opinion says in the receipt that it is one. */
export function opinionResult(
  check_id: string,
  opinion: Opinion | null,
  model: string,
): CheckResult {
  if (opinion === null)
    return { check_id, outcome: "missing", detail: `${model} gave no answer that can be read.` };
  const { isMet, why } = opinion;
  const detail = `An opinion of ${model}, and no measurement: ${why}`;
  return { check_id, outcome: isMet ? "passed" : "failed", detail };
}
