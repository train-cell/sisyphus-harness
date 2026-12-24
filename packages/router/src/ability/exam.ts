/**
 * What a model gets to do when it is measured, in which order, and when more of it could not change the result any more (plan
 * Appendix J2). The kernel says at the end what the result allows. This only avoids work that proves nothing.
 */
import type { AbilityRules, ContractTypes } from "@harness/protocol";

export type AbilityFamily = ContractTypes["AbilityFamily"];
export type AbilityResult = ContractTypes["AbilityResult"];

/** A kind of exercise, with what one attempt may use. The examiner says it. */
export interface ExamFamily {
  readonly name: AbilityFamily;
  readonly time_limit_s: number;
  readonly token_limit: number;
}

export interface Step {
  readonly family: ExamFamily;
  readonly attempts: number;
  /** What is decided with it, or null when it only says something about the model. */
  readonly decides: 1 | 2 | null;
}

/** What gives no right only has to show whether the model can do it at all. What decides has as many as the rules ask for. */
const TELLING_ATTEMPTS = 5;
/** 95 % of the possible results lie inside this many standard deviations. */
const Z = 1.96;

type Rules = Pick<AbilityRules, "min_attempts" | "least_bound" | "small" | "large">;

/** What decides about small changes comes first, and the expensive exercises come last. */
export function stepsOf(families: readonly ExamFamily[], rules: Rules): Step[] {
  const decides = ({ name }: ExamFamily): Step["decides"] => {
    if (rules.small.includes(name)) return 1;
    return rules.large.includes(name) ? 2 : null;
  };
  const rank = { 1: 0, 0: 1, 2: 2 } as const;
  return families
    .map((family) => {
      const level = decides(family);
      return {
        family,
        decides: level,
        attempts: level === null ? TELLING_ATTEMPTS : rules.min_attempts,
      };
    })
    .sort((one, other) => rank[one.decides ?? 0] - rank[other.decides ?? 0]);
}

/** The lower end of the 95 % Wilson interval. The kernel counts it again and refuses another value. */
export function lowerBound(passed: number, attempts: number): number {
  if (attempts === 0) return 0;
  const share = passed / attempts;
  const square = (Z * Z) / attempts;
  const spread = Z * Math.sqrt((share * (1 - share) + square / 4) / attempts);
  return Math.max(0, (share + square / 2 - spread) / (1 + square));
}

/** Whether a kind of exercise can still pass when everything that is left goes well. Only what decides about a right ends early. */
export function isStillOpen(step: Step, results: readonly boolean[], rules: Rules): boolean {
  if (results.length >= step.attempts) return false;
  if (step.decides === null) return true;
  const failed = results.filter((isPassed) => !isPassed).length;
  return lowerBound(step.attempts - failed, step.attempts) >= rules.least_bound;
}

/** Whether the results so far reach level 1. Without it the exercises for level 2 could give nothing. */
export function mayGoLarge(results: readonly AbilityResult[], rules: Rules): boolean {
  return rules.small.every((name) =>
    results.some(
      (one) =>
        one.task_family === name &&
        one.attempts >= rules.min_attempts &&
        one.lower_bound >= rules.least_bound,
    ),
  );
}

export function resultOf(name: AbilityFamily, results: readonly boolean[]): AbilityResult {
  const passed = results.filter(Boolean).length;
  const attempts = results.length;
  return { task_family: name, attempts, passed, lower_bound: lowerBound(passed, attempts) };
}
