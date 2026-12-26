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
  /** Which model was chosen for what, and why. */
  readonly decisions: readonly {
    readonly run_id: string;
    readonly duty: keyof RunCosts["shares"];
    readonly step: number;
    readonly model: string;
    readonly reason: string;
  }[];
}
