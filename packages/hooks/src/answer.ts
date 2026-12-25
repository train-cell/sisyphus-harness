/** Reads the answer of one hook. Only its standard output counts, only as one JSON object, and only in the form of the contract. */
import { type ContractTypes, decode, MAX_OUTPUT_BYTES, parseStrict } from "@harness/protocol";
import { codeOf, messageOf } from "./errors.ts";
import { canChange, canRefuse, type HookEvent } from "./events.ts";
import type { HookEnd } from "./runner.ts";

export type HookDecision = ContractTypes["HookDecision"];
export type HookStatus = ContractTypes["HookStatus"];

export interface Heard {
  readonly status: HookStatus;
  /** Null when there is no answer that counts. */
  readonly decision: HookDecision | null;
  /** What went wrong, for people. Null when nothing did. */
  readonly problem: string | null;
}

export const failed = (status: Exclude<HookStatus, "ok">, problem: string): Heard => ({
  status,
  decision: null,
  problem,
});

export function readAnswer(event: HookEvent, given: HookEnd): Heard {
  const { end, code, output, isRedacted, outputBytes } = given;
  if (end === "deadline") return failed("timeout", "it did not answer in time");
  if (end === "output_limit" || output === null) {
    return failed("invalid", `it wrote ${outputBytes} bytes, more than ${MAX_OUTPUT_BYTES}`);
  }
  if (end !== "exited" || code !== 0) {
    const how =
      end === "exited" ? `with the exit code ${code}` : `by ${end} ${code ?? ""}`.trimEnd();
    return failed("crash", `it ended ${how}`);
  }
  if (isRedacted) return failed("invalid", "a stored secret stood in its answer");
  let decision: HookDecision;
  try {
    decision = decode("HookDecision", parseStrict(output, MAX_OUTPUT_BYTES));
  } catch (error) {
    return failed("invalid", `its answer cannot be used: ${codeOf(error)}: ${messageOf(error)}`);
  }
  const problem = misplaced(event, decision);
  return problem === null
    ? { status: "ok", decision, problem }
    : { status: "invalid", decision, problem };
}

/** What the contract allows by itself and this event does not. */
function misplaced(event: HookEvent, { action, changed_arguments }: HookDecision): string | null {
  if (action === "modify" && !canChange(event)) return `nothing can be changed at ${event}`;
  if (action === "modify" && changed_arguments === undefined) {
    return "it changes the arguments and does not say into what";
  }
  if (action !== "modify" && changed_arguments !== undefined) {
    return `it has changed arguments and says ${action}`;
  }
  if ((action === "deny" || action === "ask") && !canRefuse(event)) {
    return `${event} has happened already, so it cannot say ${action}`;
  }
  return null;
}
