/**
 * What a person has decided in a conversation: each call that they have refused. It goes on in the pinned state (plan §7.3, H6), because the
 * message with the answer is summarized one day, and the model would ask for the same thing again. A no that they have taken back since then
 * is none any more. A no to a call that a script made is not here: the message with the result names the script and not that call. When the
 * model asks for it again, the person is asked again, so only a question is lost.
 */
import {
  type ContextMessage,
  heldFields,
  type MessagePart,
  readStateMessage,
  textOf,
} from "@harness/context";
import { byForm } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { SAID_NO } from "./approver.ts";

const MOST = 32;
const LETTERS = 300;
/** Of all of them together: about 2,700 tokens in Greek. The state goes along with every request, also with those to a small model. */
const LETTERS_OF_ALL = 4_000;
const MORE = "The person said no to more calls, which are not listed here.";

const isRefusal = (message: ContextMessage): boolean =>
  message.isError === true &&
  textOf(message).startsWith(`ERR_APPROVAL_DENIED: Not run. it was not allowed: ${SAID_NO}`);

/** Whether the call ran, so somebody has allowed it. The end of a command that failed stands in brackets behind its code. */
const hasRun = (message: ContextMessage): boolean =>
  message.isError !== true || /^ERR_[A-Z_]+: \[/.test(textOf(message));

const wholeOf = ({ name, arguments: values }: MessagePart): string =>
  `${name} ${JSON.stringify(values)}`;
const lineOf = (whole: string): string =>
  `The person said no to this call: ${oneLine(byForm(whole), LETTERS)}`;

/** The oldest one first. Also those from before a compaction, which stand in the state message. */
export function decisionsIn(messages: readonly ContextMessage[]): string[] {
  const { key_decisions: held } = heldFields(readStateMessage(messages[0]));
  /** Each no by its whole call. Of one from before a compaction only its line is known. */
  const noes = new Map<string, string>();
  for (const line of Array.isArray(held) ? held : [])
    if (typeof line === "string") noes.set(line, line);
  const calls = new Map<string, MessagePart>();
  for (const message of messages) {
    if (typeof message.content !== "string") {
      for (const part of message.content)
        if (part.type === "toolCall") calls.set(part.id ?? "", part);
    }
    const call = calls.get(message.toolCallId ?? "");
    if (call === undefined) continue;
    if (isRefusal(message)) noes.set(wholeOf(call), lineOf(wholeOf(call)));
    else if (noes.size > 0 && hasRun(message)) {
      const [whole, line] = [wholeOf(call), lineOf(wholeOf(call))];
      noes.delete(whole);
      // Of a call that was cut only the beginning is known, and another one can begin like it.
      if (!line.endsWith("…")) noes.delete(line);
    }
  }
  const lines = new Set(noes.values());
  const hadMore = lines.delete(MORE);
  const newest = newestOf([...lines]);
  return hadMore || newest.length < lines.size ? [MORE, ...newest] : newest;
}

/** What is left out here is said in a sentence of its own: whoever reads the list must not take it for all of them. */
function newestOf(lines: readonly string[]): string[] {
  let left = LETTERS_OF_ALL;
  const isOver = (line: string) => {
    left -= line.length;
    return left < 0;
  };
  const newest = lines.slice(-MOST);
  return newest.slice(newest.findLastIndex(isOver) + 1);
}
