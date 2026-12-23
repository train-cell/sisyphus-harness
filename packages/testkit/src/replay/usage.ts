/**
 * Usage normalizer: every provider counts cached tokens in its own way (plan §11.3). Each dialect is
 * read into the same numbers, and an unreported count stays null. A null is never turned into zero.
 */
import type { Usage } from "@earendil-works/pi-ai";
import type { UsageSpec } from "./cassette.ts";

export interface Counts {
  /** All input tokens of the request, cached or not. */
  inputTotal: number | null;
  inputCached: number | null;
  /** Input tokens that were not read from the cache, cache writes included. */
  inputFresh: number | null;
  cacheWrite: number | null;
  /** Output tokens, reasoning included where the provider adds it to the output. */
  output: number | null;
  reasoning: number | null;
}

export const NO_COUNTS: Counts = {
  inputTotal: null,
  inputCached: null,
  inputFresh: null,
  cacheWrite: null,
  output: null,
  reasoning: null,
};

function minus(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a - b;
}

function plus(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a + b;
}

export function normalizeUsage(spec: UsageSpec): Counts {
  const c = spec.counts;
  switch (spec.dialect) {
    case "openai": {
      const total = c.prompt_tokens ?? null;
      const cached = c.cached_tokens ?? null;
      return {
        inputTotal: total,
        inputCached: cached,
        inputFresh: minus(total, cached),
        cacheWrite: null,
        output: c.completion_tokens ?? null,
        reasoning: c.reasoning_tokens ?? null,
      };
    }
    case "anthropic": {
      const cached = c.cache_read_input_tokens ?? null;
      const write = c.cache_creation_input_tokens ?? null;
      const fresh = cached === null || write === null ? null : (c.input_tokens ?? 0) + write;
      return {
        inputTotal: plus(fresh, cached),
        inputCached: cached,
        inputFresh: fresh,
        cacheWrite: write,
        output: c.output_tokens ?? null,
        reasoning: null,
      };
    }
    case "gemini": {
      const total = c.promptTokenCount ?? null;
      const cached = c.cachedContentTokenCount ?? null;
      const thoughts = c.thoughtsTokenCount ?? null;
      return {
        inputTotal: total,
        inputCached: cached,
        inputFresh: minus(total, cached),
        cacheWrite: null,
        output: plus(c.candidatesTokenCount ?? null, thoughts ?? 0),
        reasoning: thoughts,
      };
    }
    case "local":
      // Only two totals: the cache is unknown, so the fresh count is unknown too.
      return {
        ...NO_COUNTS,
        inputTotal: c.prompt_tokens ?? null,
        output: c.completion_tokens ?? null,
      };
  }
}

/** The pi usage shape has no null. Unknown counts become zero there, and the receipt keeps them null. */
export function piUsage(counts: Counts): Usage {
  const cacheWrite = counts.cacheWrite ?? 0;
  const input = Math.max(0, (counts.inputFresh ?? 0) - cacheWrite);
  const cacheRead = counts.inputCached ?? 0;
  const output = counts.output ?? 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + cacheRead + cacheWrite + output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, totalFromProvider: false },
  };
}

function dropNulls(fields: Record<string, number | null>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== null) out[key] = value;
  }
  return out;
}

/** The usage object an endpoint sends, built from the numbers. Unknown counts are left out. */
export function wireUsage(
  endpoint: "openai" | "anthropic",
  counts: Counts,
): Record<string, unknown> {
  if (endpoint === "openai") {
    const total = counts.inputTotal;
    const output = counts.output;
    const body: Record<string, unknown> = dropNulls({
      prompt_tokens: total,
      completion_tokens: output,
      total_tokens: plus(total, output),
    });
    const details = dropNulls({ cached_tokens: counts.inputCached });
    const reasoning = dropNulls({ reasoning_tokens: counts.reasoning });
    if (Object.keys(details).length > 0) body.prompt_tokens_details = details;
    if (Object.keys(reasoning).length > 0) body.completion_tokens_details = reasoning;
    return body;
  }
  return dropNulls({
    input_tokens: minus(counts.inputFresh, counts.cacheWrite),
    cache_read_input_tokens: counts.inputCached,
    cache_creation_input_tokens: counts.cacheWrite,
    output_tokens: counts.output,
  });
}
