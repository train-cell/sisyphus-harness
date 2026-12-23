/**
 * The `run.*` methods with which a worker writes about its own run, and those for a run whose worker is lost (work.rs;
 * decision 0002, "What a worker writes" and "A lost worker"). The kernel takes the lease epoch from the run token, so no
 * request names one. An effect is prepared by an event, then dispatched, then done, then settled, in this order.
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import { anyJson, contract, int, list, nullable, object, oneOf, optional, str } from "../checks.ts";
import { type EffectRecord, effectRecord } from "./run.ts";
import { OWNER_SYSTEM, type Specs, WORKER } from "./shape.ts";

type Run = ContractTypes["Run"];
type RunState = ContractTypes["RunState"];
type RunEventType = ContractTypes["RunEventType"];
type ResultReceipt = ContractTypes["ResultReceipt"];

/** An effect that an event prepares. An effect that needs an approval is prepared by the use of the approval instead. */
export interface EffectIntent {
  readonly kind: string;
  readonly target: string;
  readonly before_sha256?: string | null;
  readonly after_sha256?: string | null;
}

/** What the worker knows about an effect after it was dispatched. A timeout is `unknown`, never a failure. */
export type EffectOutcome = "confirmed" | "unknown";

export interface WorkerEvent {
  readonly run_id: string;
  readonly event_type: RunEventType;
  /** An object of at most 64 KiB. The kernel itself adds the state when the event moves the run. */
  readonly payload: JsonValue;
  readonly handle?: string | null;
  readonly correlation_id?: string | null;
  readonly next_state?: RunState | null;
  readonly state_reason?: string | null;
  readonly effects?: EffectIntent[] | null;
}

export interface EventReceipt {
  readonly run_id: string;
  readonly run_seq: number;
  readonly state: RunState;
  /** The effects that the event prepared, in the order of the request. */
  readonly effect_ids: string[];
}

export interface WorkMethods {
  "run.append_event": { params: WorkerEvent; result: EventReceipt };
  "run.dispatch_effect": { params: { run_id: string; effect_id: string }; result: EffectRecord };
  "run.settle_effect": {
    params: { run_id: string; effect_id: string; outcome: EffectOutcome };
    result: EffectRecord;
  };
  "run.finish": { params: { run_id: string; receipt: ResultReceipt }; result: { run: Run } };
  "run.take_over": { params: { run_id: string }; result: { run: Run; run_token: string } };
  "run.close": { params: { run_id: string }; result: { run: Run } };
}

const effectIntent = object<EffectIntent>({
  kind: str,
  target: str,
  before_sha256: optional(nullable(contract("Sha256"))),
  after_sha256: optional(nullable(contract("Sha256"))),
});

const written = { writes: true, repeat: "command_id" } as const;

export const workSpecs: Specs<WorkMethods> = {
  "run.append_event": {
    ...written,
    principals: WORKER,
    types: { params: "WorkerEvent", result: "EventReceipt" },
    params: object<WorkerEvent>({
      run_id: contract("Id"),
      event_type: contract("RunEventType"),
      payload: anyJson,
      handle: optional(nullable(str)),
      correlation_id: optional(nullable(contract("Id"))),
      next_state: optional(nullable(contract("RunState"))),
      state_reason: optional(nullable(str)),
      effects: optional(nullable(list(effectIntent))),
    }),
    result: object<EventReceipt>({
      run_id: str,
      run_seq: int,
      state: contract("RunState"),
      effect_ids: list(str),
    }),
  },
  "run.dispatch_effect": {
    ...written,
    principals: WORKER,
    types: { params: "DispatchRequest", result: "EffectRecord" },
    params: object<WorkMethods["run.dispatch_effect"]["params"]>({
      run_id: contract("Id"),
      effect_id: contract("Id"),
    }),
    result: effectRecord,
  },
  "run.settle_effect": {
    ...written,
    principals: WORKER,
    types: { params: "SettleRequest", result: "EffectRecord" },
    params: object<WorkMethods["run.settle_effect"]["params"]>({
      run_id: contract("Id"),
      effect_id: contract("Id"),
      outcome: oneOf("confirmed", "unknown"),
    }),
    result: effectRecord,
  },
  "run.finish": {
    ...written,
    principals: WORKER,
    types: { params: "FinishRequest", result: "RunReply" },
    params: object<WorkMethods["run.finish"]["params"]>({
      run_id: contract("Id"),
      receipt: contract("ResultReceipt"),
    }),
    result: object<{ run: Run }>({ run: contract("Run") }),
  },
  "run.take_over": {
    ...written,
    principals: OWNER_SYSTEM,
    types: { params: "RunRef", result: "RunWithToken" },
    params: object<{ run_id: string }>({ run_id: contract("Id") }),
    result: object<WorkMethods["run.take_over"]["result"]>({
      run: contract("Run"),
      run_token: str,
    }),
  },
  "run.close": {
    ...written,
    principals: OWNER_SYSTEM,
    types: { params: "RunRef", result: "RunReply" },
    params: object<{ run_id: string }>({ run_id: contract("Id") }),
    result: object<{ run: Run }>({ run: contract("Run") }),
  },
};
