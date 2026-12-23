/**
 * Three identical failures end the loop (plan 7.1 step 7, H4 step 5). Identical means the same tool, the same arguments
 * and the same error, whatever happened in between. After the second one the model is told to do something else.
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "@harness/protocol";
import type { CheckedCall } from "../checks/answer.ts";

export const MAX_IDENTICAL_FAILURES = 3;

export const DO_SOMETHING_ELSE =
  "This is the same failure as before. Do not repeat this call. Do something different: look for the cause, or use another tool or other arguments.";

/** The call: tool and arguments, whatever the order of the keys or the form of an accent. */
export function callKey(tool: string, values: unknown): string {
  return digest([tool, normalized(values)]);
}

/** The key of a call that was refused. When its arguments cannot be read, their text counts, without its spaces. */
export function refusedCallKey({ name, raw, values }: CheckedCall): string {
  const readable = Object.keys(values).length > 0;
  if (readable) return callKey(name, values);
  // Two steps, because one pattern for both would need very long for very many spaces.
  const text = raw.replace(/\s+/g, " ").replace(/ ?([{}[\]:,]) ?/g, "$1");
  return callKey(name, text.trim().toWellFormed());
}

/** The failure: the call and its error, without what differs between two runs of the same thing. */
export function failureKey(call: string, code: string, text: string): string {
  return digest([call, code, steady(text)]);
}

export class Repeats {
  readonly #failures = new Map<string, { call: string; turn: number; times: number }>();

  /**
   * Counts a failure and says how often it has now happened. The same failure twice in one answer counts once: the model
   * had not yet heard of the first.
   */
  failed(call: string, failure: string, turn: number): number {
    const before = this.#failures.get(failure);
    const times = before?.turn === turn ? before.times : (before?.times ?? 0) + 1;
    this.#failures.set(failure, { call, turn, times });
    return times;
  }

  /** The call has worked, so what failed before is over. */
  worked(call: string): void {
    for (const [failure, seen] of this.#failures) {
      if (seen.call === call) this.#failures.delete(failure);
    }
  }
}

function digest(parts: readonly unknown[]): string {
  return createHash("sha256").update(canonicalJson(parts)).digest("hex");
}

function normalized(value: unknown): unknown {
  if (typeof value === "string") return value.normalize("NFC");
  if (Array.isArray(value)) return value.map(normalized);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key.normalize("NFC"), normalized(item)]),
    );
  }
  return value;
}

const CHANGING: readonly [RegExp, string][] = [
  [/\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:[.,]\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g, "<time>"],
  [/\b\d\d:\d\d:\d\d(?:[.,]\d+)?\b/g, "<time>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>"],
  [/\b0x[0-9a-f]+\b/gi, "<address>"],
  [/\b\d+(?:[.,]\d+)?\s?(?:ns|µs|us|ms|s|sec|seconds?|min|minutes?)\b/g, "<duration>"],
  [/\b(pid|process|port)([ :=]+)\d+\b/gi, "$1$2<number>"],
  [/\s+/g, " "],
];

/** The error without times, durations, addresses and process numbers. Two failures that differ only there are the same. */
export function steady(text: string): string {
  let result = text.normalize("NFC");
  for (const [pattern, name] of CHANGING) result = result.replace(pattern, name);
  return result.trim();
}
