/** A run in the real kernel: its session, its contract, its worker. */
import { join } from "node:path";
import { type ContractTypes, KernelClient } from "@harness/protocol";
import {
  keepSecrets,
  kernelBinary,
  linkedKernel,
  makeHome,
  type RunningKernel,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { contractOf } from "./contract.ts";
import { sealedCheckout } from "./sealed-checkout.ts";

type RunEvent = ContractTypes["RunEvent"];

export interface KernelHome {
  readonly home: string;
  readonly kernel: RunningKernel;
  readonly system: KernelClient;
  readonly owner: KernelClient;
}

/**
 * With `isLinked` the programs of this kernel are links in the folder `programs` beside the home, and a test can take one away. With
 * `isSealed` the kernel belongs to a small sealed checkout beside the home (`checkout`). `starts` names another program that starts this kernel, such as
 * one with a wall around it; it may write it into the folder beside the home.
 */
export async function kernelHome({
  isLinked = false,
  isSealed = false,
  keepsSecrets = false,
  starts,
}: {
  readonly isLinked?: boolean;
  readonly isSealed?: boolean;
  readonly keepsSecrets?: boolean;
  readonly starts?: (kernel: string, beside: string) => string;
} = {}): Promise<KernelHome> {
  const home = await makeHome();
  if (keepsSecrets) keepSecrets(home);
  const program = isSealed
    ? sealedCheckout(join(home, "..", "checkout")).program
    : isLinked
      ? await linkedKernel(join(home, "..", "programs"))
      : undefined;
  const own = starts?.(program ?? kernelBinary(), join(home, "..")) ?? program;
  const kernel = await startKernel(home, undefined, own);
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
    project_id: extra.project?.project_id ?? "demo",
  });
  const contract = contractOf({ run_id: runId, session_id: session.session_id, ...extra });
  return { contract, grant: await system.call("run.submit", { contract }) };
}

/** Every event of a run, from the record of the kernel. */
export async function eventsOf(system: KernelClient, run_id: string): Promise<RunEvent[]> {
  const all: RunEvent[] = [];
  for (let after_seq = 0; ; ) {
    const { events, last_seq, head_seq } = await system.call("run.events", {
      run_id,
      after_seq,
      // An event of a change is up to 64 KiB, and one answer is up to 4 MiB: 40 events are never too many for one line.
      limit: 40,
    });
    all.push(...events);
    if (last_seq >= head_seq || events.length === 0) return all;
    after_seq = last_seq;
  }
}

/** The words that a session has from one role, in the order in which they came. */
export async function saidIn(
  system: KernelClient,
  { session_id, project_id = "demo" }: { session_id: string; project_id?: string },
  role: string,
): Promise<string[]> {
  const { nodes } = await system.call("ledger.session_entries", {
    ...{ session_id, after: 0, limit: 1000 },
  });
  const texts: string[] = [];
  for (const { entry } of nodes.filter((node) => node.entry.role === role)) {
    const blob = { sha256: entry.content_sha256, project_id };
    const { data_hex } = await system.call("store.get_blob", blob);
    texts.push(Buffer.from(data_hex, "hex").toString("utf8"));
  }
  return texts;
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
