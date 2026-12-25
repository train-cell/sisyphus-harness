/**
 * The IDs of spans (plan §15). A child names its parent before the parent is written, so an ID comes from the run and the
 * turn (or the call) alone, always in the same way. The table of spans has one key for all runs, so the run is in every ID.
 */
import { createHash } from "node:crypto";

/** A digest of the parts, so that the ID fits the contract `Id` (128 characters) for any run ID, however long it is. */
function spanIdOf(...parts: readonly string[]): string {
  // Each part is written with its length, so no two lists of parts make the same text.
  const text = parts.map((part) => `${part.length}:${part}`).join("|");
  return `span-${createHash("sha256").update(text).digest("hex").slice(0, 32)}`;
}

/** The span of turn `turn` of run `runId`. A turn has no parent. */
export function turnSpanId(runId: string, turn: number): string {
  return spanIdOf("turn", runId, String(turn));
}

/** The span of one tool call. The model gives each call an ID that is unique only within its answer, so the turn is part of it. */
export function toolSpanId(runId: string, turn: number, callId: string): string {
  return spanIdOf("tool", runId, String(turn), callId);
}

/** The span with the number `sequence` in the run, for a span that has no other key (a model attempt, a note). */
export function sequenceSpanId(runId: string, sequence: number): string {
  return spanIdOf("span", runId, String(sequence));
}
