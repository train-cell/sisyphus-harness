/** The parts of a task, as a planner has split it (plan §8.3: "when the split is clear"). A split that is not clear is none. */
import type { TaskContract } from "@harness/runtime";
import { inOrder, type NewCard } from "../board/card.ts";
import { mustBeNoLink, outside, placeIn, sharedPlace } from "../board/scope.ts";
import { paragraphs, titleOf } from "../crew/words.ts";
import { OrchestratorError } from "../errors.ts";
import type { Step } from "../lead/steps.ts";
import { bytesOf, LINE_BYTES } from "../text.ts";

export const splitStep = ({ goal, project }: Pick<TaskContract, "goal" | "project">): Step => ({
  ...{ role: "planner", title: "the split", folder: project.root },
  ...{ scope: [], done: [], session_id: null, tools: [] },
  goal: paragraphs(
    goal,
    `Split this into parts that several workers can do at the same time, and change nothing yourself. Look at the project first. Each part has files or folders of its own that no other part changes. A worker sees the project, the whole task and its own part, but not your thoughts. Two to four parts are usual. When the task cannot be split like this, give one part or none: that is a good answer too.`,
    `End your answer with one line of JSON and nothing after it: {"parts": [{"id": "short-name", "goal": "what to do, complete and clear", "scope": ["path/to/file-or-folder"], "done": ["a command that passes when the part is done"], "after": ["id of a part that has to be done first"]}]}. "done" and "after" may be empty.`,
  ),
});

/** Null when the answer has no parts in this form. */
export function partsIn(answer: string): readonly unknown[] | null {
  for (const line of answer.trimEnd().split("\n").reverse()) {
    const found = /\{.*\}/.exec(line)?.[0];
    if (found === undefined) continue;
    try {
      const { parts } = (JSON.parse(found) ?? {}) as { parts?: unknown };
      if (Array.isArray(parts)) return parts;
    } catch {
      // intentionally ignored: some other line can have the parts
    }
  }
  return null;
}

/** Parts as cards that the crew can work on, or an error that says what is wrong with them. No part gets a place that the task does not have. */
export async function cardsOf(
  parts: readonly unknown[],
  { project, editable_scope }: Pick<TaskContract, "project" | "editable_scope">,
): Promise<readonly NewCard[]> {
  const cards = parts.map((part, at): NewCard => {
    const { id, goal, scope, done, after } = (part ?? {}) as Record<string, unknown>;
    if (typeof goal !== "string" || goal.trim() === "")
      throw new OrchestratorError("ERR_PARTS", `part ${at + 1} does not say what to do`);
    if (bytesOf(goal) > LINE_BYTES)
      throw new OrchestratorError(
        "ERR_PARTS",
        `part ${at + 1} is too long. Put the text into a file of the project and name it`,
      );
    return {
      id: typeof id === "string" ? id : `p${at + 1}`,
      title: titleOf(goal),
      goal: goal.trim(),
      scope: textsIn(scope, `the places of part ${at + 1}`).map(placeIn),
      done: textsIn(done, `the checks of part ${at + 1}`),
      after: textsIn(after, `what part ${at + 1} waits for`),
    };
  });
  for (const { id, scope } of cards) {
    const [strange] = outside(scope, editable_scope);
    if (strange !== undefined)
      throw new OrchestratorError(
        "ERR_PARTS",
        `${id} wants ${strange}, which this task may not change`,
      );
    for (const place of scope) await mustBeNoLink(project.root, place);
  }
  return inOrder(cards);
}

/**
 * Whether at least two of them can change something at the same time. If not, one agent is the better way. A part without a place only
 * reads: a planner that has forgotten the places would give work that nobody may do.
 */
export function isClear(cards: readonly NewCard[]): boolean {
  const working = cards.filter(({ scope }) => scope.length > 0);
  return working.some((one, at) =>
    working
      .slice(at + 1)
      .some(
        (other) =>
          !other.after.includes(one.id) &&
          !one.after.includes(other.id) &&
          sharedPlace(one.scope, other.scope) === null,
      ),
  );
}

function textsIn(value: unknown, what: string): readonly string[] {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value) && value.every((one) => typeof one === "string"))
    return value.map((one: string) => one.trim()).filter((one) => one !== "");
  throw new OrchestratorError("ERR_PARTS", `${what} are not a list of texts`);
}
