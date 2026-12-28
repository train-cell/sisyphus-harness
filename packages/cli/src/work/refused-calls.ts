/**
 * After how many refusals in a row a run ends that nobody watches (plan §7.1 step 7, §6.2). The fourth refusal tells the model that nobody comes
 * (`approver.ts`), so it has some more tries then to do without a yes, or to end by itself and say what was missing.
 */
import type { FeatureFlag, FlagValue, KnownFlag } from "./flags.ts";

const USUAL = 10;
const [FEWEST, MOST] = [3, 200];

const isRight = (value: FlagValue | undefined): boolean =>
  value?.kind === "number" &&
  Number.isInteger(value.value) &&
  value.value >= FEWEST &&
  value.value <= MOST;

export const REFUSED_CALLS: KnownFlag = {
  flag_id: "run.refused_calls",
  what: `After so many calls in a row that were not allowed, a run ends where nobody can say yes, from ${FEWEST} to ${MOST} (${USUAL} when nothing is set)`,
  off: { kind: "number", value: USUAL },
  problem: (value) => (isRight(value) ? null : `must be a whole number from ${FEWEST} to ${MOST}`),
};

/** The number that the person has set for every model. The usual one when nothing is set, or something that makes no sense. */
export function mostRefusedCalls(rows: readonly FeatureFlag[]): number {
  const value = rows.find(({ flag_id }) => flag_id === REFUSED_CALLS.flag_id)?.value;
  return value !== undefined && isRight(value) ? Number(value.value) : USUAL;
}
