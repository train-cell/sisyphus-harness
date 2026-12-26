/** Two spans that are together more than the 4 MiB of one answer of the kernel: whoever reads the trace has to fetch the rest of it. */
import type { KernelClient } from "@harness/protocol";

export async function writesLargeTrace(system: KernelClient, trace_id: string): Promise<void> {
  for (const [index, letter] of ["α", "β"].entries())
    await system.call("ledger.write_span", {
      ...{ trace_id, name: "harness.tool.exec", status: "OK", events: [] },
      ...{ start_ns: index, end_ns: index + 1 },
      attributes: { text: letter.repeat(1_200_000) },
    });
}
