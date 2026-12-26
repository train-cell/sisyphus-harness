/** The spans of the newest run of a workshop, as the kernel gives them. */
import type { Workshop } from "../support/workshop.ts";

export interface Span {
  readonly span_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly start_ns: number;
  readonly end_ns: number;
  readonly status: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

export async function lastSpans(shop: Workshop): Promise<Span[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 1 });
  const trace_id = runs[0]?.run_id ?? "";
  return (await shop.at.system.call("ledger.query_trace", { trace_id })) as unknown as Span[];
}
