/**
 * Token counts as each dialect reports them, read into one shape (plan 8.5, H8). A count that the provider does not
 * report stays null. It never becomes zero, because an unknown cost is not a free one.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Price } from "./types.ts";

export type UsageDialect = "openai" | "openai-responses" | "anthropic";
type Usage = ContractTypes["Usage"];

export interface Counts {
  /** All input tokens, cached or not. Known also when the provider says nothing about its cache. */
  readonly inputTotal: number | null;
  readonly inputCached: number | null;
  /** Not read from the cache. What was written to the cache is part of it. */
  readonly inputFresh: number | null;
  readonly cacheWrite: number | null;
  readonly output: number | null;
  readonly reasoning: number | null;
}

type Fields = Readonly<Record<string, unknown>>;

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null ? (value as Fields) : {};
}

/** A whole number from zero up. Anything else counts as not reported. */
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function plus(left: number | null, right: number | null): number | null {
  return left === null || right === null ? null : left + right;
}

/** OpenAI counts the cached tokens inside `prompt_tokens`. A server without the detail has an unknown cache. */
export function openaiCounts(raw: unknown): Counts | null {
  const usage = fields(raw);
  const inputTotal = count(usage.prompt_tokens);
  const said = count(usage.completion_tokens);
  if (inputTotal === null && said === null) return null;
  // What a server has counted into the whole and into no part of it was thinking that it does not show. It is paid as output.
  const rest = (count(usage.total_tokens) ?? 0) - (inputTotal ?? 0) - (said ?? 0);
  const output = said === null || inputTotal === null ? said : said + Math.max(0, rest);
  const details = fields(usage.prompt_tokens_details);
  const inputCached = count(details.cached_tokens);
  const inputFresh =
    inputTotal === null || inputCached === null || inputCached > inputTotal
      ? null
      : inputTotal - inputCached;
  return {
    inputTotal,
    inputCached,
    inputFresh,
    cacheWrite: count(details.cache_write_tokens),
    output,
    reasoning: count(fields(usage.completion_tokens_details).reasoning_tokens),
  };
}

/** At `/v1/responses` OpenAI counts the same things under other names. */
export function responsesCounts(raw: unknown): Counts | null {
  const usage = fields(raw);
  return openaiCounts({
    prompt_tokens: usage.input_tokens,
    prompt_tokens_details: usage.input_tokens_details,
    completion_tokens: usage.output_tokens,
    completion_tokens_details: usage.output_tokens_details,
    total_tokens: usage.total_tokens,
  });
}

/** Anthropic counts cache reads and cache writes beside `input_tokens`. Later reports replace earlier numbers. */
export function anthropicCounts(reports: readonly unknown[]): Counts | null {
  const merged: Record<string, unknown> = {};
  for (const report of reports) {
    for (const [key, value] of Object.entries(fields(report))) {
      if (value !== null && value !== undefined) merged[key] = value;
    }
  }
  const beside = count(merged.input_tokens);
  const output = count(merged.output_tokens);
  if (beside === null && output === null) return null;
  const inputCached = count(merged.cache_read_input_tokens);
  const cacheWrite = count(merged.cache_creation_input_tokens);
  const inputFresh = plus(beside, cacheWrite);
  return {
    inputTotal: plus(inputFresh, inputCached),
    inputCached,
    inputFresh,
    cacheWrite,
    output,
    reasoning: count(fields(merged.output_tokens_details).thinking_tokens),
  };
}

/** Dollars of one response, or null when a number that the price needs is not known. */
export function costOf(counts: Counts, price: Price | null): number | null {
  if (price === null) return null;
  const { inputFresh, inputCached, output } = counts;
  if (inputFresh === null || inputCached === null || output === null) return null;
  const written = counts.cacheWrite ?? 0;
  const writePrice = price.cacheWritePerMtok ?? price.inputPerMtok;
  const dollars =
    (inputFresh - written) * price.inputPerMtok +
    written * writePrice +
    inputCached * price.cachedInputPerMtok +
    output * price.outputPerMtok;
  return dollars / 1_000_000;
}

/** Counts and cost of one response as the contract type. */
export function usageOf(counts: Counts | null, price: Price | null, local: boolean): Usage {
  const cost = counts === null ? null : costOf(counts, price);
  return {
    input_uncached_tokens: counts?.inputFresh ?? null,
    input_cached_tokens: counts?.inputCached ?? null,
    ...(counts?.cacheWrite == null ? {} : { cache_write_tokens: counts.cacheWrite }),
    output_tokens: counts?.output ?? null,
    ...(counts?.reasoning == null ? {} : { reasoning_tokens: counts.reasoning }),
    cost_usd: cost,
    ...(cost !== null
      ? { cost_source: "dated_price_table" as const }
      : local
        ? { cost_source: "local_unpriced" as const }
        : {}),
  };
}
