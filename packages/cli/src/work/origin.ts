/** Who has started this program, when it was not a person: the harness itself, by its clock, or because it works on itself or is measured (plan §10.1). */
import type { ContractTypes } from "@harness/protocol";
import { UsageError } from "../errors.ts";

type Origin = ContractTypes["OriginId"];

/** The one that starts the program says it here. A run of such an origin is no work of the person, so nothing is learned from it. */
export const ORIGIN = "HARNESS_ORIGIN";
const OURS: readonly Origin[] = ["cron_run", "evolve_trial", "growth_trial", "eval_run"];

/** Set for each attempt of a measurement. The baseline of a trial is a run like one of a person, and yet nobody waits for it. */
export const NOBODY_WAITS = "HARNESS_NOBODY_WAITS";
/** Whether the harness has begun this by itself, so that it gives way to what a person does with the computer. */
export const isInBackground = (env: NodeJS.ProcessEnv): boolean =>
  originIn(env).origin_id !== undefined || env[NOBODY_WAITS] === "1";

/** What a new run says about itself. Without a word it is a run of the person. */
export function originIn(env: NodeJS.ProcessEnv): { readonly origin_id?: Origin } {
  const said = env[ORIGIN];
  if (said === undefined || said === "") return {};
  const origin_id = OURS.find((one) => one === said);
  if (origin_id === undefined)
    throw new UsageError(`${ORIGIN} is ${said}, and it can be ${OURS.join(", ")}`);
  return { origin_id };
}
