/**
 * The first message after a compaction. The ten pinned fields stand in it word for word, as one line of canonical JSON,
 * outside of the summary (plan H6). It is read back to check that nothing was lost on the way.
 */
import { canonicalJson, parseStrict } from "@harness/protocol";
import type { ContextMessage } from "../messages.ts";
import { textOf } from "../messages.ts";
import type { PinnedState } from "../state.ts";

const FIRST = /^<session_state epoch="(\d{1,9})">\n([^\n]*)\n<\/session_state>\n/;
const LEAD =
  "This is the state of the session. It holds, also where the summary below says something else.";

export interface StateMessage {
  readonly epoch: number;
  /** The JSON exactly as it stands in the message. */
  readonly pinnedText: string;
  readonly summary: string;
}

export function stateMessage(
  epoch: number,
  pinned: PinnedState,
  summary: string,
  timestamp: number,
): ContextMessage {
  const content = `<session_state epoch="${epoch}">\n${canonicalJson(pinned)}\n</session_state>\n${LEAD}\n\n${summary}`;
  return { role: "user", content, timestamp };
}

/** Null for any message that no compaction wrote. */
export function readStateMessage(message: ContextMessage | undefined): StateMessage | null {
  if (message?.role !== "user") return null;
  const text = textOf(message);
  const found = FIRST.exec(text);
  if (found === null) return null;
  return {
    epoch: Number(found[1]),
    pinnedText: found[2] as string,
    summary: text.slice(found[0].length).replace(`${LEAD}\n\n`, ""),
  };
}

/** The fields that a state message holds. Text that cannot be read holds none, so every field is reported as lost. */
export function heldFields(state: StateMessage | null): Record<string, unknown> {
  if (state === null) return {};
  try {
    const value: unknown = parseStrict(state.pinnedText);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {}; // intentionally ignored: the caller reports every field as lost
  }
}
