/**
 * What a model thought in one turn, as far as its provider tells it (plan §7.3, H12). The record has it already, because some providers want it
 * back with the next request. Nothing here is asked of anybody.
 */
import type { KernelClient } from "@harness/protocol";
import { SessionTrees } from "@harness/runtime";
import { byForm } from "@harness/tools";
import { cleaned } from "../show/talk.ts";
import type { Told } from "./turns.ts";

export interface Thought {
  readonly text: string;
  /** Pieces that the provider has closed: it alone knows what they say. */
  readonly closed: number;
}

/** Null when the model told of no thinking in this turn. */
export async function thoughtOf(
  system: KernelClient,
  { run, story }: Pick<Told, "run" | "story">,
  turn: number,
): Promise<Thought | null> {
  const trees = new SessionTrees(system);
  const tree = await trees.read(run.session_id);
  const index = (story.follows?.turn ?? 0) + turn;
  const words: string[] = [];
  let closed = 0;
  for (const { run_id, entry } of tree.nodes) {
    if (run_id !== run.run_id || entry.role !== "assistant" || entry.turn_index !== index) continue;
    const message = await trees.messageAt(tree, entry.entry_id);
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "thinking") continue;
      if (part.redacted !== true && part.thinking.trim() !== "") words.push(part.thinking);
      else if (part.redacted === true || (part.thinkingSignature ?? "") !== "") closed += 1;
    }
  }
  if (words.length + closed === 0) return null;
  // The kernel takes out the keys that it stores. Others have only their form, and a model repeats what it has read.
  return { text: (await cleaned(system, words)).map(byForm).join("\n\n"), closed };
}
