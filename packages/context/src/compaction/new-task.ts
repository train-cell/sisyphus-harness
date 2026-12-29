/**
 * A task that goes on with a shortened conversation finds a state at its beginning that was written for an earlier task (plan §7.3). Nothing that
 * was sent is changed, so what is different now stands in a note behind it. The next compaction writes the state anew and takes the notes away.
 */
import { canonicalJson } from "@harness/protocol";
import { type ContextMessage, isOfProgram, noticeOf, textOf } from "../messages.ts";
import type { PinnedState } from "../state.ts";
import { heldFields, readStateMessage } from "./state-message.ts";

const HEAD =
  "A new task begins. The state of the session at the beginning is of an earlier one. It holds except for this, and no earlier note of this kind counts any more:";
/** What a task brings with it. The state of git has a note of its own, and what the person has refused stands in the conversation. */
export type StateOfTask = Pick<
  PinnedState,
  "active_contract" | "open_acs" | "language_preference" | "active_constraints"
>;

export const isNewTaskNote = (message: ContextMessage): boolean =>
  isOfProgram(message) && textOf(message).includes(`\n${HEAD}\n`);

const membersOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** What of `now` is not the same as before. A member that is gone is null. */
function changedIn(before: unknown, now: unknown): Record<string, unknown> {
  const [held, live] = [membersOf(before), membersOf(now)];
  const names = [...new Set([...Object.keys(held), ...Object.keys(live)])];
  const pairs = names.map((name) => [name, held[name] ?? null, live[name] ?? null] as const);
  return Object.fromEntries(
    pairs.flatMap(([name, old, value]) =>
      canonicalJson(old) === canonicalJson(value) ? [] : [[name, value]],
    ),
  );
}

/** The note for the task that goes on with these messages. Its goal stands in the next words of the person, however long it is. */
export function newTaskNote(
  messages: readonly ContextMessage[],
  { active_contract, ...fields }: StateOfTask,
  timestamp: number,
): ContextMessage {
  const { active_contract: before, ...held } = heldFields(readStateMessage(messages[0]));
  const { goal: _, ...contract } = changedIn(before, active_contract);
  const ofTask = Object.fromEntries(Object.keys(fields).map((name) => [name, held[name]]));
  const different = canonicalJson({ active_contract: contract, ...changedIn(ofTask, fields) });
  const content = noticeOf(`${HEAD}\n${different}\nIts goal is what the user asks next.`);
  return { role: "user", content, timestamp, by: "program" };
}
