/**
 * The cost of a run from the usage of its turns (plan §11.3). Every turn counts, also a failed one. One
 * unknown number makes the sum unknown: it is never counted as zero.
 */
import type { Cassette } from "../replay/cassette.ts";
import type { Counts } from "../replay/usage.ts";
import type { AgentStep } from "./agent.ts";

export interface CostUnits {
  /** All input tokens. It can be known when the split between fresh and cached is not. */
  input: number | null;
  fresh: number | null;
  cached: number | null;
  output: number | null;
  usd: number | null;
  source: "local_unpriced" | "dated_price_table";
}

export function costOf(steps: readonly AgentStep[], cassette: Cassette): CostUnits {
  const total = (pick: (counts: Counts) => number | null): number | null => {
    let sum = 0;
    for (const step of steps) {
      const value = step.usage === null ? null : pick(step.usage);
      if (value === null) return null;
      sum += value;
    }
    return sum;
  };
  const input = total((counts) => counts.inputTotal);
  const fresh = total((counts) => counts.inputFresh);
  const cached = total((counts) => counts.inputCached);
  const output = total((counts) => counts.output);
  const units = { input, fresh, cached, output };
  const { price } = cassette;
  if (price === null) return { ...units, usd: null, source: "local_unpriced" };
  // The price table has no rate for cache writes, which cost more than other input.
  const writes = steps.some((step) => (step.usage?.cacheWrite ?? 0) > 0);
  if (fresh === null || cached === null || output === null || writes)
    return { ...units, usd: null, source: "dated_price_table" };
  // Tokens times dollars per million tokens is millionths of a dollar.
  const micros =
    fresh * price.inputPerMtok + cached * price.cachedInputPerMtok + output * price.outputPerMtok;
  return { ...units, usd: Math.round(micros) / 1e6, source: "dated_price_table" };
}
