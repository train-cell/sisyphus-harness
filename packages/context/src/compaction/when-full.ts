/** When a session is compacted without being asked, and who writes the summary. Both are flags (flags.ts). */
import type { ContextFlags } from "../flags.ts";
import type { CompactionPolicy, Room } from "../slots/reserve.ts";
import {
  type CompactionInput,
  type CompactionPorts,
  type CompactionResult,
  compact,
} from "./compact.ts";
import { type Complete, modelWriter } from "./model-writer.ts";
import { extractSummary } from "./summary.ts";

export interface WhenFull {
  readonly flags: ContextFlags;
  readonly room: Room;
  readonly policy: CompactionPolicy;
  /** Asks the model that writes summaries. Without it, or without the flag, the rules write them. */
  readonly model?: Complete;
}

/** Compacts at the point of the policy. Null: it was not time, or the flag is off. */
export async function compactWhenFull(
  when: WhenFull,
  input: CompactionInput,
  ports: Omit<CompactionPorts, "writer">,
): Promise<CompactionResult | null> {
  const { flags, room, policy, model } = when;
  if (!flags.isOn("compaction") || !room.shouldCompact(policy)) return null;
  flags.fired("compaction");
  if (model === undefined || !flags.isOn("model_summary")) {
    return { ...(await compact(input, { ...ports, writer: extractSummary })), summary: "rules" };
  }
  flags.fired("model_summary");
  return { ...(await compact(input, { ...ports, writer: modelWriter(model) })), summary: "model" };
}
