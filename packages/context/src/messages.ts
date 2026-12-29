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
  /** With the role `user`: the program says it, and no person has written it. The record keeps this, and no provider gets it. */
  readonly by?: "program";
  /** The names of the pictures that a model gets beside the words, when it sees. Their bytes stand nowhere in a message. */
  readonly pictures?: readonly unknown[];
  /** A tool result has these three. */
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

const OPEN = "<notice>\n";
const END = "\n</notice>";

/** The text of a note. It can come from a file or a name, so it cannot end the frame. */
export const inNotice = (text: string): string => text.replaceAll("<", "\\u003c");

/** A note of the program in the conversation. */
export const noticeOf = (text: string): string => `${OPEN}${inNotice(text)}${END}`;

/** The providers know no role for a note, so it comes as a message of the user. No person has written it. */
export function isNotice(message: ContextMessage): boolean {
  const text = message.role === "user" ? textOf(message) : "";
  return text.startsWith(OPEN) && text.indexOf(END) === text.length - END.length;
}

/** Whether a message with the role `user` is of the program: a note in its frame, a failed check, the end of a job. */
export const isOfProgram = (message: ContextMessage): boolean =>
  message.role === "user" && (message.by === "program" || isNotice(message));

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
