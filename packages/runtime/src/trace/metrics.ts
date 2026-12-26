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
  /**
   * Mean absolute error of the counted prompt against the provider's prompt tokens, over the turns that have both.
   * Null: nothing measured yet (no turn with a count and a provider number).
   */
  readonly harness_tokenizer_mape_ratio: number | null;
  /**
   * Share of the compactions whose pinned fields matched after the compaction. Null: nothing measured yet (no compaction
   * with the check in the trace).
   */
  readonly harness_compaction_recall_ratio: number | null;
}

/** Adds up the numbers of the spans of one trace (one run). */
export function metricsOf(spans: readonly SpanRow[]): TraceMetrics {
  const ttft = { count: 0, sum: 0 };
  const decode = { count: 0, sum: 0 };
  const turns = new Set<unknown>();
  // The count of each turn, and the provider's prompt tokens of each turn: the first attempt that reported them.
  const counted = new Map<unknown, number>();
  const reported = new Map<unknown, number>();
  const checks = { passed: 0, checked: 0 };
  for (const span of spans) {
    // A turn whose request never went out is only the place of what hangs below it.
    if (span.name === "harness.turn" && span.attributes.asked_model !== false)
      turns.add(span.attributes.turn_index);
    if (span.name === "harness.tokenizer.count") {
      const tokens = span.attributes.predicted_tokens;
      if (typeof tokens === "number" && !counted.has(span.attributes.turn_index)) {
        counted.set(span.attributes.turn_index, tokens);
      }
    }
    if (span.name === "harness.compaction") {
      const verified = span.attributes.recall_verified;
      if (typeof verified === "boolean") {
        checks.checked += 1;
        if (verified) checks.passed += 1;
      }
    }
    if (span.name !== "harness.llm.call") continue;
    const prompt = span.attributes.prompt_tokens;
    if (typeof prompt === "number" && prompt > 0 && !reported.has(span.attributes.turn_index)) {
      reported.set(span.attributes.turn_index, prompt);
    }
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
  let errors = 0;
  let measured = 0;
  for (const [turn, tokens] of counted) {
    const actual = reported.get(turn);
    if (actual === undefined) continue;
    measured += 1;
    errors += Math.abs(tokens - actual) / actual;
  }
  return {
    harness_turns_total: turns.size,
    harness_llm_ttft_seconds: ttft,
    harness_llm_decode_tps: decode,
    harness_tokenizer_mape_ratio: measured === 0 ? null : errors / measured,
    harness_compaction_recall_ratio: checks.checked === 0 ? null : checks.passed / checks.checked,
  };
}
