/**
 * A word before a limit is reached (plan H8, §14). The kernel counts and refuses; this only says how near it is, at 70 and at 85 percent of the
 * money or the tokens, once for each step of each limit in a run. Nothing of the work changes by it.
 */
import { type Clock, systemClock } from "../clock.ts";
import type { JsonRecord, LimitUse, RunStore } from "../kernel/run-store.ts";
import type { Leading } from "./lead-task.ts";
import type { AttemptUse } from "./spend.ts";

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

/** What an event of the record says about a limit, or null. */
export function nearOf({ phase, turn: _turn, ...said }: JsonRecord): NearLimit | null {
  return phase === NEAR_LIMIT ? (said as unknown as NearLimit) : null;
}

export interface NearTaskOptions {
  readonly store: Pick<RunStore, "limitsUsed">;
  /** Whose limits for a day count beside those of the task: the provider of whoever does the work. */
  readonly providerId: string;
  readonly at: Pick<Leading, "events" | "append">;
  readonly clock?: Clock;
}

/**
 * The same for a task that several runs do. The kernel counts all of them against the limits of the one that leads them, and none of them may
 * come near a limit alone. So the one that leads says it, after what each of them has used.
 */
export class NearTask {
  readonly #options: NearTaskOptions;
  readonly #near = new NearLimits();
  #own: OwnUse = { tokens: 0, money: 0 };
  #asking: Promise<void>;

  constructor(options: NearTaskOptions) {
    this.#options = options;
    this.#near.sayAgain(options.at.events.flatMap(({ payload }) => nearOf(payload) ?? []));
    this.#asking = this.#ask();
  }

  /** The last that was said about each limit. */
  get said(): readonly NearLimit[] {
    return this.#near.said;
  }

  /** One of the runs has used this. */
  used({ tokens, cost }: Pick<AttemptUse, "tokens" | "cost">): void {
    this.#own = { tokens: this.#own.tokens + tokens, money: this.#own.money + cost };
    // One after the other, so that what several use at once is one question to the kernel, and `settled` waits for all of them.
    this.#asking = this.#asking.then(() => this.#ask());
  }

  /** Nothing more is written after this, so it comes before the receipt. */
  async settled(): Promise<void> {
    await this.#asking;
  }

  async #ask(): Promise<void> {
    const { store, providerId, at, clock = systemClock } = this.#options;
    const [now, own] = [clock.now(), this.#own];
    if (!this.#near.isDue(now, own)) return;
    try {
      const used = await store.limitsUsed(providerId);
      // Where no request costs money, the money of other runs is no limit for this task.
      const mine = used.filter(({ what }) => what === "tokens" || own.money > 0);
      for (const near of this.#near.of(mine, now, own))
        await at.append({ type: "status", payload: { phase: NEAR_LIMIT, ...near } });
    } catch {
      // intentionally ignored: it is a word and no limit. When the record cannot be written any more, whoever leads the task hears it there.
    }
  }
}
