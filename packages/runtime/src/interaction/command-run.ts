/**
 * The run of a command that the person has typed with `!` (M1.9). It is a run like every other one, with a record, rules and a receipt, but it is
 * no work that somebody has asked a model for: its goal is a line for a shell. So whoever reads goals as the words of a person, or counts how well
 * a model works, has to pass it over.
 *
 * The same rule stands in `crates/harness-ledger/src/observe/lineage.rs`.
 */
import type { TaskContract } from "../loop/ports.ts";
import { isRewindRun } from "./rewind-run.ts";

const TARGET = "command";

/**
 * Its one check is the end of the command, and it has no other tool. With `isKept` the model does not hear of it (`!!`). Its privacy is that of its
 * conversation: one run that may not leave this computer would keep every word of the others from a search somewhere else.
 */
export const commandContract = (
  of: Pick<
    TaskContract,
    "run_id" | "session_id" | "project" | "goal" | "mode" | "editable_scope" | "privacy"
  > & { readonly isKept: boolean },
): TaskContract => {
  const { isKept, ...given } = of;
  return {
    ...given,
    base_revision: null,
    contract_revision: 1,
    acceptance_checks: [
      {
        check_id: "person",
        kind: "person",
        description: isKept ? KEPT : "the person ran this command",
        target: TARGET,
        required: true,
      },
    ],
    tool_classes: ["shell"],
    caps: {},
  };
};
const KEPT = "the person ran this command and keeps it from the model";

type Told = Pick<TaskContract, "acceptance_checks" | "tool_classes">;

/** Told by what the run may do and by its check. A person can type any goal. */
export const isCommandRun = ({ acceptance_checks: checks, tool_classes }: Told): boolean =>
  tool_classes.length === 1 &&
  tool_classes[0] === "shell" &&
  checks.some(({ kind, target }) => kind === "person" && target === TARGET);

/** Whether the person keeps this command from the model. */
export const isKeptCommand = (run: Told): boolean =>
  isCommandRun(run) && run.acceptance_checks.some(({ description }) => description === KEPT);

/** A run in which nobody has asked a model for anything: a rewind, or a command of the person. */
export const asksNoModel = (run: Told): boolean => isRewindRun(run) || isCommandRun(run);
