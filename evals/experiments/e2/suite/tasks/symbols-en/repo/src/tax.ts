import { parseRate } from "./rate.ts";

export function defaultTax(): number {
  return parseRate("ΦΠΑ=24").percent;
}

/** parseRate reads a line like ΦΠΑ=24. */
export function taxOf(cents: number): number {
  return Math.round((cents * defaultTax()) / 100);
}
