/**
 * What a person has decided in a conversation: each call that they have refused. It goes on in the pinned state (plan §7.3, H6), because the
 * message with the answer is summarized one day, and the model would ask for the same thing again.
 */
import { type ContextMessage, heldFields, readStateMessage, textOf } from "@harness/context";
import { oneLine } from "@harness/tools/text";
import { SAID_NO } from "./approver.ts";

const MOST = 32;
const LETTERS = 300;

const isRefusal = (message: ContextMessage): boolean =>
  message.isError === true &&
  textOf(message).startsWith(`ERR_APPROVAL_DENIED: Not run. it was not allowed: ${SAID_NO}`);

const lineOf = (name: string, values: unknown): string =>
  `The person said no to this call: ${oneLine(`${name} ${JSON.stringify(values)}`, LETTERS)}`;

/** The oldest one first. Also those from before a compaction, which stand in the state message. */
export function decisionsIn(messages: readonly ContextMessage[]): string[] {
  const { key_decisions: held } = heldFields(readStateMessage(messages[0]));
  const lines = new Set((Array.isArray(held) ? held : []).filter((one) => typeof one === "string"));
  const calls = new Map<string, string>();
  for (const message of messages) {
    if (typeof message.content !== "string") {
      for (const { type, id = "", name = "", arguments: values } of message.content)
        if (type === "toolCall") calls.set(id, lineOf(name, values));
    }
    const line = calls.get(message.toolCallId ?? "");
    if (line !== undefined && isRefusal(message)) lines.add(line);
  }
  return [...lines].slice(-MOST);
}
