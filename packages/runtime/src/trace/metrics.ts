/**
 * The numbers of §15 that the page of `/metrics` shows, made from the stored spans (plan §15). The page writes them; this
 * function only reads. A number that the spans do not hold is null: nothing is counted as zero that was never measured.
 */

/** The part of a stored span that the numbers need. */
export interface SpanRow {
  readonly name: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** A sum and a count of measured values. The count is how many were measured, not how many attempts there were. */
export interface Measured {
  readonly count: number;
  readonly sum: number;
}

export interface TraceMetrics {
  /** Turns: one for each turn number of a run. A turn that a worker wrote again after a takeover counts once. */
  readonly harness_turns_total: number;
  /** Times to the first piece, in seconds, over the attempts that measured one. */
  readonly harness_llm_ttft_seconds: Measured;
  /** Decode speeds in tokens per second, over the attempts that measured one. */
  readonly harness_llm_decode_tps: Measured;
  /** Null: this branch does not write `harness.tokenizer.count` yet, so there is nothing to compare the count with. */
  readonly harness_tokenizer_mape_ratio: number | null;
  /** Null: this branch does not write `harness.compaction` yet, so there is no recall check to count. */
  readonly harness_compaction_recall_ratio: number | null;
}

/** Adds up the numbers of the spans of one or more traces. */
export function metricsOf(spans: readonly SpanRow[]): TraceMetrics {
  const ttft = { count: 0, sum: 0 };
  const decode = { count: 0, sum: 0 };
  const turns = new Set<unknown>();
  for (const span of spans) {
    if (span.name === "harness.turn") turns.add(span.attributes.turn_index);
    if (span.name !== "harness.llm.call") continue;
    const ttftMs = span.attributes.ttft_ms;
    if (typeof ttftMs === "number") {
      ttft.count += 1;
      ttft.sum += ttftMs / 1000;
    }
    const tps = span.attributes.decode_tps;
    if (typeof tps === "number") {
      decode.count += 1;
      decode.sum += tps;
    }
  }
  return {
    harness_turns_total: turns.size,
    harness_llm_ttft_seconds: ttft,
    harness_llm_decode_tps: decode,
    harness_tokenizer_mape_ratio: null,
    harness_compaction_recall_ratio: null,
  };
}
