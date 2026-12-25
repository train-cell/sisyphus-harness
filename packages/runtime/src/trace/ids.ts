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

/**
 * The span of turn `turn` of run `runId`, written by the worker of lease `epoch`. A turn has no parent. A worker that takes the
 * run over writes its own turn span, so the first worker's rows are never refused; a metric counts a turn once (see metrics).
 */
export function turnSpanId(runId: string, epoch: number, turn: number): string {
  return spanIdOf("turn", runId, String(epoch), String(turn));
}

/**
 * The span of one tool call. The model gives each call an ID that is unique only within its answer, so the turn is part of it,
 * and the epoch of the worker, so that a worker that takes the run over never makes the same ID as the one before it.
 */
export function toolSpanId(runId: string, epoch: number, turn: number, callId: string): string {
  return spanIdOf("tool", runId, String(epoch), String(turn), callId);
}

/**
 * A span of a turn that has no other key: a model attempt, or a span of another name. `index` counts them within the turn of one
 * worker, and `epoch` tells the workers of one run apart.
 */
export function childSpanId(
  runId: string,
  epoch: number,
  turn: number,
  kind: string,
  index: number,
): string {
  return spanIdOf("child", runId, String(epoch), String(turn), kind, String(index));
}
