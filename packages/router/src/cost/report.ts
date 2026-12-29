/**
 * What tasks have cost (plan H8 "Accounting across the whole run"). Fresh, cached and written tokens, time and money stand beside each
 * other and are never added up into one number. What nobody knows stays unknown, and every try counts, also a failed one.
 */

/** One finished run of a task, with the runs below it counted in. */
export interface CostRow {
  readonly taskClass: string;
  /** Its checks passed. */
  readonly isVerified: boolean;
  readonly inputFresh: number | null;
  readonly inputCached: number | null;
  readonly output: number | null;
  readonly wallMs: number | null;
  /** Null: nobody knows it. */
  readonly usd: number | null;
  /** A model on this computer did it. Nobody bills that, so there is no price, and that is not the same as free (plan §11.3). */
  readonly isUnpriced?: boolean;
}

/** A sum of what is known, and of how many tries it is not known. */
export interface Counted {
  readonly sum: number;
  readonly unknown: number;
}

export interface CostGroup {
  readonly taskClass: string;
  readonly tries: number;
  readonly verified: number;
  readonly inputFresh: Counted;
  readonly inputCached: Counted;
  readonly output: Counted;
  readonly usd: Counted;
  /** So many tries have no price, because a model on this computer did them. They are in the sum of `usd` with nothing. */
  readonly unpriced: number;
  readonly wallMs: Counted;
  /** The share of the input that came from the cache, or null when it is unknown or there was none. */
  readonly cacheShare: number | null;
  /** Null when nothing was finished, when a part is unknown, and when a part has no price. None of them is free. */
  readonly usdPerVerified: number | null;
  readonly msPerVerified: number | null;
}

export interface CostReport {
  readonly groups: readonly CostGroup[];
  readonly all: CostGroup;
  /** Dollars for a finished task with its part of the work that belongs to no single one: trials, indexes, jobs in the background. */
  readonly allInUsdPerVerified: number | null;
}

/** `shared` is the cost of the work in the same time that belongs to no single task. Null: it is unknown. */
export function costReport(rows: readonly CostRow[], shared: number | null): CostReport {
  const classes = [...new Set(rows.map((row) => row.taskClass))].sort();
  const all = groupOf("all", rows);
  const isPriced = all.usd.unknown === 0 && all.unpriced === 0;
  const total = !isPriced || shared === null ? null : all.usd.sum + shared;
  return {
    groups: classes.map((name) =>
      groupOf(
        name,
        rows.filter((row) => row.taskClass === name),
      ),
    ),
    all,
    allInUsdPerVerified: total === null || all.verified === 0 ? null : total / all.verified,
  };
}

function groupOf(taskClass: string, rows: readonly CostRow[]): CostGroup {
  const counted = (value: (row: CostRow) => number | null): Counted => {
    const values = rows.map(value);
    const said = values.filter((one) => one !== null);
    return { sum: said.reduce((sum, one) => sum + one, 0), unknown: values.length - said.length };
  };
  const verified = rows.filter((row) => row.isVerified).length;
  const unpriced = rows.filter((row) => row.isUnpriced === true).length;
  const inputFresh = counted((row) => row.inputFresh);
  const inputCached = counted((row) => row.inputCached);
  const usd = counted((row) => row.usd);
  const wallMs = counted((row) => row.wallMs);
  const per = ({ sum, unknown }: Counted) =>
    verified === 0 || unknown > 0 ? null : sum / verified;
  const input = inputFresh.sum + inputCached.sum;
  const isTold = inputFresh.unknown === 0 && inputCached.unknown === 0 && input > 0;
  return {
    ...{ taskClass, tries: rows.length, verified, inputFresh, inputCached, usd, unpriced, wallMs },
    output: counted((row) => row.output),
    cacheShare: isTold ? inputCached.sum / input : null,
    usdPerVerified: unpriced > 0 ? null : per(usd),
    msPerVerified: per(wallMs),
  };
}
