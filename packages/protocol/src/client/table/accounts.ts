/** What the changes of the harness have cost and saved (plan §10.5): `promotion.accounts` and `promotion.go_on`. */
import type { ContractTypes } from "../../contracts.generated.ts";
import {
  bool,
  contract,
  int,
  list,
  nullable,
  num,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { OWNER, OWNER_SYSTEM, type Specs } from "./shape.ts";

/** Tokens and dollars of the same requests: two measures of one thing, and never a sum. */
export interface Spent {
  readonly tokens: number;
  readonly cost_usd: number;
  /** False: a request had no price, and the dollars are "at least". */
  readonly is_cost_known: boolean;
}

/** What one task needs less with the new version, at least. Zero as long as the difference can be chance. */
export interface SavedEachTask {
  readonly tokens: number;
  readonly cost_usd: number | null;
  readonly sessions_old: number;
  readonly sessions_new: number;
}

export interface MeasuredSaving {
  readonly each: SavedEachTask;
  /** Tasks with the new version, from the canary on. */
  readonly tasks: number;
  readonly saved: Spent;
}

/** One trial, also one that has brought no change. */
export interface TrialAccount {
  readonly trial_id: string;
  readonly cluster_id: string;
  readonly artifact_id: string;
  readonly begun_at: string;
  readonly candidate_id: string | null;
  readonly status: ContractTypes["CandidateStatus"] | null;
  /** `safety` or `correctness`: it does not have to pay for itself. */
  readonly exempt_reason: string | null;
  readonly cost: Spent;
  readonly set_aside_tokens: number;
  /** Estimated. Nobody measures a person. */
  readonly reading_minutes: number;
  readonly saving: MeasuredSaving | null;
}

export interface MonthResult {
  readonly from_utc: string;
  readonly to_utc: string;
  readonly spent: Spent;
  readonly saved: Spent;
  readonly measure: "usd" | "tokens";
  /** Saved less spent, in that measure. */
  readonly result: number;
}

/** The harness begins no trial by itself, because a month has cost more than it saved. What of its record does not read is null. */
export interface EconomyPause {
  readonly began_at: string | null;
  readonly month: MonthResult | null;
}

/** The tries of lessons. A lesson repairs something wrong, so it does not have to pay for itself, and no month counts this. */
export interface LessonCosts {
  readonly last_30_days: Spent;
  readonly set_aside_tokens: number;
}

export interface EvolutionAccounts {
  readonly accounts: TrialAccount[];
  readonly last_30_days: MonthResult;
  /** From the beginning of the last month with costs that is over, until now. */
  readonly since_last_costs: MonthResult | null;
  /** The first moment at which a month is judged, or null while nothing was spent. */
  readonly judged_from: string | null;
  readonly pause: EconomyPause | null;
  readonly lessons: LessonCosts;
}

export interface AccountMethods {
  "promotion.accounts": { params: { readonly limit: number }; result: EvolutionAccounts };
  /** With a case: one trial for it, whatever the month says. Without: the pause ends. */
  "promotion.go_on": {
    params: { readonly cluster_id?: string | null };
    result: { readonly ended: EconomyPause | null };
  };
}

const spent = object<Spent>({ tokens: int, cost_usd: num, is_cost_known: bool });
const month = object<MonthResult>({
  from_utc: str,
  to_utc: str,
  spent,
  saved: spent,
  measure: oneOf("usd", "tokens"),
  result: num,
});
const pause = nullable(object<EconomyPause>({ began_at: nullable(str), month: nullable(month) }));

export const accountSpecs: Specs<AccountMethods> = {
  "promotion.accounts": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "AccountsRequest", result: "EvolutionAccounts" },
    params: object<AccountMethods["promotion.accounts"]["params"]>({ limit: int }),
    result: object<EvolutionAccounts>({
      accounts: list(
        object<TrialAccount>({
          trial_id: str,
          cluster_id: str,
          artifact_id: str,
          begun_at: str,
          candidate_id: nullable(str),
          status: nullable(contract("CandidateStatus")),
          exempt_reason: nullable(str),
          cost: spent,
          set_aside_tokens: int,
          reading_minutes: num,
          saving: nullable(
            object<MeasuredSaving>({
              each: object<SavedEachTask>({
                tokens: num,
                cost_usd: nullable(num),
                sessions_old: int,
                sessions_new: int,
              }),
              tasks: int,
              saved: spent,
            }),
          ),
        }),
      ),
      last_30_days: month,
      since_last_costs: nullable(month),
      judged_from: nullable(str),
      pause,
      lessons: object<LessonCosts>({ last_30_days: spent, set_aside_tokens: int }),
    }),
  },
  "promotion.go_on": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "GoOnRequest", result: "WentOn" },
    params: object<AccountMethods["promotion.go_on"]["params"]>({
      cluster_id: optional(nullable(str)),
    }),
    result: object<AccountMethods["promotion.go_on"]["result"]>({ ended: pause }),
  },
};
