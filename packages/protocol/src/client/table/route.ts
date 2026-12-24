/** The `route.*` methods: which model a task was given to, why, and what became of it (route.rs, plan §8.2 and H8). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, num, object, optional, str } from "../checks.ts";
import { type Page, page } from "./page.ts";
import { type NoParams, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type RouteDecision = ContractTypes["RouteDecision"];

/**
 * What the attempts of a run and of its helpers were charged. A cost that nobody knows is null, and never zero. It is zero
 * when no request counts and nothing shows a use, because the provider refused every one.
 */
export interface RouteCharged {
  readonly attempts: number;
  /** Attempts of these that go on, or of which nobody has said what they used. */
  readonly uncertain: number;
  /** The uncertain ones count with the most that they can have used, and `uncertain_tokens` says how much of it that is. */
  readonly tokens: number;
  readonly uncertain_tokens: number;
  readonly cost_usd: number | null;
  /** With the most that the uncertain ones can have cost. Null when that has no bound either. */
  readonly cost_usd_at_most: number | null;
}

export interface RouteRecord {
  /** `actual` comes from the receipt of the run, once it has ended. */
  readonly decision: RouteDecision;
  readonly decided_utc: string;
  readonly state: ContractTypes["RunState"];
  readonly state_reason: string | null;
  /** The run succeeded, and at least one of its checks passed. */
  readonly is_verified: boolean;
  readonly wall_ms: number | null;
  readonly charged: RouteCharged;
}

/** Finished tasks of one kind on one model, of real work only. */
export interface RouteOutcome {
  readonly provider_id: string;
  readonly model_id: string;
  readonly model_revision: string;
  readonly policy: string;
  readonly task_class: string;
  readonly language: string;
  readonly project_type: string;
  readonly tries: number;
  readonly verified: number;
  readonly cost_usd: number | null;
  readonly wall_ms: number | null;
}

export interface RouteQuery {
  readonly run_id?: string | null;
  readonly limit?: number;
  readonly cursor?: string | null;
}

export interface RouteMethods {
  /** Once for each step of a run. Another decision for the same step is refused. */
  "route.record": { params: RouteDecision; result: RouteRecord };
  /** The newest first. */
  "route.list": { params: RouteQuery; result: Page<RouteRecord> };
  "route.outcomes": {
    params: NoParams;
    result: { readonly outcomes: RouteOutcome[]; readonly looked_at_most: number };
  };
}

const record = object<RouteRecord>({
  decision: contract("RouteDecision"),
  decided_utc: str,
  state: contract("RunState"),
  state_reason: nullable(str),
  is_verified: bool,
  wall_ms: nullable(int),
  charged: object<RouteCharged>({
    attempts: int,
    uncertain: int,
    tokens: int,
    uncertain_tokens: int,
    cost_usd: nullable(num),
    cost_usd_at_most: nullable(num),
  }),
});

const outcome = object<RouteOutcome>({
  provider_id: str,
  model_id: str,
  model_revision: str,
  policy: str,
  task_class: str,
  language: str,
  project_type: str,
  tries: int,
  verified: int,
  cost_usd: nullable(num),
  wall_ms: nullable(int),
});

export const routeSpecs: Specs<RouteMethods> = {
  "route.record": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "RouteDecision", result: "RouteRecord" },
    params: contract("RouteDecision"),
    result: record,
  },
  "route.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "RouteQuery", result: "RoutePage" },
    params: object<RouteQuery>({
      run_id: optional(nullable(str)),
      limit: optional(int),
      cursor: optional(nullable(str)),
    }),
    result: page(record),
  },
  "route.outcomes": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "RouteOutcomes" },
    params: object<NoParams>({}),
    result: object<RouteMethods["route.outcomes"]["result"]>({
      outcomes: list(outcome),
      looked_at_most: int,
    }),
  },
};
