/**
 * What a summary may not lose (plan H6: "preserve the evidence required to identify both the defect and the affected
 * test"). These are the failures that are still open: a call that failed and has not worked since. Their code, their place
 * and the handle of their output have to stand in the summary letter by letter.
 */
import { handlesIn } from "../evidence/store.ts";
import { type ContextMessage, textOf } from "../messages.ts";

export interface CallMade {
  readonly tool: string;
  /** The first argument that is a short text, for example the path or the command. */
  readonly target: string;
}

export interface OpenFailure extends CallMade {
  /** The parts that must survive: a code, a place, handles. */
  readonly required: readonly string[];
}

const CODE =
  /\bERR_[A-Z0-9_]+\b|\berror\[(\w+)\]|\b(?:TS|E)\d{3,5}\b|\b[A-Z]\w*(?:Error|Exception)\b/;
/** Where a place ends: the ending of a file and a line. */
const LINE_OF_FILE = /\.[A-Za-z]\w{0,7}:\d{1,9}/g;
const IN_PATH = /[\p{L}\p{M}\p{N}_@./-]/u;
const LONGEST_PATH = 400;
/** The name of a test that failed, as the common test programs write it. */
const TEST = /(?:FAILED|FAIL|✗|✘|×|---- )\s*([^\s:(]+(?:::[^\s(]+)?)/;
/** More open failures than this are not read by anybody. The newest ones are named, and the others are counted. */
export const MOST_FAILURES = 20;
const LONGEST_TARGET = 160;

/** The calls of the messages by their ID. IDs repeat between answers, so the last one before a result counts. */
export function callsIn(messages: readonly ContextMessage[]): Map<ContextMessage, CallMade> {
  const byId = new Map<string, CallMade>();
  const byResult = new Map<ContextMessage, CallMade>();
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.content !== "string") {
      for (const part of message.content) {
        if (part.type !== "toolCall" || part.id === undefined) continue;
        byId.set(part.id, { tool: part.name ?? "tool", target: targetOf(part.arguments) });
      }
    }
    if (message.role === "toolResult") {
      const made = byId.get(message.toolCallId ?? "");
      byResult.set(message, made ?? { tool: message.toolName ?? "tool", target: "" });
    }
  }
  return byResult;
}

function targetOf(given: unknown): string {
  if (typeof given !== "object" || given === null) return "";
  const text = Object.values(given).find((value) => typeof value === "string");
  const line = String(text ?? "").split("\n")[0] ?? "";
  return line.length > LONGEST_TARGET ? `${line.slice(0, LONGEST_TARGET).toWellFormed()}…` : line;
}

/**
 * The first `path/file.ext:12` of a text. The path is read backwards from its end, so a long text costs time in line with
 * its length, whatever stands in it.
 */
function placeIn(text: string): string | undefined {
  for (const { 0: end, index } of text.matchAll(LINE_OF_FILE)) {
    let start = index;
    while (index - start < LONGEST_PATH && IN_PATH.test(text[start - 1] ?? " ")) start -= 1;
    if (start < index) return text.slice(start, index) + end;
  }
  return undefined;
}

/**
 * The failures in `messages` that no later call has repaired, oldest first. `later` are the messages after them, which stay as they are:
 * a call that was made there again says itself how it went.
 */
export function openFailures(
  messages: readonly ContextMessage[],
  later: readonly ContextMessage[] = [],
): OpenFailure[] {
  const open = new Map<string, OpenFailure>();
  const keyOf = ({ tool, target }: CallMade) => `${tool}\n${target}`;
  for (const [message, call] of callsIn(messages)) {
    const key = keyOf(call);
    open.delete(key);
    if (message.isError !== true) continue;
    const text = textOf(message);
    const required = [
      CODE.exec(text)?.[0],
      TEST.exec(text)?.[1],
      placeIn(text),
      ...handlesIn(text),
    ];
    open.set(key, {
      ...call,
      required: [...new Set(required.filter((part) => part !== undefined))],
    });
  }
  for (const call of callsIn(later).values()) open.delete(keyOf(call));
  return [...open.values()];
}

/** What the summary has lost, by name. Empty when nothing is missing. */
export function lostFacts(summary: string, failures: readonly OpenFailure[]): string[] {
  return failures.flatMap(({ required }) => required.filter((part) => !summary.includes(part)));
}
