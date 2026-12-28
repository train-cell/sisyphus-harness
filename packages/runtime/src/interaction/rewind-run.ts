/**
 * The run of a rewind. Its record holds the changes, as that of any run does, but it is no work that somebody has asked a model for: its
 * goal is a line of the program. So whoever reads goals as the words of a person has to pass it over.
 *
 * The same rule stands in `crates/harness-ledger/src/observe/lineage.rs`.
 */
import type { TaskContract } from "../loop/ports.ts";

const TARGET = "rewind";

/**
 * The one check is the person's yes. The run has no tool and writes no file of its own. Its privacy is that of the run that it takes back: a
 * conversation with one run that may not leave this computer stays here whole.
 */
export const rewindContract = (
  of: Pick<TaskContract, "run_id" | "session_id" | "project" | "goal" | "privacy">,
): TaskContract => ({
  ...of,
  base_revision: null,
  contract_revision: 1,
  acceptance_checks: [
    {
      check_id: "person",
      kind: "person",
      description: "the person asked for this rewind",
      target: TARGET,
      required: true,
    },
  ],
  mode: "ask",
  editable_scope: [],
  tool_classes: [],
  caps: {},
});

/** Told by what the run may do and by its check. A person can type any goal. */
export const isRewindRun = ({
  acceptance_checks: checks,
  tool_classes,
}: Pick<TaskContract, "acceptance_checks" | "tool_classes">): boolean =>
  tool_classes.length === 0 &&
  checks.some(({ kind, target }) => kind === "person" && target === TARGET);
