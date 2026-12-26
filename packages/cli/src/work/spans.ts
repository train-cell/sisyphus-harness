/** The spans of a run, as the kernel has them. */
import type { KernelClient, MethodResults } from "@harness/protocol";

/** An answer of more than 4 MiB is kept as a blob, and what the kernel keeps for a program that works for no run belongs to this project. */
const LARGE = { resolveLargeAnswer: { projectId: "home" } };

/** One run is one trace, so its ID is the ID of the trace. */
export const spansOf = (
  system: Pick<KernelClient, "call">,
  run_id: string,
): Promise<MethodResults["ledger.query_trace"]> =>
  system.call("ledger.query_trace", { trace_id: run_id }, LARGE);
