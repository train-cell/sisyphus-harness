/** The checks of the program, which run their commands in the kernel. */
import type { TaskContract } from "@harness/runtime";
import { CommandChecks } from "../../../cli/src/work/checks.ts";
import type { KernelAccess } from "../../src/kernel/access.ts";
import type { Approver } from "../../src/run/approver.ts";

/** stands in: a person who is not there. A check that the rules allow asks nobody, and one that asks is a mistake in the test. */
const NOBODY: Approver = {
  ask: async ({ summary }) => ({ yes: false, reason: `nobody is here to answer about ${summary}` }),
};

export const checksOf = (contract: TaskContract, kernel: KernelAccess): CommandChecks =>
  new CommandChecks({
    ...{ contract, kernel, approver: NOBODY, triage: null, goal: null },
    // Every check of these tests is one that has to pass, and the question is only about the others.
    hasChanged: async () => true,
  });

/** A check by a command, which has to pass. */
export const commandCheck = (target: string): TaskContract["acceptance_checks"][number] => ({
  ...{ check_id: "named-1", kind: "command", description: target, target, required: true },
});
