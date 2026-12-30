/** When a session is compacted without being asked, and who writes the summary. Both are flags (flags.ts). */
import type { ContextFlags } from "../flags.ts";
import type { CompactionPolicy, Room } from "../slots/reserve.ts";
import {
  type CompactionInput,
  type CompactionPorts,
  type CompactionResult,
  compact,
} from "./compact.ts";
import { type Complete, modelOrRules } from "./model-writer.ts";
import { extractSummary } from "./summary.ts";

export interface WhenFull {
  readonly flags: ContextFlags;
  readonly room: Room;
  readonly policy: CompactionPolicy;
  /** Asks the model that writes summaries. Without it, or without the flag, the rules write them. */
  readonly model?: Complete;
  /** Hears why the rules have written a summary for which the model was asked. */
  readonly onRules?: (code: string) => void;
}

/**
 * Compacts at the point of the policy, when the flag is on. A window that is full is compacted in every case, by the rules: the next request
 * would leave no room for its answer, and many servers then cut its beginning, where the rules and the goal stand. Null: it was not time.
 */
export async function compactWhenFull(
  when: WhenFull,
  input: CompactionInput,
  ports: Omit<CompactionPorts, "writer">,
): Promise<CompactionResult | null> {
  const { flags, room, policy, model, onRules } = when;
  const isOn = flags.isOn("compaction");
  if (room.left >= 0 && !(isOn && room.shouldCompact(policy))) return null;
  if (isOn) flags.fired("compaction");
  if (model === undefined || !isOn || !flags.isOn("model_summary")) {
    return { ...(await compact(input, { ...ports, writer: extractSummary })), summary: "rules" };
  }
  flags.fired("model_summary");
  return {
    ...(await compact(input, { ...ports, writer: modelOrRules(model, onRules) })),
    summary: "model",
  };
}
