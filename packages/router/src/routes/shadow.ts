/**
 * Rules on trial (plan H8 "shadow mode"). They are worked out beside the real choice from what is known already. No model is asked for them,
 * nothing is changed by them, and an error in them is not an error of the task.
 */
import { createHash } from "node:crypto";
import { chooseRoute, type RouteChoice, type RouterInput } from "./choose.ts";
import type { Errand } from "./route.ts";
import type { RouterRules } from "./rules.ts";

export interface ShadowLook {
  readonly version: string;
  /** Null when the rules on trial would have let nobody do it. */
  readonly routeId: string | null;
  readonly agrees: boolean;
  /** Dollars that the other choice would have cost more for one finished task, as far as both are known. */
  readonly moreUsd: number | null;
}

export function shadowOf(
  errand: Errand,
  input: RouterInput,
  real: RouteChoice,
  trial: RouterRules,
): ShadowLook {
  const other = chooseRoute(errand, { ...input, rules: trial });
  const [mine, theirs] = [
    real.selected.record?.usdPerSuccess,
    other.selected?.record?.usdPerSuccess,
  ];
  return {
    version: trial.version,
    routeId: other.selected?.route.routeId ?? null,
    agrees: other.selected?.route.routeId === real.selected.route.routeId,
    moreUsd:
      mine === undefined || mine === null || theirs === undefined || theirs === null
        ? null
        : theirs - mine,
  };
}

/** A finished task about which both tables have said something. */
export interface Compared {
  readonly runId: string;
  readonly taskClass: string;
  readonly agrees: boolean;
}

export interface Sampled extends Compared {
  /** How many tasks this one stands for. */
  readonly weight: number;
}

/**
 * The tasks for a fair comparison of both tables, each done anew by both. Only the ones where the tables disagree would hide what the new
 * one does to all others, so a random part of the rest comes along. The seed decides, so that nobody picks.
 */
export function sampleForTrial(
  runs: readonly Compared[],
  size: { readonly differing: number; readonly agreeing: number },
  seed: string,
): Sampled[] {
  const draw = (group: readonly Compared[], most: number): Sampled[] => {
    const shuffled = [...group].sort((one, other) =>
      lot(seed, one.runId) < lot(seed, other.runId) ? -1 : 1,
    );
    const taken = shuffled.slice(0, Math.max(0, most));
    return taken.map((one) => ({ ...one, weight: group.length / taken.length }));
  };
  return [
    ...draw(
      runs.filter(({ agrees }) => !agrees),
      size.differing,
    ),
    ...draw(
      runs.filter(({ agrees }) => agrees),
      size.agreeing,
    ),
  ];
}

const lot = (seed: string, runId: string): string =>
  createHash("sha256").update(`${seed}\0${runId}`).digest("hex");

/**
 * The share of finished tasks in real work, from the results of a sample. Null when a part of the real work has nobody in the sample: then
 * nobody can say it.
 */
export function shareInRealWork(
  sample: readonly (Sampled & { readonly isDone: boolean })[],
  mix: Readonly<Record<string, number>>,
): number | null {
  let all = 0;
  let done = 0;
  for (const [taskClass, share] of Object.entries(mix)) {
    if (share <= 0) continue;
    const group = sample.filter((one) => one.taskClass === taskClass);
    const weight = group.reduce((sum, one) => sum + one.weight, 0);
    if (weight === 0) return null;
    const good = group.reduce((sum, one) => sum + (one.isDone ? one.weight : 0), 0);
    all += share;
    done += (share * good) / weight;
  }
  return all === 0 ? null : done / all;
}
