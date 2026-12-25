/** The most that a measurement can use, before anything is sent (plan Appendix J2, "Cost"). */
import { BYTES_PER_TOKEN, highestCost, type Price } from "@harness/runtime";

const MILLION = 1_000_000;

/** What writing to a cache costs at most, in prices of the input. The broker of the kernel counts it so too. */
const DEAREST_WRITE = 2;

/** So many tokens at the dearest price that one of them can have: nobody knows before which ones they will be. */
export function mostCost(tokens: number, price: Price): number {
  const {
    inputPerMtok,
    cachedInputPerMtok,
    cacheWritePerMtok = DEAREST_WRITE * inputPerMtok,
    outputPerMtok,
  } = price;
  const dearest = Math.max(inputPerMtok, cachedInputPerMtok, cacheWritePerMtok, outputPerMtok);
  return (tokens / MILLION) * dearest;
}

/**
 * A limit of money that never ends a run before its limit of tokens does. A request reserves more than it can cost: what goes in
 * counts by its letters, because nobody can say before how many tokens they are.
 */
export const mostReserved = (tokens: number, price: Price): number =>
  Math.max(
    mostCost(tokens, price),
    highestCost(price, tokens * BYTES_PER_TOKEN, 0),
    highestCost(price, 0, tokens),
  );
