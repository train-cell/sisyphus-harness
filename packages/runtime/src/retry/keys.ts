/**
 * Several keys of one provider, in the order of the person (plan H8, D243). The first one that may is used: one at a limit rests until its end, and is
 * then the first again. Here are only their names. The kernel has the keys, and it gives a request none that the person has not listed.
 */
import { type AttemptFailure, isLimit, QUOTA_REASON } from "./policy.ts";

export interface Takeover {
  /** The one that is used from now on. */
  readonly key: string;
  readonly instead_of: string;
  /** Null: nobody has said when its limit ends. Then it is not used again as long as this program runs. */
  readonly untilMs: number | null;
}

interface Rest {
  readonly untilMs: number;
  readonly failure: AttemptFailure;
}

export class ProviderKeys {
  readonly #names: readonly string[];
  readonly #rests = new Map<string, Rest>();

  constructor(names: readonly string[]) {
    if (names.length === 0) throw new TypeError("a provider with keys has one at least");
    this.#names = names;
  }

  get size(): number {
    return this.#names.length;
  }

  /** The first one that may be used now. When none may, the one whose limit ends first. */
  first(now: number): string {
    return this.#names.find((name) => this.#endOf(name) <= now) ?? this.#soonest();
  }

  /** After a failure with one of them: which one takes over, or null when no other may, or when the failure is no limit of the key. */
  takeover(used: string, failure: AttemptFailure, now: number): Takeover | null {
    const untilMs = endOf(failure, now);
    if (untilMs === null) return null;
    this.#rests.set(used, { untilMs, failure });
    const key = this.first(now);
    if (key === used || this.#endOf(key) > now) return null;
    return { key, instead_of: used, untilMs: Number.isFinite(untilMs) ? untilMs : null };
  }

  /** What the run has to wait for after this failure. When every key is at a limit, that is the limit that ends first, whoever said no last. */
  toWaitFor(failure: AttemptFailure, now: number): AttemptFailure {
    if (endOf(failure, now) === null) return failure;
    const rest = this.#rests.get(this.#soonest());
    if (rest === undefined || !Number.isFinite(rest.untilMs)) return failure;
    const left = Math.max(0, rest.untilMs - now);
    return rest.failure.reason === QUOTA_REASON
      ? rest.failure
      : { ...rest.failure, retryAfterMs: left };
  }

  #endOf(name: string): number {
    return this.#rests.get(name)?.untilMs ?? Number.NEGATIVE_INFINITY;
  }

  #soonest(): string {
    return this.#names.reduce((one, other) =>
      this.#endOf(other) < this.#endOf(one) ? other : one,
    );
  }
}

/** Until when the key of this failure rests, or null when it is no limit with a known end and no end of the money. */
function endOf(failure: AttemptFailure, now: number): number | null {
  if (!isLimit(failure)) return null;
  if (failure.reason === QUOTA_REASON) return failure.untilMs ?? Number.POSITIVE_INFINITY;
  return failure.retryAfterMs === null ? null : now + failure.retryAfterMs;
}
