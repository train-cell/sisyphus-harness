/**
 * What tasks like this one became on each route (plan H8 "How routing becomes more accurate"). The counts come from finished runs, so they
 * show which routes were taken and not which ones would have been better. They can prove that a route is good enough, and nothing more.
 */
import { lowerBound } from "../ability/exam.ts";
import type { Errand, Route } from "./route.ts";

/** Finished tasks of one kind on one route, as the kernel counts them. */
export interface OutcomeRow {
  readonly provider_id: string;
  readonly model_id: string;
  readonly model_revision: string;
  /** Words, settings and computer with which the model worked. A change of them makes the old counts worthless. */
  readonly policy: string;
  readonly task_class: string;
  readonly language: string;
  readonly project_type: string;
  readonly tries: number;
  /** Tasks whose checks passed. */
  readonly verified: number;
  /** The cost of all tries, also of the failed ones, or null when one of them is unknown. */
  readonly cost_usd: number | null;
  /** In the same way. */
  readonly wall_ms: number | null;
}

export interface TrackRecord {
  readonly tries: number;
  readonly verified: number;
  /** The lower end of the 95 % range of the share of finished tasks. */
  readonly bound: number;
  /** Dollars for one finished task with everything that was tried for it. Null: unknown, or none was finished. */
  readonly usdPerSuccess: number | null;
  readonly msPerSuccess: number | null;
  /** How near these tasks are to this one. */
  readonly like: Likeness;
}

const LIKENESS = ["same", "same_language", "same_class"] as const;
export type Likeness = (typeof LIKENESS)[number];

/**
 * The record of a route for work like this one: of the same kind, language and sort of project when there is enough of it, and otherwise
 * of the nearest wider group. Null when even the widest has too few tries.
 */
export function recordOf(
  route: Route,
  policy: string,
  errand: Errand,
  rows: readonly OutcomeRow[],
  minTries: number,
): TrackRecord | null {
  const mine = rows.filter(
    (row) =>
      row.provider_id === route.providerId &&
      row.model_id === route.modelId &&
      row.model_revision === route.revision &&
      row.policy === policy &&
      row.task_class === errand.taskClass,
  );
  const fits: Readonly<Record<Likeness, (row: OutcomeRow) => boolean>> = {
    same: (row) => row.language === errand.language && row.project_type === errand.projectType,
    same_language: (row) => row.language === errand.language,
    same_class: () => true,
  };
  for (const like of LIKENESS) {
    const group = mine.filter(fits[like]);
    const tries = sum(group.map((row) => row.tries));
    if (tries < minTries) continue;
    const verified = sum(group.map((row) => row.verified));
    const per = (total: number | null) =>
      total === null || verified === 0 ? null : total / verified;
    return {
      ...{ tries, verified, like, bound: lowerBound(verified, tries) },
      usdPerSuccess: per(sumKnown(group.map((row) => row.cost_usd))),
      msPerSuccess: per(sumKnown(group.map((row) => row.wall_ms))),
    };
  }
  return null;
}

/**
 * The same for a route whose server does not answer. Nobody says then which version it has now, and an outage must not make a model look
 * weaker than it is. So the best that any version of it has shown stands for it.
 */
export function bestRecordOf(
  route: Route,
  errand: Errand,
  rows: readonly OutcomeRow[],
  minTries: number,
): TrackRecord | null {
  const mine = rows.filter(
    (row) => row.provider_id === route.providerId && row.model_id === route.modelId,
  );
  return mine
    .map(({ model_revision, policy }) =>
      recordOf({ ...route, revision: model_revision }, policy, errand, mine, minTries),
    )
    .reduce((best, one) => (one !== null && one.bound > (best?.bound ?? -1) ? one : best), null);
}

const sum = (values: readonly number[]): number => values.reduce((all, one) => all + one, 0);

/** One unknown part makes the sum unknown. It is not zero. */
const sumKnown = (values: readonly (number | null)[]): number | null =>
  values.reduce((all, one) => (all === null || one === null ? null : all + one), 0);
