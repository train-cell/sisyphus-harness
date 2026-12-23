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
const PLACE =
  /(?:[\p{L}\p{N}_@.-]+\/)*[\p{L}\p{N}_@-]+(?:\.[\p{L}\p{N}_-]+)*\.[A-Za-z]\w{0,7}:\d+/u;
/** The name of a test that failed, as the common test programs write it. */
const TEST = /(?:FAILED|FAIL|✗|✘|×|---- )\s*([^\s:(]+(?:::[^\s(]+)?)/;
/** More open failures than this are not read by anybody. The newest ones stay. */
const MOST = 20;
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
 * The failures in `messages` that no later call has repaired. `later` are the messages after them, which stay as they are:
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
      PLACE.exec(text)?.[0],
      ...handlesIn(text),
    ];
    open.set(key, {
      ...call,
      required: [...new Set(required.filter((part) => part !== undefined))],
    });
  }
  for (const call of callsIn(later).values()) open.delete(keyOf(call));
  return [...open.values()].slice(-MOST);
}

/** What the summary has lost, by name. Empty when nothing is missing. */
export function lostFacts(summary: string, failures: readonly OpenFailure[]): string[] {
  return failures.flatMap(({ required }) => required.filter((part) => !summary.includes(part)));
}
