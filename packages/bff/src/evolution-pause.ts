/**
 * Why evolution waits now (plan §15 "automatic background evolution pause badges"): the reasons that the computer gives for background work
 * to wait, and the money of the month when it is used up. The monitor and the pages of learning show the same mark, so both ask this one
 * function. Pure: nothing is read here, and nothing is said about money that is not known.
 */

/** The money of this month: the limit that the owner set, and what is left of it. Null where the kernel does not know. */
export interface MonthMoney {
  readonly limit_usd: number | null;
  readonly left_usd: number | null;
}

/** The reasons of the computer, in the order that it gives them, and then "money" when the money of the month is used up. */
export function evolutionPausesOf(
  waits: readonly string[],
  month: MonthMoney | null,
): readonly string[] {
  const isUsedUp =
    month !== null &&
    month.limit_usd !== null &&
    month.limit_usd > 0 &&
    month.left_usd !== null &&
    month.left_usd <= 0;
  return isUsedUp ? [...waits, "money"] : [...waits];
}
