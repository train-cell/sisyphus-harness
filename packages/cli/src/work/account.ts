/**
 * Runs that nobody works on: the harness needs one where the kernel answers only for a run, or counts something for it. They stand in a session of
 * their own, whose model is `none`, so no list shows them as a task, and they are cancelled whatever has happened: a cancelled run is no task that
 * ended well or badly, so no account of real work counts it.
 */
import { type KernelClient, KernelError } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { NO_MODEL } from "../runs.ts";

type System = Pick<KernelClient, "call">;

/** A conversation in which nobody speaks. */
export async function ownSession(
  system: System,
  session_id: string,
  project_id?: string,
): Promise<void> {
  try {
    await system.call("ledger.session_get", { session_id });
  } catch (error) {
    if (!(error instanceof KernelError) || error.code !== "ERR_NOT_FOUND") throw error;
    await system.call("ledger.session_create", {
      command_id: `${session_id}.create`,
      ...{ session_id, surface: "cron", mode: "ask", model_profile: NO_MODEL },
      ...(project_id === undefined ? {} : { project_id }),
    });
  }
}

export async function endRun(system: System, run_id: string, reason: string): Promise<void> {
  try {
    await system.call("run.cancel", { command_id: `${run_id}.end`, run_id, reason });
  } catch (error) {
    // Somebody has ended it already.
    if (!(error instanceof KernelError) || error.code !== "ERR_INVALID_TRANSITION") throw error;
  }
}

/** What every such run says of itself: it has one check, because a run needs one, no file to write, and no model is asked. */
export const NO_WORK = {
  ...{ base_revision: null, contract_revision: 1, mode: "ask", editable_scope: [] },
  ...{ privacy: { local_only: true, allowed_providers: [] }, caps: {} },
} as const satisfies Partial<TaskContract>;
