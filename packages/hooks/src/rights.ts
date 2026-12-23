/**
 * The second look at a call that a hook has changed (plan H5, §6.2). The rules judge the call of the model and the changed one,
 * without asking anybody. A hook may make a call smaller. When the changed call needs more than the first one did, a person
 * has to say yes, or it is refused.
 */
import type { ContractTypes, KernelClient, MethodParams, MethodResults } from "@harness/protocol";
import { HookError } from "./errors.ts";

export type HookInput = ContractTypes["HookInput"];
export type ActionRequest = MethodParams["trust.check_permission"]["request"];
/** What the rules say about a call. */
export type Right = Pick<
  MethodResults["trust.check_permission"],
  "verdict" | "answered_by" | "ring" | "reason"
>;

export interface Recheck {
  /** What is wrong with the arguments for this tool, or null when they fit. */
  misfit(input: HookInput): string | null;
  right(input: HookInput, signal: AbortSignal): Promise<Right>;
}

const VERDICTS = ["allow", "ask", "deny"];
const ANSWERERS = [null, "review", "person"];
const RINGS = [null, "ring_2b", "ring_3", "ring_0"];

/** As `Decision::stricter` in the kernel: the verdict, then who may answer, then the ring. */
function weight({ verdict, answered_by, ring }: Right): readonly number[] {
  return [VERDICTS.indexOf(verdict), ANSWERERS.indexOf(answered_by), RINGS.indexOf(ring)];
}

/** Whether the first needs more than the second. */
export function needsMore(one: Right, other: Right): boolean {
  const other_ = weight(other);
  for (const [index, mine] of weight(one).entries()) {
    const difference = mine - (other_[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

/**
 * Asks the kernel. `requestsOf` says what a call would do, and the tool knows that. A call that names nothing is refused, because then
 * nobody has judged it.
 */
export function kernelRights(
  client: KernelClient,
  runId: string,
  requestsOf: (input: HookInput) => Promise<readonly ActionRequest[]>,
): Recheck["right"] {
  return async (input, signal) => {
    let worst: Right | null = null;
    for (const request of await requestsOf(input)) {
      const right = await client.call(
        "trust.check_permission",
        { run_id: runId, request },
        { signal },
      );
      if (worst === null || needsMore(right, worst)) worst = right;
    }
    if (worst === null)
      throw new HookError("ERR_HOOK_RIGHTS", "the call does not say what it needs");
    return worst;
  };
}
