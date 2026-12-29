/** An account of the harness: a run that holds the money of a trial, and in which no program ever works. */
import { setTimeout as sleep } from "node:timers/promises";
import type { KernelClient } from "@harness/protocol";
import { contractOf } from "../../../runtime/test/support/contract.ts";

export const ACCOUNT_SESSION = "evolve-engine";

/** What the engine of learning makes for a trial (`python/harness_evolve/propose/runs.py`). It is there when the kernel would give it away. */
export async function openAccount(
  system: Pick<KernelClient, "call">,
  run_id: string,
  goal: string,
  { project_id = "harness", session_id = ACCOUNT_SESSION } = {},
): Promise<void> {
  const project = { project_id, root: process.cwd(), display_name: "harness" };
  await system.call("ledger.session_create", {
    ...{ command_id: `${run_id}.session`, session_id },
    ...{ project_id: project.project_id, surface: "cron", mode: "ask", model_profile: "none" },
  });
  await system.call("run.submit", {
    command_id: `${run_id}.submit`,
    contract: contractOf({
      ...{ run_id, session_id, project, goal, mode: "ask" },
      ...{ editable_scope: [], tool_classes: [] },
    }),
  });
  for (let looks = 0; looks < 80; looks += 1) {
    if ((await system.call("run.review", { run_id })).is_lost) return;
    await sleep(250);
  }
  throw new Error("the kernel does not say that nobody works on this run");
}
