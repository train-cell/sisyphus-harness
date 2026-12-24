/**
 * What a request can use before anybody has measured it. The kernel works the same numbers out from the body that it sends
 * (`crates/harness-trust/src/secrets/broker/body.rs`) and refuses a request that is heavier than its reservation, so both sides
 * have to say the same.
 */
import type { Price } from "./types.ts";

/** Bytes for one token. Real text needs more, in Greek too, so the estimate is high. */
export const BYTES_PER_TOKEN = 3;
/** What a provider adds by itself. Where these numbers come from stands in `body.rs`. */
const ADDED = 1_024;
const ADDED_FOR_TOOLS = 2_048;
const ADDED_FOR_EACH_TOOL = 64;
const ADDED_FOR_FORMAT = 1_024;
const FORMATS = ["response_format", "output_config", "text"] as const;
const OUTPUT_LIMITS = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;
/** Writing to a cache can cost this many times the price of other input. The kernel counts every input like this. */
const DEAREST_INPUT = 2;
const MICRO = 1_000_000;

export type Body = { [name: string]: unknown };

export interface Weight {
  /** For a limit of tokens: a high estimate of what goes in. */
  readonly tokens: number;
  /** For a limit of money: more than the provider can count for what goes in. */
  readonly mostInputTokens: number;
}

export const estimateTokens = (bytes: number): number => Math.ceil(bytes / BYTES_PER_TOKEN);

/** What goes in can have so many tokens at most, when its text has so many letters for the strangest tokenizer. */
export const mostInputTokens = (letters: number, tools: number, hasFormat = false): number =>
  letters +
  ADDED +
  (tools === 0 ? 0 : ADDED_FOR_TOOLS + tools * ADDED_FOR_EACH_TOOL) +
  (hasFormat ? ADDED_FOR_FORMAT : 0);

export function weightOf(body: Body): Weight {
  const wire = JSON.stringify(body);
  const tools = Array.isArray(body.tools) ? body.tools.length : 0;
  const hasFormat = FORMATS.some((name) => body[name] !== undefined);
  return {
    tokens: estimateTokens(Buffer.byteLength(wire)),
    mostInputTokens: mostInputTokens(longestText(wire), tools, hasFormat),
  };
}

/**
 * The length of a text as a tokenizer can see it. A token stands for a byte at least, and some tokenizers first write a sign with its
 * plain letters (NFKC), which can be longer. So each sign counts with the longer of its two forms.
 */
function longestText(text: string): number {
  const bytes = Buffer.byteLength(text);
  // Hardly any text has such a sign, and to look at each one takes long.
  if (bytes === text.length || text.normalize("NFKC") === text) return bytes;
  const known = new Map<string, number>();
  let more = 0;
  for (const sign of text) {
    let longer = known.get(sign);
    if (longer === undefined) {
      longer = Math.max(0, Buffer.byteLength(sign.normalize("NFKC")) - Buffer.byteLength(sign));
      known.set(sign, longer);
    }
    more += longer;
  }
  return bytes + more;
}

/** Dollars for a million tokens as millionths for a million, rounded up. */
const microOf = (usd: number): number => Math.ceil(usd * MICRO);

const inputMicroOf = ({ inputPerMtok, cachedInputPerMtok, cacheWritePerMtok = 0 }: Price) =>
  Math.max(
    Math.max(microOf(inputPerMtok), microOf(cachedInputPerMtok)) * DEAREST_INPUT,
    microOf(cacheWritePerMtok),
  );

/** The most that a request can cost, in whole millionths of a dollar and written in dollars. */
export function highestCost(price: Price, mostInput: number, outputTokens: number): number {
  const micro = mostInput * inputMicroOf(price) + outputTokens * microOf(price.outputPerMtok);
  return Math.ceil(micro / MICRO) / MICRO;
}

/** The longest answer that a request can have for this much money. Less than zero when what goes in costs more already. */
export function outputFor(price: Price, usd: number, mostInput: number): number {
  // A computer cannot write most millionths as a part of a dollar, and none of them may get lost by that.
  const left = Math.floor(usd * MICRO + 0.001) * MICRO - mostInput * inputMicroOf(price);
  if (left < 0) return -1;
  const output = microOf(price.outputPerMtok);
  return output === 0 ? Number.POSITIVE_INFINITY : Math.floor(left / output);
}

/** The same body with a shorter answer. */
export function withAnswerOf(body: Body, outputTokens: number): Body {
  const limits = OUTPUT_LIMITS.filter((name) => typeof body[name] === "number");
  if (limits.length === 0) throw new TypeError("the request says no limit for its answer");
  const same = Object.fromEntries(
    limits.map((name) => [name, Math.min(Number(body[name]), outputTokens)]),
  );
  return { ...body, ...same };
}
