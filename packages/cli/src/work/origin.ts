/** Who has started this program, when it was not a person: the harness itself, by its clock, or because it works on itself or is measured (plan §10.1). */
import type { ContractTypes } from "@harness/protocol";
import { UsageError } from "../errors.ts";

type Origin = ContractTypes["OriginId"];

/** The one that starts the program says it here. A run of such an origin is no work of the person, so nothing is learned from it. */
export const ORIGIN = "HARNESS_ORIGIN";
const OURS: readonly Origin[] = ["cron_run", "evolve_trial", "growth_trial", "eval_run"];

/** What a new run says about itself. Without a word it is a run of the person. */
export function originIn(env: NodeJS.ProcessEnv): { readonly origin_id?: Origin } {
  const said = env[ORIGIN];
  if (said === undefined || said === "") return {};
  const origin_id = OURS.find((one) => one === said);
  if (origin_id === undefined)
    throw new UsageError(`${ORIGIN} is ${said}, and it can be ${OURS.join(", ")}`);
  return { origin_id };
}
