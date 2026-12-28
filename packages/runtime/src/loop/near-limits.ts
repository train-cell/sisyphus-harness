/**
 * A word before a limit is reached (plan H8, §14). The kernel counts and refuses; this only says how near it is, at 70 and at 85 percent of the
 * money or the tokens, once for each step of each limit in a run. Nothing of the work changes by it.
 */
import type { LimitUse } from "../kernel/run-store.ts";

/** The phase of the event that says it. */
export const NEAR_LIMIT = "near_limit";

/** In percent, the highest first: whoever goes past both at once hears only the higher one. */
const STEPS = [85, 70] as const;

export interface NearLimit extends LimitUse {
  readonly step: (typeof STEPS)[number];
  /** Rounded down, so that 100 means that nothing is left. */
  readonly percent: number;
}

const nameOf = ({ limit, what }: LimitUse): string => `${limit} ${what}`;

export class NearLimits {
  readonly #said = new Map<string, NearLimit>();

  /** The last that was said about each limit. */
  get said(): readonly NearLimit[] {
    return [...this.#said.values()];
  }

  /** What another worker of this run has said already. */
  sayAgain(before: readonly NearLimit[]): void {
    for (const near of before) this.#said.set(nameOf(near), near);
  }

  /** What has to be said now, because it was not said before. */
  of(all: readonly LimitUse[]): NearLimit[] {
    const news = all.flatMap(({ limit, what, spent, most }): NearLimit[] => {
      // Where nothing is allowed at all, nothing can come near.
      if (most <= 0) return [];
      const step = STEPS.find((one) => spent * 100 >= most * one);
      const before = this.#said.get(nameOf({ limit, what, spent, most }))?.step ?? 0;
      if (step === undefined || step <= before) return [];
      return [{ limit, what, step, percent: Math.floor((spent * 100) / most), spent, most }];
    });
    this.sayAgain(news);
    return news;
  }
}
