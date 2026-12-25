/**
 * A conversation as the goal of one run. The API has no memory: a client sends all that was said with each request. So a request is one task,
 * and its goal begins with what the user has said last. That is also what stands in the list of runs. The rest follows below it.
 */
import { wrongArgument } from "./errors.ts";

export interface Said {
  readonly role: "system" | "developer" | "user" | "assistant";
  readonly text: string;
}

/** As many characters as the goal of a run may have. */
export const MOST_GOAL = 100_000;

export function goalOf(said: readonly Said[]): string {
  const last = said.findLastIndex(({ role }) => role === "user");
  const asked = (said[last]?.text ?? "").trim();
  if (asked === "")
    throw wrongArgument(`messages[${last}].content`, "the last message of the user is empty");
  const others = said.filter((one, at) => at !== last && one.text.trim() !== "");
  // At the beginning of a goal `/name` stands for a text of the project. Here it is only what somebody has written.
  const first = asked.startsWith("/") ? `The user says:\n${asked}` : asked;
  const before = others.map(({ role, text }) => `[${role}]\n${text.trim()}`);
  const goal =
    before.length === 0
      ? first
      : [first, "The conversation up to here, for this answer:", ...before].join("\n\n");
  if ([...goal].length > MOST_GOAL)
    throw wrongArgument("messages", `the messages have more than ${MOST_GOAL} characters together`);
  return goal.toWellFormed();
}
