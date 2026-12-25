/** A run in the real kernel: its session, its contract, its worker. */
import { KernelClient } from "@harness/protocol";
import {
  keepSecrets,
  makeHome,
  type RunningKernel,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { contractOf } from "./task.ts";

export interface KernelHome {
  readonly home: string;
  readonly kernel: RunningKernel;
  readonly system: KernelClient;
  readonly owner: KernelClient;
}

export async function kernelHome({ keepsSecrets = false } = {}): Promise<KernelHome> {
  const home = await makeHome();
  if (keepsSecrets) keepSecrets(home);
  const kernel = await startKernel(home);
  const system = await KernelClient.connect({ appHome: home, as: "system" });
  const owner = await KernelClient.connect({ appHome: home, as: "owner" });
  return { home, kernel, system, owner };
}

/** Submits a run in a session of its own. */
export async function submit(
  system: KernelClient,
  runId: string,
  extra: Partial<TaskContract> = {},
): Promise<{ contract: TaskContract; grant: RunGrant }> {
  const session = await system.call("ledger.session_create", {
    surface: "tui",
    mode: "accept_edits",
    model_profile: "replay",
    project_id: "demo",
  });
  const contract = contractOf({ run_id: runId, session_id: session.session_id, ...extra });
  return { contract, grant: await system.call("run.submit", { contract }) };
}

/** The run of a lost worker. The kernel first waits a while for the old one to come back. */
export async function takeOver(system: KernelClient, runId: string): Promise<RunGrant> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      return await system.call("run.take_over", { run_id: runId });
    } catch (error) {
      const alive = (error as { code?: unknown }).code === "ERR_WORKER_ALIVE";
      if (!alive || Date.now() > until) throw error;
      await new Promise((done) => setTimeout(done, 100));
    }
  }
}
