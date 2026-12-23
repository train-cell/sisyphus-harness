/**
 * The `run.*` methods over the ledger's runs (run.rs). The records are the contracts of the schemas. An optional
 * field that the kernel leaves out is absent; one that it writes as null is nullable (serde writes None as null).
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { OWNER_SYSTEM, type Specs, WORKER_READ } from "./shape.ts";

type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];
type TaskContract = ContractTypes["TaskContract"];
type ResultReceipt = ContractTypes["ResultReceipt"];
type CancelRequest = ContractTypes["CancelRequest"];
type EffectState = ContractTypes["EffectState"];

/** An effect that a run prepares, as the ledger writes it. */
export interface EffectRecord {
  readonly effect_id: string;
  readonly run_id: string;
  readonly approval_id: string | null;
  readonly kind: string;
  readonly target: string;
  readonly before_sha256: string | null;
  readonly after_sha256: string | null;
  readonly state: EffectState;
  readonly updated_at: string;
}

export interface RunMethods {
  "run.submit": {
    params: { command_id: string; contract: TaskContract };
    result: { run: Run; run_token: string };
  };
  "run.get": { params: { run_id: string }; result: Run };
  "run.events": {
    params: { run_id: string; after_seq?: number; limit?: number; follow?: boolean };
    result: {
      run_id: string;
      events: RunEvent[];
      last_seq: number;
      head_seq?: number;
      reset?: { cursor: number; snapshot: Run };
    };
  };
  "run.cancel": { params: CancelRequest; result: { run: Run } };
  "run.resume": {
    params: { command_id: string; run_id: string };
    result: { run: Run; run_token: string };
  };
  "run.review": { params: { run_id: string }; result: { run: Run; effects: EffectRecord[] } };
  "run.receipt": {
    params: { run_id: string };
    result: { run_id: string; receipt: ResultReceipt | null };
  };
  "run.reconcile": { params: { run_id: string; effect_id: string }; result: EffectRecord };
}

const effectRecord = object<EffectRecord>(
  {
    effect_id: str,
    run_id: str,
    approval_id: nullable(str),
    kind: str,
    target: str,
    before_sha256: nullable(str),
    after_sha256: nullable(str),
    state: contract("EffectState"),
    updated_at: str,
  },
  false,
);

export const runSpecs: Specs<RunMethods> = {
  "run.submit": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: true,
    params: object<RunMethods["run.submit"]["params"]>(
      { command_id: contract("Id"), contract: contract("TaskContract") },
      true,
    ),
    result: object<RunMethods["run.submit"]["result"]>(
      { run: contract("Run"), run_token: str },
      false,
    ),
  },
  "run.get": {
    principals: WORKER_READ,
    writes: false,
    commandId: false,
    params: object<RunMethods["run.get"]["params"]>({ run_id: contract("Id") }, true),
    result: contract("Run"),
  },
  "run.events": {
    principals: WORKER_READ,
    writes: false,
    commandId: false,
    params: object<RunMethods["run.events"]["params"]>(
      {
        run_id: contract("Id"),
        after_seq: optional(int),
        limit: optional(int),
        follow: optional(bool),
      },
      true,
    ),
    result: object<RunMethods["run.events"]["result"]>(
      {
        run_id: str,
        events: list(contract("RunEvent")),
        last_seq: int,
        head_seq: optional(int),
        reset: optional(
          object<{ cursor: number; snapshot: Run }>(
            { cursor: int, snapshot: contract("Run") },
            true,
          ),
        ),
      },
      false,
    ),
  },
  "run.cancel": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: true,
    params: contract("CancelRequest"),
    result: object<{ run: Run }>({ run: contract("Run") }, false),
  },
  "run.resume": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: true,
    params: object<RunMethods["run.resume"]["params"]>(
      { command_id: contract("Id"), run_id: contract("Id") },
      true,
    ),
    result: object<RunMethods["run.resume"]["result"]>(
      { run: contract("Run"), run_token: str },
      false,
    ),
  },
  "run.review": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<RunMethods["run.review"]["params"]>({ run_id: contract("Id") }, true),
    result: object<RunMethods["run.review"]["result"]>(
      { run: contract("Run"), effects: list(effectRecord) },
      false,
    ),
  },
  "run.receipt": {
    principals: WORKER_READ,
    writes: false,
    commandId: false,
    params: object<RunMethods["run.receipt"]["params"]>({ run_id: contract("Id") }, true),
    result: object<RunMethods["run.receipt"]["result"]>(
      { run_id: str, receipt: nullable(contract("ResultReceipt")) },
      false,
    ),
  },
  "run.reconcile": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RunMethods["run.reconcile"]["params"]>(
      { run_id: contract("Id"), effect_id: contract("Id") },
      true,
    ),
    result: effectRecord,
  },
};
