/** The list of steps of a run: it stands in the record of the run and nowhere else, so whoever goes on with the run finds it there (plan §7.2). */
import type { KernelClient } from "@harness/protocol";
import type { NewEvent } from "@harness/runtime";
import type { StepOfRun, StepsDesk } from "@harness/tools";
import { eventsOf } from "../runs.ts";
import { STEPS, stepsIn } from "../show/steps.ts";

export interface StepsOfRun {
  readonly system: Pick<KernelClient, "call">;
  readonly run_id: string;
  readonly tell: (event: NewEvent) => Promise<unknown>;
}

export function stepsDesk({ system, run_id, tell }: StepsOfRun): StepsDesk {
  let kept: readonly StepOfRun[] | null = null;
  return {
    async read() {
      if (kept !== null) return kept;
      let last: readonly StepOfRun[] = [];
      for await (const { payload } of eventsOf(system, run_id)) last = stepsIn(payload) ?? last;
      kept = last;
      return last;
    },
    async write(steps) {
      await tell({
        type: "status",
        payload: { phase: STEPS, steps: steps.map((one) => ({ ...one })) },
      });
      kept = steps;
    },
  };
}
