import type { KernelClient, UsedParts } from "@harness/protocol";

/** What the observer hears of a run. It reads the oldest ones first and goes on from there, as the engine does. */
export async function heardOf(
  system: Pick<KernelClient, "call">,
  run_id: string,
): Promise<UsedParts | null | undefined> {
  for (;;) {
    const { after, through, runs } = await system.call("ledger.observe", { limit: 20 });
    const found = runs.find((one) => one.run_id === run_id);
    if (found !== undefined) return found.used;
    if (runs.length === 0) throw new Error(`nobody hears of ${run_id}`);
    await system.call("ledger.keep_findings", { after, through, events: [] });
  }
}
