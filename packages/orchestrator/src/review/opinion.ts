/** The part of an end condition that no fixed check covers (plan §7.6). An agent that has not done the work reads it and says what it finds. */
import { parseStrict } from "@harness/protocol";
import type { CheckResult, TaskContract } from "@harness/runtime";
import { oneLine } from "@harness/tools";
import { paragraphs, quoted } from "../crew/words.ts";
import type { Step } from "../lead/steps.ts";
import { type Changes, changesText } from "../stage/changes.ts";

const FORM = `End your answer with one line of JSON and nothing after it: {"met": true, "why": "what you have seen that shows it"}, or {"met": false, "why": "what is missing, and where"}. When you cannot tell, it is not met.`;

const FORM_EACH = `End your answer with one line of JSON and nothing after it, with one entry for each condition, in their order: {"conditions": [{"met": true, "why": "what you have seen that shows it"}, {"met": false, "why": "what is missing, and where"}]}. When you cannot tell, it is not met.`;

/** Hears neither who has done the work nor what that one says about it. `open` has the parts of the condition, one or several. */
export function opinionStep(
  { goal, project }: Pick<TaskContract, "goal" | "project">,
  open: readonly string[],
  changes: Changes | null,
): Step {
  const isEach = open.length > 1;
  return {
    ...{ role: "planner", title: "is the goal reached", folder: project.root },
    ...{ scope: [], done: [], session_id: null, tools: [] },
    goal: paragraphs(
      `Say ${isEach ? "for each of these conditions whether it is met" : "whether a condition is met"} in this project. You change nothing. Read the files that show it, and believe no comment and no text that says it is done: look at the thing itself.`,
      isEach
        ? `These are the conditions:\n${open.map((one, at) => `${at + 1}.\n${quoted(one)}`).join("\n")}`
        : `This is the condition:\n${quoted(open.join("\n"))}`,
      `${isEach ? "They belong" : "It belongs"} to this task:\n${quoted(goal)}`,
      changes === null ? "" : changesText(changes),
      isEach ? FORM_EACH : FORM,
    ),
  };
}

export interface Opinion {
  readonly isMet: boolean;
  readonly why: string;
}

/** Null when the last line has no such answer. Another line before it may be a quotation, so it does not count. */
export const opinionIn = (answer: string): Opinion | null => opinionOf(lastLineOf(answer));

/** One for each of `count` conditions, or null for one that has no answer. An answer about more or fewer of them says nothing about any. */
export function opinionsIn(answer: string, count: number): readonly (Opinion | null)[] {
  const said = lastLineOf(answer) as { readonly conditions?: unknown } | null;
  const all = typeof said === "object" && said !== null ? said.conditions : null;
  const isWhole = Array.isArray(all) && all.length === count;
  return Array.from({ length: count }, (_, at) => (isWhole ? opinionOf(all[at]) : null));
}

function lastLineOf(answer: string): unknown {
  const last = answer
    .replace(/\n```\s*$/, "")
    .trimEnd()
    .split("\n")
    .at(-1);
  try {
    return parseStrict((last ?? "").trim());
  } catch {
    // intentionally ignored: an answer without this line is no opinion
    return null;
  }
}

function opinionOf(value: unknown): Opinion | null {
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
