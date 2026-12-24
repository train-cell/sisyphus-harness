/** The most that a measurement can use, before anything is sent (plan Appendix J2, "Cost"). */
import type { Price } from "@harness/runtime";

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
