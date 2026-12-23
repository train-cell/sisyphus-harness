/**
 * The two hooks around a compaction. `packages/context` calls `onStep` at each step and waits for it. At the first step nothing is
 * stored yet, so a refusal leaves the conversation as it was. The last step comes after the new one is in the record.
 */
import type { TaskContract } from "@harness/runtime";
import { HookError } from "./errors.ts";
import type { RunHooks } from "./hooks.ts";
import { eventInput } from "./run.ts";

export function compactionSteps(
  hooks: RunHooks,
  contract: TaskContract,
  turn: number,
  signal: AbortSignal,
): (step: string) => Promise<void> {
  return async (step) => {
    if (step === "started") {
      const input = eventInput("PreCompact", contract, { turn });
      const { verdict, reason } = await hooks.dispatch(input, signal, turn);
      if (verdict !== "allow") {
        throw new HookError("ERR_HOOK_DENIED", `the session is not compacted: ${reason}`);
      }
    }
    if (step === "recorded") {
      await hooks.tell(eventInput("PostCompact", contract, { turn }), signal, turn);
    }
  };
}
