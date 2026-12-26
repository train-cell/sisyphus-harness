/**
 * The numbers of §15 that `/metrics` shows from the spans of the runs of the last week (plan §15). The runs and their spans are read
 * from the kernel with the rights of the system; the sums and the means are the runtime's (`metricsOfRuns`), so no second one is written.
 */
import { metricsOf, metricsOfRuns } from "@harness/runtime";
import type { Io } from "../io.ts";
import { KernelDoor } from "../kernel.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The window of the numbers, in days. The page says the same number in its HELP lines. */
export const SPAN_DAYS = 7;
/** The newest runs of the window that are read; a computer with more runs says so in its numbers. */
const MOST_RUNS = 200;

export async function spanNumbersOf(io: Pick<Io, "env">, now: Date = new Date()) {
  const since = new Date(now.getTime() - SPAN_DAYS * 86_400_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
  const kernel = new KernelDoor(io.env);
  try {
    const system = await kernel.system();
    const { runs } = await system.call("run.list", { since, limit: MOST_RUNS });
    const perRun = [];
    for (const run of runs) {
      const spans = await system.call("ledger.query_trace", { trace_id: run.run_id });
      // A span whose attributes are not an object has none of the numbers, and the numbers say nothing of it.
      const rows = spans.map((span) => ({
        name: span.name,
        attributes: isObject(span.attributes) ? span.attributes : {},
      }));
      perRun.push(metricsOf(rows));
    }
    return { days: SPAN_DAYS, ...metricsOfRuns(perRun) };
  } finally {
    await kernel.close();
  }
}
