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

/** What this run has used by its own requests. */
export type OwnUse = Readonly<Record<LimitUse["what"], number>>;

/** Other runs count in the same day, so the kernel is asked again after so long also when this run has used little. */
const ASK_AGAIN_MS = 60_000;
/** Dollars are added up with a small mistake. */
const ROUNDED = 1e-9;

const nameOf = ({ limit, what }: LimitUse): string => `${limit} ${what}`;

export class NearLimits {
  readonly #said = new Map<string, NearLimit>();
  #asked: { readonly at: number; readonly own: OwnUse; readonly left: OwnUse } | null = null;

  /** The last that was said about each limit. */
  get said(): readonly NearLimit[] {
    return [...this.#said.values()];
  }

  /** What another worker of this run has said already. */
  sayAgain(before: readonly NearLimit[]): void {
    for (const near of before) this.#said.set(nameOf(near), near);
  }

  /**
   * Whether it is worth asking the kernel now. A turn should not wait for one question more, so it is asked at the beginning, when this run
   * alone can have come to the next step since then, and otherwise once a minute.
   */
  isDue(nowMs: number, own: OwnUse): boolean {
    const last = this.#asked;
    if (last === null || nowMs - last.at >= ASK_AGAIN_MS) return true;
    return (["tokens", "money"] as const).some(
      (what) =>
        own[what] > last.own[what] && own[what] - last.own[what] >= last.left[what] - ROUNDED,
    );
  }

  /** What has to be said now, because it was not said before. */
  of(all: readonly LimitUse[], nowMs: number, own: OwnUse): NearLimit[] {
    const news = all.flatMap(({ limit, what, spent, most }): NearLimit[] => {
      // Where nothing is allowed at all, nothing can come near.
      if (most <= 0) return [];
      const step = STEPS.find((one) => spent * 100 >= most * one);
      const before = this.#said.get(nameOf({ limit, what, spent, most }))?.step ?? 0;
      if (step === undefined || step <= before) return [];
      return [{ limit, what, step, percent: Math.floor((spent * 100) / most), spent, most }];
    });
    this.sayAgain(news);
    const left = { tokens: this.#leftTo(all, "tokens"), money: this.#leftTo(all, "money") };
    this.#asked = { at: nowMs, own, left };
    return news;
  }

  /** How much may be used until the next step of one of these limits. */
  #leftTo(all: readonly LimitUse[], what: LimitUse["what"]): number {
    const left = all.flatMap((one) => {
      if (one.what !== what || one.most <= 0) return [];
      const before = this.#said.get(nameOf(one))?.step ?? 0;
      const next = STEPS.findLast((step) => step > before);
      return next === undefined ? [] : [(one.most * next) / 100 - one.spent];
    });
    return Math.min(...left);
  }
}
