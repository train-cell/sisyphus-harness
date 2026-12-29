/**
 * What the requests of one task were for (plan §15 "What each receipt shows"). The program that starts the server reads it from the record,
 * with the same function as its command `costs --run`. What nobody measured is null, and it is never shown as 0.
 */

export interface Tokens {
  /** Read and written. Null: there were requests, and not one of them has a number. */
  readonly tokens: number | null;
  /** So many requests have no number, so `tokens` is the least that it can be. */
  readonly unmeasured: number;
}

export interface Share extends Tokens {
  readonly requests: number;
  /** The time that the models took. Null as soon as one request has no time. */
  readonly ms: number | null;
}

/** One request that read less from the cache than the one before it, with what the record knows of what changed in front of it. */
export interface CacheMiss {
  readonly turn: number;
  /** Tokens read from the cache less than for the request before. */
  readonly fewer: number;
  readonly causes: readonly (
    | { readonly kind: "model" | "effort" | "rules" | "tools" | "shorter" }
    | { readonly kind: "earlier"; readonly message: number }
  )[];
  /** False when a part of an earlier request is not known, so the causes may be too few. */
  readonly complete: boolean;
  /** The time between the two requests. A fact, never a cause. Null: not known. */
  readonly paused_ms: number | null;
}

export interface RunCosts {
  readonly run_id: string;
  /** How many runs are added up: this one and every one that worked for it. */
  readonly runs: number;
  /** One of them still works, so the numbers go on. */
  readonly is_open: boolean;
  /** There were more runs than are read here, or the first events of one are gone: the numbers are the least that it can be. */
  readonly is_cut: boolean;
  /** Each request counts in one of them, without the context that is in `repeated`. */
  readonly shares: Readonly<Record<"work" | "planning" | "retries" | "checks" | "learning", Share>>;
  /** Context that a server says it has read again from its cache. `unmeasured`: requests whose server does not say it. */
  readonly repeated: Tokens;
  /** The checks that the harness ran itself, and the time that they took. */
  readonly commands: { readonly count: number; readonly ms: number | null };
  readonly first_word_ms: number | null;
  /** The requests that read less from the cache than the one before them (plan 7.3). Empty when none did. */
  readonly misses: readonly CacheMiss[];
  /** Where another key of the same provider went on. Empty when none did. Each request of it counts for the provider, as before. */
  readonly takeovers: readonly {
    readonly run_id: string;
    /** The names of the two keys, never the keys. */
    readonly key: string;
    readonly instead_of: string;
    /** `provider_rate_limit` or `provider_quota`, or `provider_not_allowed` when the kernel does not have the key. */
    readonly reason: string;
    /** The end of the limit. Null: the provider has not said it, or it is no limit. */
    readonly until: string | null;
  }[];
  /** Which model was chosen for what, and why. */
  readonly decisions: readonly {
    readonly run_id: string;
    readonly duty: keyof RunCosts["shares"];
    readonly step: number;
    readonly model: string;
    readonly reason: string;
  }[];
}
