/**
 * What a whole task has taken (plan §11.1, §11.3). The receipt of a run counts the agents that worked while it did. Whoever failed before
 * another model took the task over, and whoever looked at the change afterwards, has a receipt of its own, and a comparison needs them all.
 */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { totalUse } from "@harness/runtime";
import { runsOfTask } from "../runs.ts";
import { storyOf } from "./story.ts";

type Usage = ContractTypes["Usage"];

export interface TaskUse {
  readonly runs: number;
  /** Answers of a model. Null when a program of somebody else did a part, because nobody knows how often it asked one. */
  readonly turns: number | null;
  /** Calls of a tool that had no good end, also those that were refused or cut off. Null for the same reason. */
  readonly tool_errors: number | null;
  /** What one part of the task does not know, the whole does not know either: it is null then, and never zero. */
  readonly usage: Usage;
}

const UNKNOWN: Usage = {
  input_uncached_tokens: null,
  input_cached_tokens: null,
  output_tokens: null,
  cost_usd: null,
};

export async function useOfTask(
  kernel: Pick<KernelClient, "call">,
  run_id: string,
): Promise<TaskUse> {
  const runs = await runsOfTask(kernel, run_id);
  const stories = await Promise.all(runs.map((run) => storyOf(kernel, run.run_id)));
  const isKnown = stories.every(({ outside }) => outside === null);
  const turns = stories.flatMap((story) => story.turns);
  const failed = turns.flatMap(({ calls }) => calls).filter(({ ok }) => ok !== true);
  const own = runs.filter(({ isInReceiptAbove }) => !isInReceiptAbove);
  return {
    runs: runs.length,
    turns: isKnown ? turns.filter(({ usage }) => usage !== null).length : null,
    tool_errors: isKnown ? failed.length : null,
    usage: totalUse(own.map(({ receipt }) => receipt?.usage ?? UNKNOWN)),
  };
}
