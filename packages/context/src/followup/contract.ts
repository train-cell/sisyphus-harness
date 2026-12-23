/**
 * The contract of the run that a follow-up starts. It is the contract of the task that is open, letter by letter, and it can
 * only get narrower here (plan H4 step 2: neither a memory nor a plan extends authority).
 */
import { type ContractTypes, decode } from "@harness/protocol";

type TaskContract = ContractTypes["TaskContract"];

/** Classes that look at things and change none. */
const LOOKING: ReadonlySet<ContractTypes["ToolClass"]> = new Set(["read", "search"]);

/**
 * Whether the host allows this run to change anything (`write_authorized` of plan H6). Only the contract says it. No text
 * of a message, a file or a model is asked.
 */
export function writeAuthorized(contract: TaskContract): boolean {
  return (
    contract.mode !== "plan" &&
    contract.editable_scope.length > 0 &&
    contract.tool_classes.some((tool) => !LOOKING.has(tool))
  );
}

export interface NextRun {
  readonly runId: string;
  /** What the user wrote. It is added to the goal, so that the goal says what the task is about. */
  readonly message: string;
  /** The user took the right to change anything away. */
  readonly readOnly?: boolean;
}

/** The contract for the next run of the same task. A run that only read goes on only reading. */
export function continueContract(active: TaskContract, next: NextRun): TaskContract {
  const narrow = next.readOnly === true && writeAuthorized(active);
  return decode("TaskContract", {
    ...active,
    run_id: next.runId,
    goal: `${active.goal}\n\n${next.message}`,
    ...(narrow
      ? {
          contract_revision: active.contract_revision + 1,
          mode: "plan",
          editable_scope: [],
          tool_classes: active.tool_classes.filter((tool) => LOOKING.has(tool)),
        }
      : {}),
  });
}
