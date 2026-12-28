/** One agent below a run that reads the project, says something about it and changes nothing. */
import type { Ended, Step } from "@harness/orchestrator";
import { newRunId } from "../work/begin.ts";
import { type HandsOptions, KernelHands } from "./hands.ts";
import { Rooms } from "./room-for.ts";

export type LookOptions = Pick<
  HandsOptions,
  "around" | "env" | "system" | "lead" | "worker" | "planner"
> &
  Partial<Pick<HandsOptions, "guard" | "tell" | "caps" | "until" | "kinds" | "seesOnlyItsGoal">>;

/** Until when a run may work, or null without a limit. */
export function endOf({ created_at, contract }: LookOptions["lead"]): number | null {
  const { max_wall_ms } = contract.caps;
  return max_wall_ms === undefined ? null : Date.parse(created_at) + max_wall_ms;
}

export function oneLook(
  options: LookOptions,
  step: Step,
  signal: AbortSignal,
  run_id = newRunId(),
): Promise<Ended> {
  const hands = new KernelHands({
    ...{ until: endOf(options.lead), rooms: new Rooms(options.system), talk: null },
    // The agent may change nothing, and the hooks see each of its calls.
    guard: { start: async (errand) => errand, stop: async () => undefined },
    tell: async () => undefined,
    ...options,
  });
  const listening = { began: async () => undefined, answered: () => undefined };
  return hands.work({ ...step, run_id }, listening, signal);
}
