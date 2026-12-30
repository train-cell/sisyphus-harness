/**
 * What a run has used, and its limits (plan 5.4, H8). There are two books. The usage of the receipt holds only what the
 * providers reported: one unknown part makes the sum unknown. The limits must also hold when a provider reports nothing,
 * so they count with an estimate that is rather too high.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { ContractTypes } from "@harness/protocol";
import type { ModelInfo } from "../providers/types.ts";
import type { Counts } from "../providers/usage.ts";
import { usageOf } from "../providers/usage.ts";
import { highestCost, outputFor, type Weight } from "../providers/weight.ts";
import type { TaskContract } from "./ports.ts";

export type Usage = ContractTypes["Usage"];
type Caps = ContractTypes["BudgetCaps"];

/** A contract without a limit of turns still ends. */
export const DEFAULT_MAX_TURNS = 200;

export const NO_USE: Usage = {
  input_uncached_tokens: 0,
  input_cached_tokens: 0,
  output_tokens: 0,
  cost_usd: 0,
};

/** What one request used. */
export interface AttemptUse {
  readonly usage: Usage;
  /** For the limits: reported where it was reported, else the most that it can be. The record of the budget counts the same. */
  readonly tokens: number;
  readonly cost: number;
}

export type LimitReason = "turn_limit" | "token_limit" | "cost_limit";

/**
 * The size of a message as a provider gets it. pi keeps more with it, such as how long an answer or a tool took. That must
 * not count, or the same run would reach its limit at another point every time.
 */
export function bytesOf(message: Message): number {
  const sent: unknown[] = [message.role, message.content];
  if (message.role === "toolResult") sent.push(message.toolCallId, message.toolName);
  if (message.role === "system") sent.push(message.toolsAdded);
  return Buffer.byteLength(JSON.stringify(sent));
}

/** The sizes of the messages of a run. Each one is measured once, because a message never changes after it was sent. */
export class Sizes {
  readonly #known = new WeakMap<Message, number>();

  of(messages: readonly Message[]): number {
    let bytes = 0;
    for (const message of messages) {
      const size = this.#known.get(message) ?? bytesOf(message);
      this.#known.set(message, size);
      bytes += size;
    }
    return bytes;
  }
}

/**
 * The run token is good until the deadline, so the receipt must be written before it. After the end of the time a tool may
 * need its whole grace, then the look at what it changed needs the same again, and the last writes need a moment.
 */
const beforeDeadline = (graceMs: number): number => 2 * graceMs + 2_000;

/** When the time of a run is over: its own limit, counted from the submit, or its deadline, whichever comes first. */
export function endOfTime(
  { caps, deadline_utc }: TaskContract,
  createdAt: string,
  graceMs: number,
): { readonly at: number; readonly reason: "time_limit" | "deadline" } | null {
  const limit = Date.parse(createdAt) + (caps.max_wall_ms ?? Number.POSITIVE_INFINITY);
  const deadline =
    deadline_utc === undefined
      ? Number.POSITIVE_INFINITY
      : Date.parse(deadline_utc) - beforeDeadline(graceMs);
  if (Math.min(limit, deadline) === Number.POSITIVE_INFINITY) return null;
  return limit <= deadline
    ? { at: limit, reason: "time_limit" }
    : { at: deadline, reason: "deadline" };
}

const MOST_FOR_CHECKS_MS = 120_000;

/** How much of the time of a run is kept for its checks (plan H8: "preserve verification budget before spending on generation"). */
export const timeForChecks = (wholeMs: number): number =>
  Math.min(MOST_FOR_CHECKS_MS, Math.max(0, wholeMs) / 10);

export class Spend {
  readonly #caps: Caps;
  readonly #model: ModelInfo;
  readonly #local: boolean;
  /** What runs on this computer costs nothing, unless its owner has written down a price: it can hand the words on to somebody. */
  readonly #isFree: boolean;
  #usage: Usage = NO_USE;
  #tokens = 0;
  #cost = 0;
  #turns = 0;
  #attempts = 0;
  /** The highest number that an attempt has got. */
  #numbered = 0;

  constructor(caps: Caps, model: ModelInfo, local: boolean) {
    this.#caps = caps;
    this.#model = model;
    this.#local = local;
    this.#isFree = local && model.price === null;
  }

  get usage(): Usage {
    return this.#usage;
  }

  get turns(): number {
    return this.#turns;
  }

  get attempts(): number {
    return this.#attempts;
  }

  /** The number of the attempt that asks for budget now. Two can be on their way at once, and each has its own. */
  nextAttempt(): number {
    this.#numbered = Math.max(this.#numbered, this.#attempts) + 1;
    return this.#numbered;
  }

  /** A limit of the cost cannot be kept for a model whose price nobody knows. */
  get costCanBeLimited(): boolean {
    return this.#caps.max_cost_usd === undefined || this.#isFree || this.#model.price !== null;
  }

  /** All that counts against the limits, also where nobody has said how much it was. */
  get own(): { readonly tokens: number; readonly money: number } {
    return { tokens: this.#tokens, money: this.#cost };
  }

  /** A request to this model costs money, so the limits of money hold for it. */
  get costsMoney(): boolean {
    return !this.#isFree;
  }

  beginTurn(): void {
    this.#turns += 1;
  }

  /**
   * What one request used. `sent` is false when the provider refused it before it did anything. The tokens are what it can have had at
   * most, for a number that the provider does not say.
   */
  measure(
    counts: Counts | null,
    sent: boolean,
    inputTokens: number,
    outputTokens: number,
  ): AttemptUse {
    if (!sent) return { usage: NO_USE, tokens: 0, cost: 0 };
    const input = counts?.inputTotal ?? inputTokens;
    const output = counts?.output ?? outputTokens;
    const usage = usageOf(counts, this.#model.price, this.#local);
    return {
      usage,
      tokens: input + output,
      cost: usage.cost_usd ?? this.#priceOf(input, output),
    };
  }

  add(use: AttemptUse): void {
    this.#attempts += 1;
    this.#usage = sum(this.#usage, use.usage, this.#attempts === 1);
    this.#tokens += use.tokens;
    this.#cost += use.cost;
  }

  /** What a request has cost. Null when nobody knows. In the usage a free model has no cost at all, because it has no price. */
  costOf(use: AttemptUse): number | null {
    return this.#isFree ? 0 : use.usage.cost_usd;
  }

  /** The most that a request with an answer of this length can cost. Null when nobody knows. */
  highestCost({ mostInputTokens }: Weight, outputTokens: number): number | null {
    if (this.#isFree) return 0;
    const { price } = this.#model;
    return price === null ? null : highestCost(price, mostInputTokens, outputTokens);
  }

  /** The limit that the run has reached, or null. Asked before each request. */
  reached(): LimitReason | null {
    if (this.#turns >= (this.#caps.max_turns ?? DEFAULT_MAX_TURNS)) return "turn_limit";
    const { max_tokens, max_cost_usd } = this.#caps;
    if (max_tokens !== undefined && this.#tokens >= max_tokens) return "token_limit";
    if (max_cost_usd !== undefined && !this.#isFree && this.#cost >= max_cost_usd)
      return "cost_limit";
    return null;
  }

  /**
   * The most output tokens that a request may still ask for, or the limit that leaves no room for `least` of them. A form that takes no
   * answer shorter than some tokens (`leastAnswerOf`) gets those counted here, so the budget holds what the request asks for.
   */
  room({ tokens, mostInputTokens }: Weight, wanted: number, least = 1): number | LimitReason {
    let room = Math.max(wanted, least);
    const { max_tokens, max_cost_usd } = this.#caps;
    if (max_tokens !== undefined) {
      room = Math.min(room, max_tokens - this.#tokens - tokens);
      if (room < least) return "token_limit";
    }
    const price = this.#model.price;
    if (max_cost_usd !== undefined && price !== null) {
      room = Math.min(room, outputFor(price, max_cost_usd - this.#cost, mostInputTokens));
      if (room < least) return "cost_limit";
    }
    return room;
  }

  #priceOf(input: number, output: number): number {
    const price = this.#model.price;
    if (price === null) return 0;
    const dearest = Math.max(price.inputPerMtok, price.cacheWritePerMtok ?? 0);
    return (input * dearest + output * price.outputPerMtok) / 1_000_000;
  }
}

const usedNothing = (use: Usage): boolean =>
  use.input_uncached_tokens === 0 && use.input_cached_tokens === 0 && use.output_tokens === 0;

/** What several runs have used together. A model of this computer has no price, so beside one that has a price it costs nothing. */
export function totalUse(all: readonly Usage[]): Usage {
  const isFree = ({ cost_source }: Usage) => cost_source === "local_unpriced";
  const isPriced = !all.every(isFree);
  return all.reduce((total, next, at) => {
    const { cost_source: _none, ...free } = next;
    const one = isPriced && isFree(next) ? { ...free, cost_usd: 0 } : next;
    return sum(total, one, at === 0);
  }, NO_USE);
}

/** Adds what one more request used. What is unknown in one part is unknown in the sum. */
function sum(total: Usage, next: Usage, first: boolean): Usage {
  const both = (left: number | null, right: number | null) =>
    left === null || right === null ? null : left + right;
  const optional = (name: "cache_write_tokens" | "reasoning_tokens") => {
    const before = first ? 0 : total[name];
    // A provider that has none of these leaves them out, and an attempt that used nothing had none of them either.
    const now = next[name] ?? (usedNothing(next) ? 0 : undefined);
    return before === undefined || now === undefined ? {} : { [name]: before + now };
  };
  const source = next.cost_source ?? total.cost_source;
  return {
    input_uncached_tokens: both(total.input_uncached_tokens, next.input_uncached_tokens),
    input_cached_tokens: both(total.input_cached_tokens, next.input_cached_tokens),
    ...optional("cache_write_tokens"),
    output_tokens: both(total.output_tokens, next.output_tokens),
    ...optional("reasoning_tokens"),
    cost_usd: both(total.cost_usd, next.cost_usd),
    ...(source === undefined ? {} : { cost_source: source }),
  };
}
