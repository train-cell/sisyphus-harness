/**
 * Rules on trial (plan H8 "shadow mode"). They are worked out beside the real choice from what is known already. No model is asked for them,
 * nothing is changed by them, and an error in them is not an error of the task.
 */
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
