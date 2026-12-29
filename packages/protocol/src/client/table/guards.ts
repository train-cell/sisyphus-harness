/** The `guards.*` methods: locks, limits and switches for work as a whole (guards.rs, plan §10.6). */
import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import {
  anyJson,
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
import { type NoParams, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type BudgetEntry = ContractTypes["BudgetEntry"];

export interface LockName {
  readonly kind: "project" | "artifact" | "resource";
  readonly name: string;
}

const lockName = object<LockName>({
  kind: oneOf("project", "artifact", "resource"),
  name: str,
});

export interface Holder {
  /** The name that the holder gave itself. */
  readonly owner: string;
  readonly since_utc: string;
}

export interface LockHolder {
  /** Null when the lock is free. */
  readonly holder: Holder | null;
}

const lockHolder = object<LockHolder>({
  holder: nullable(object<Holder>({ owner: str, since_utc: str })),
});

export interface TrialRequest {
  readonly cluster_id: string;
  readonly artifact_id: string;
  readonly part: "evolution" | "growth";
  readonly run_id: string;
}

const trialRequest = object<TrialRequest>({
  cluster_id: str,
  artifact_id: contract("Id"),
  part: oneOf("evolution", "growth"),
  run_id: contract("Id"),
});

export interface LockRequest {
  readonly locks: LockName[];
  readonly owner: string;
  readonly wait_ms?: number;
  readonly trial?: TrialRequest;
}

const lockRequest = object<LockRequest>({
  locks: list(lockName),
  owner: str,
  wait_ms: optional(int),
  trial: optional(trialRequest),
});

export interface Trial {
  readonly trial_id: string;
  readonly cluster_id: string;
  readonly artifact_id: string;
  readonly begun_at_ms: number;
}

const trial = object<Trial>({
  trial_id: str,
  cluster_id: str,
  artifact_id: str,
  begun_at_ms: int,
});

export interface LockReply {
  readonly locks: LockName[];
  /** False when this owner held them on this connection already. True on asking again: they were lost meanwhile. */
  readonly is_new: boolean;
  readonly trial: Trial | null;
}

const lockReply = object<LockReply>({
  locks: list(lockName),
  is_new: bool,
  trial: nullable(trial),
});

export interface BudgetWish {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly attempt: number;
  readonly provider_id: string;
  readonly tokens_high: number;
  readonly cost_usd_high?: number | null;
  /** The turn of the run. All attempts of a turn count together against the limit of a turn. */
  readonly turn?: number;
  /** The model that is asked. The kernel sends a request only for a reservation that names its model. */
  readonly model_id?: string;
}

const budgetWish = object<BudgetWish>({
  run_id: contract("Id"),
  lease_epoch: int,
  attempt: int,
  provider_id: str,
  tokens_high: int,
  cost_usd_high: optional(nullable(num)),
  turn: optional(int),
  model_id: optional(str),
});

export interface BudgetRefusal {
  readonly code: string;
  readonly message: string;
}

const budgetRefusal = object<BudgetRefusal>({
  code: str,
  message: str,
});

export interface BudgetTotals {
  readonly reserved_tokens: number;
  readonly settled_tokens: number;
  readonly uncertain_tokens: number;
  readonly cost_known_usd: number;
  readonly unknown_cost_entries: number;
  readonly refunded_entries: number;
}

const budgetTotals = object<BudgetTotals>({
  reserved_tokens: int,
  settled_tokens: int,
  uncertain_tokens: int,
  cost_known_usd: num,
  unknown_cost_entries: int,
  refunded_entries: int,
});

export interface LimitShown {
  readonly path: string;
  readonly value: JsonValue;
  readonly set_by: "default" | "owner";
}

const limitShown = object<LimitShown>({
  path: str,
  value: anyJson,
  set_by: oneOf("default", "owner"),
});

export interface BudgetCheck {
  readonly fits: boolean;
  readonly refusal: BudgetRefusal | null;
  readonly run: BudgetTotals;
  readonly provider_day: BudgetTotals;
  readonly day: BudgetTotals;
  readonly month: BudgetTotals;
  /** The attempts of the turn that was asked about, and nothing when none was. */
  readonly turn: BudgetTotals;
  /** A day later than today that the clock has said before. All use since then counts for today, or for this month. */
  readonly later_day: string | null;
  readonly later_month: string | null;
  readonly limits: LimitShown[];
}

const budgetCheck = object<BudgetCheck>({
  fits: bool,
  refusal: nullable(budgetRefusal),
  run: budgetTotals,
  provider_day: budgetTotals,
  day: budgetTotals,
  month: budgetTotals,
  turn: budgetTotals,
  later_day: nullable(str),
  later_month: nullable(str),
  limits: list(limitShown),
});

export interface OwnerBudgetWish {
  readonly provider_id: string;
  readonly tokens_high: number;
  readonly cost_usd_high?: number | null;
}

const ownerBudgetWish = object<OwnerBudgetWish>({
  provider_id: str,
  tokens_high: int,
  cost_usd_high: optional(nullable(num)),
});

/** What the owner allows for all runs together. The limits of a run come on top. */
export interface OwnerBudget extends Omit<BudgetCheck, "run" | "turn"> {
  /** The requests of this month by the stored key that went with them. The limits count for the provider, whatever key it was. */
  readonly keys: readonly KeyUse[];
}

export interface KeyUse {
  readonly provider_id: string;
  /** Its name. */
  readonly key: string;
  readonly requests: number;
}

const keyUse = object<KeyUse>({ provider_id: str, key: str, requests: int });

const ownerBudget = object<OwnerBudget>({
  fits: bool,
  refusal: nullable(budgetRefusal),
  provider_day: budgetTotals,
  day: budgetTotals,
  month: budgetTotals,
  later_day: nullable(str),
  later_month: nullable(str),
  limits: list(limitShown),
  keys: list(keyUse),
});

export interface AutoPromoteState {
  readonly switched_on: boolean;
  readonly may_promote: boolean;
  readonly unsealed: string | null;
  readonly fault: string | null;
}

const autoPromoteState = object<AutoPromoteState>({
  switched_on: bool,
  may_promote: bool,
  unsealed: nullable(str),
  fault: nullable(str),
});

export interface Switches {
  readonly evolution_enabled: boolean;
  readonly growth_enabled: boolean;
  readonly fault: string | null;
  readonly autopromote: AutoPromoteState;
}

const switches = object<Switches>({
  evolution_enabled: bool,
  growth_enabled: bool,
  fault: nullable(str),
  autopromote: autoPromoteState,
});

export interface LockRelease {
  readonly locks: LockName[];
  readonly owner: string;
}

const lockRelease = object<LockRelease>({
  locks: list(lockName),
  owner: str,
});

export interface LockReleased {
  readonly released: boolean;
}

const lockReleased = object<LockReleased>({
  released: bool,
});

export interface BudgetReserve {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly attempt: number;
  readonly provider_id: string;
  readonly tokens_high: number;
  readonly cost_usd_high?: number | null;
  /** The turn of the run. All attempts of a turn count together against the limit of a turn. */
  readonly turn?: number;
  /** The model that is asked. The kernel sends a request only for a reservation that names its model. */
  readonly model_id?: string;
}

const budgetReserve = object<BudgetReserve>({
  run_id: contract("Id"),
  lease_epoch: int,
  attempt: int,
  provider_id: str,
  tokens_high: int,
  cost_usd_high: optional(nullable(num)),
  turn: optional(int),
  model_id: optional(str),
});

export interface SwitchChange {
  readonly evolution_enabled?: boolean;
  readonly growth_enabled?: boolean;
}

const switchChange = object<SwitchChange>({
  evolution_enabled: optional(bool),
  growth_enabled: optional(bool),
});

export interface BudgetSettle {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly entry_id: string;
  readonly outcome: "used" | "not_made" | "unknown";
  readonly tokens?: number;
  readonly cost_usd?: number;
  /** The whole input as the provider has counted it, for an answer that came to its end. It changes nothing about the money (plan H6). */
  readonly input_tokens?: number;
  /** What the call can have used at most, for a number that nobody knows. It only lowers the estimate, and the charge stays uncertain. */
  readonly at_most_tokens?: number;
  readonly at_most_cost_usd?: number;
}

const budgetSettle = object<BudgetSettle>({
  run_id: contract("Id"),
  lease_epoch: int,
  entry_id: contract("Id"),
  outcome: oneOf("used", "not_made", "unknown"),
  tokens: optional(int),
  cost_usd: optional(num),
  input_tokens: optional(int),
  at_most_tokens: optional(int),
  at_most_cost_usd: optional(num),
});

export interface GuardMethods {
  "guards.acquire_lock": { params: LockRequest; result: LockReply };
  "guards.check_budget": { params: BudgetWish; result: BudgetCheck };
  "guards.killswitch_status": { params: NoParams; result: Switches };
  /** Who holds a lock now. It takes nothing, so it never stands in the way of whoever wants the lock. */
  "guards.lock_holder": { params: LockName; result: LockHolder };
  "guards.owner_budget": { params: OwnerBudgetWish; result: OwnerBudget };
  "guards.release_lock": { params: LockRelease; result: LockReleased };
  "guards.reserve": { params: BudgetReserve; result: BudgetEntry };
  /** Whether changes that nobody has to decide about may come into use by themselves. Only the owner turns it on. */
  "guards.set_autopromote": { params: { readonly enabled: boolean }; result: Switches };
  "guards.set_killswitch": { params: SwitchChange; result: Switches };
  "guards.settle": { params: BudgetSettle; result: BudgetEntry };
}

export const guardSpecs: Specs<GuardMethods> = {
  "guards.acquire_lock": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "LockRequest", result: "LockReply" },
    params: lockRequest,
    result: lockReply,
  },
  "guards.check_budget": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "BudgetWish", result: "BudgetCheck" },
    params: budgetWish,
    result: budgetCheck,
  },
  "guards.killswitch_status": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Switches" },
    params: object<NoParams>({}),
    result: switches,
  },
  "guards.lock_holder": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "LockName", result: "LockHolder" },
    params: lockName,
    result: lockHolder,
  },
  "guards.owner_budget": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "OwnerBudgetWish", result: "OwnerBudget" },
    params: ownerBudgetWish,
    result: ownerBudget,
  },
  "guards.release_lock": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "LockRelease", result: "LockReleased" },
    params: lockRelease,
    result: lockReleased,
  },
  "guards.reserve": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "BudgetReserve", result: "BudgetEntry" },
    params: budgetReserve,
    result: contract("BudgetEntry"),
  },
  "guards.set_autopromote": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "AutoPromoteChange", result: "Switches" },
    params: object<{ readonly enabled: boolean }>({ enabled: bool }),
    result: switches,
  },
  "guards.set_killswitch": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SwitchChange", result: "Switches" },
    params: switchChange,
    result: switches,
  },
  "guards.settle": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "BudgetSettle", result: "BudgetEntry" },
    params: budgetSettle,
    result: contract("BudgetEntry"),
  },
};
