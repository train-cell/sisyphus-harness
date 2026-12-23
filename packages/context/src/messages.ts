/**
 * A message as the providers of the runtime take it. Only the members that this package reads are named here. Everything
 * else in a message stays in it.
 */

export type Role = "system" | "user" | "assistant" | "toolResult";

export interface MessagePart {
  readonly type: string;
  readonly text?: string;
  /** A tool call has these three. */
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: unknown;
}

export interface ContextMessage {
  readonly role: Role;
  readonly content: string | readonly MessagePart[];
  readonly timestamp: number;
  /** A tool result has these three. */
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

/** What people and counters read of a message: its texts and its calls. */
export function textOf(message: ContextMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .flatMap((part) => {
      if (part.type === "toolCall") return [`${part.name} ${JSON.stringify(part.arguments)}`];
      return part.text === undefined ? [] : [part.text];
    })
    .join("\n");
}
