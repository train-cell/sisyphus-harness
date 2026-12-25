/** A sudden rise of the cost (plan §8.5): it is written down as something that went wrong, to be looked at. */

/** Fewer earlier tasks than this say nothing about what is usual. */
const LEAST_BEFORE = 10;
const TIMES = 3;
/** Smaller tasks jump around without a cause. */
const LEAST_TOKENS = 20_000;
const LEAST_USD = 0.05;

export interface Spent {
  readonly tokens: number;
  readonly usd: number | null;
}

export interface Spike {
  readonly what: "tokens" | "usd";
  readonly now: number;
  /** The middle one of the tasks before. */
  readonly usual: number;
}

/** `before` are tasks of the same kind with the same model. The middle one counts, so that one earlier rise hides no later one. */
export function spikeIn(before: readonly Spent[], now: Spent): Spike | null {
  const usd = before.flatMap((one) => (one.usd === null ? [] : [one.usd]));
  const tokens = before.map((one) => one.tokens);
  const money = now.usd === null ? null : riseOf("usd", usd, now.usd, LEAST_USD);
  return money ?? riseOf("tokens", tokens, now.tokens, LEAST_TOKENS);
}

function riseOf(
  what: Spike["what"],
  before: readonly number[],
  now: number,
  least: number,
): Spike | null {
  if (before.length < LEAST_BEFORE || now < least) return null;
  const sorted = [...before].sort((one, other) => one - other);
  const half = sorted.length / 2;
  const [low, high] = [sorted[Math.ceil(half) - 1], sorted[Math.floor(half)]] as [number, number];
  const usual = (low + high) / 2;
  return now > usual * TIMES ? { what, now, usual } : null;
}
