/** The place of a run that has ended and is not free yet: its last command does not listen to the first signal and writes on for a while. */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type ContractTypes, KernelClient } from "@harness/protocol";
import { KernelRunStore, type RunGrant } from "@harness/runtime";
import { expect } from "vitest";
import type { KernelHome } from "../../../runtime/test/support/kernel-run.ts";

type Receipt = ContractTypes["ResultReceipt"];

const UNKNOWN: Receipt["usage"] = {
  ...{ input_uncached_tokens: null, input_cached_tokens: null },
  ...{ output_tokens: null, cost_usd: null },
};

const STUBBORN = "trap '' TERM; while :; do echo a >> src/log; sleep 0.1; done";

/** How often the command has written. */
export function linesIn(root: string): number {
  try {
    return readFileSync(join(root, "src", "log"), "utf8").split("\n").length - 1;
  } catch {
    return 0; // intentionally ignored: it has not begun to write
  }
}

/** Begins the command with the yes of the owner, and comes back when it writes. */
export async function writesOn(
  { home, system, owner }: KernelHome,
  root: string,
  run_id: string,
): Promise<void> {
  mkdirSync(join(root, "src"), { recursive: true });
  const before = linesIn(root);
  const { lease_epoch } = await system.call("run.get", { run_id });
  const command = { shell: STUBBORN };
  const asked = {
    ...{ run_id, lease_epoch, wall_ms: 60_000 },
    request: { permission: "process_exec", tool_class: "shell", command },
  } as const;
  const { approval } = await system.call("trust.approval_create", asked);
  const { approval_id, decision_revision } = approval;
  await owner.call("trust.approval_resolve", {
    ...{ approval_id, decision: "approved", decided_by: { kind: "owner", id: "owner" } },
    ...{ decided_by_surface: "tui", decision_revision, decided_utc: new Date().toISOString() },
  });
  // A connection of its own: the kernel answers the calls of one connection in turn, and this one takes as long as the command.
  const worker = await KernelClient.connect({ appHome: home, as: "system" });
  worker
    .call("trust.run_sandboxed", { ...asked, approval_id }, { deadlineMs: 120_000 })
    .catch(() => undefined) // intentionally ignored: its run ends under it, and the record says what became of it
    .finally(() => worker.close());
  await expect.poll(() => linesIn(root), { timeout: 60_000 }).toBeGreaterThan(before + 2);
}

/** Ends a run as its worker does. The kernel answers when the last command of the run has ended, but the run has its end before that. */
export async function ends(
  at: KernelHome,
  grant: RunGrant,
  terminal_state: "failed" | "cancelled",
  state_reason: string,
  usage: Receipt["usage"] = UNKNOWN,
): Promise<Receipt> {
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  try {
    const { run_id, created_at, contract } = grant.run;
    await store.append({ type: "status", payload: {}, nextState: "running" });
    const { openEffects, approvals } = await store.account();
    return await store.finish({
      ...{ run_id, terminal_state, state_reason },
      ...{ checks: [], evidence: [], corrections: [], rollback_available: false },
      ...{ approvals: [...approvals], outstanding_effects: [...openEffects] },
      ...{ base_revision: contract.base_revision, started_utc: created_at },
      finished_utc: new Date().toISOString(),
      usage,
    });
  } finally {
    await store.close();
  }
}

/** The receipt of a run that has ended, also while its last command still writes. */
export async function receiptOf({ system }: KernelHome, run_id: string): Promise<Receipt> {
  for (;;) {
    const { receipt } = await system.call("run.receipt", { run_id });
    if (receipt !== null) return receipt;
    await new Promise((done) => setTimeout(done, 10));
  }
}
