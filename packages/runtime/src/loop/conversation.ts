/** Conversations that somebody put together: from the entries of a session, or by a compaction. */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { RuntimeError } from "../errors.ts";

/**
 * The same message with the mark that the program says it and no person. No provider knows a role for that, so it goes to the model as a
 * message of the user, and an adapter sends the words alone. Who reads the conversation later, as a summary does, finds the mark here.
 */
export const saidByProgram = (message: Message): Message & { readonly by: "program" } => ({
  ...message,
  by: "program",
});

const callsOf = (message: AssistantMessage) =>
  message.content.flatMap((part) => (part.type === "toolCall" ? [part] : []));

/**
 * Refuses a conversation that a provider would refuse: each call has its result right behind its answer, and no result is without a
 * call. Some providers take such a thing and answer nonsense.
 */
export function mustBeWhole(messages: readonly Message[]): void {
  let open = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") {
      if (!open.delete(message.toolCallId)) throw broken("a result has no call");
      continue;
    }
    if (open.size > 0) throw broken("a call has no result");
    if (message.role === "assistant") open = new Set(callsOf(message).map(({ id }) => id));
  }
  if (open.size > 0) throw broken("a call has no result");
}

const broken = (why: string) =>
  new RuntimeError("ERR_CONTEXT_INVALID", `the conversation cannot be used: ${why}`);

/**
 * The conversation at a place in the middle. Results come in the order of their calls, although they were written in the order in
 * which they ended. A call without a result here gets one that says so: its result comes after this place, or its run was cut off.
 */
export function wholeUpTo(messages: readonly Message[], nowMs: number): Message[] {
  const whole: Message[] = [];
  let answer: AssistantMessage | null = null;
  let results = new Map<string, ToolResultMessage>();
  const close = () => {
    for (const call of answer === null ? [] : callsOf(answer)) {
      whole.push(results.get(call.id) ?? notHere(call.id, call.name, nowMs));
    }
    answer = null;
    results = new Map();
  };
  for (const message of messages) {
    if (message.role === "toolResult") {
      // The model has had the first one.
      if (!results.has(message.toolCallId)) results.set(message.toolCallId, message);
      continue;
    }
    close();
    whole.push(message);
    if (message.role === "assistant") answer = message;
  }
  close();
  return whole;
}

function notHere(toolCallId: string, toolName: string, timestamp: number): ToolResultMessage {
  const text =
    "No result of this call stands in the conversation up to this place. It may have run, and it may have changed something: look before you rely on it.";
  const content = [{ type: "text" as const, text }];
  return { role: "toolResult", toolCallId, toolName, content, isError: true, timestamp };
}
