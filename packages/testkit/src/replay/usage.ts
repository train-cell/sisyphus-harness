/**
 * Usage normalizer: every provider counts cached tokens in its own way (plan §11.3). Each dialect is
 * read into the same numbers, and an unreported count stays null. A null is never turned into zero.
 */
import type { Usage } from "@earendil-works/pi-ai";
import type { UsageSpec } from "./cassette.ts";
import type { Endpoint } from "./neutral.ts";

export interface Counts {
  /** All input tokens of the request, cached or not. */
  inputTotal: number | null;
  inputCached: number | null;
  /** Input tokens that were not read from the cache, cache writes included. */
  inputFresh: number | null;
  /**
   * What Anthropic calls input_tokens: neither read from the cache nor written to it. It is known also
   * when the cache numbers, and so the total, are not.
   */
  inputUncached: number | null;
  cacheWrite: number | null;
  /** Output tokens, reasoning included where the provider adds it to the output. */
  output: number | null;
  reasoning: number | null;
}

export const NO_COUNTS: Counts = {
  inputTotal: null,
  inputCached: null,
  inputFresh: null,
  inputUncached: null,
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
        inputUncached: null,
        cacheWrite: null,
        output: c.completion_tokens ?? null,
        reasoning: c.reasoning_tokens ?? null,
      };
    }
    case "anthropic": {
      const cached = c.cache_read_input_tokens ?? null;
      const write = c.cache_creation_input_tokens ?? null;
      const uncached = c.input_tokens ?? null;
      const fresh = plus(uncached, write);
      return {
        inputTotal: plus(fresh, cached),
        inputCached: cached,
        inputFresh: fresh,
        inputUncached: uncached,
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
        inputUncached: null,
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

/**
 * The input tokens that no cache number covers. A total whose cache part is unknown stays here in full,
 * as Pi's own adapters do it: a known number must not get lost. Null only when nothing is known.
 */
function besideTheCache(counts: Counts): number | null {
  if (counts.inputUncached !== null) return counts.inputUncached;
  if (counts.inputTotal === null) return null;
  return counts.inputTotal - (counts.inputCached ?? 0) - (counts.cacheWrite ?? 0);
}

/**
 * The pi usage shape has no null: an unknown count is zero there. So it cannot say whether a cache was
 * used, and a price must come from the counts, which keep the null.
 */
export function piUsage(counts: Counts): Usage {
  const cacheWrite = counts.cacheWrite ?? 0;
  const input = besideTheCache(counts) ?? 0;
  const cacheRead = counts.inputCached ?? 0;
  const output = counts.output ?? 0;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(counts.reasoning === null ? {} : { reasoning: counts.reasoning }),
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

/** The total of the input, or the sum of its known parts when Anthropic left a cache number out. */
function knownInput(counts: Counts): number | null {
  if (counts.inputTotal !== null || counts.inputUncached === null) return counts.inputTotal;
  return counts.inputUncached + (counts.inputCached ?? 0) + (counts.cacheWrite ?? 0);
}

/**
 * The usage object an endpoint sends, built from the numbers. Unknown counts are left out. Counts that
 * come from the dialect of the endpoint are sent as they were.
 */
export function wireUsage(endpoint: Endpoint, counts: Counts): Record<string, unknown> {
  const total = knownInput(counts);
  const output = counts.output;
  if (endpoint === "openai-responses") {
    const input = dropNulls({
      cached_tokens: counts.inputCached,
      cache_write_tokens: counts.cacheWrite,
    });
    const reasoning = dropNulls({ reasoning_tokens: counts.reasoning });
    return {
      ...dropNulls({
        input_tokens: total,
        output_tokens: output,
        total_tokens: plus(total, output),
      }),
      ...(Object.keys(input).length > 0 ? { input_tokens_details: input } : {}),
      ...(Object.keys(reasoning).length > 0 ? { output_tokens_details: reasoning } : {}),
    };
  }
  if (endpoint === "openai") {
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
    input_tokens: besideTheCache(counts),
    cache_read_input_tokens: counts.inputCached,
    cache_creation_input_tokens: counts.cacheWrite,
    output_tokens: counts.output,
  });
}
