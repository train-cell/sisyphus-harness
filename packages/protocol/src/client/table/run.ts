/**
 * The `run.*` methods over the ledger's runs (run.rs). The records are the contracts of the schemas. An optional
 * field that the kernel leaves out is absent; one that it writes as null is nullable (serde writes None as null).
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { AFTER_OLD_COMMANDS, OWNER_SYSTEM, type Specs, WORKER, WORKER_READ } from "./shape.ts";
import { type WaitingApprovals, waitingApprovals } from "./trust.ts";

type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];
type TaskContract = ContractTypes["TaskContract"];
type TerminalState = ContractTypes["TerminalState"];
type ResultReceipt = ContractTypes["ResultReceipt"];
type CancelRequest = ContractTypes["CancelRequest"];
type EffectState = ContractTypes["EffectState"];
type OriginId = ContractTypes["OriginId"];
type RunMode = ContractTypes["RunMode"];
type RunState = ContractTypes["RunState"];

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

/** A run without its contract and its receipt. The goal is its beginning. */
export interface RunSummary {
  readonly run_id: string;
  readonly session_id: string;
  readonly parent_run_id: string | null;
  readonly project_id: string;
  readonly goal: string;
  readonly mode: RunMode;
  readonly origin_id: OriginId;
  readonly state: RunState;
  readonly state_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  /** Its program should be at work and is gone: it has ended without a word, or was killed. Another one can take the run over. */
  readonly is_lost: boolean;
}

const runSummary = object<RunSummary>({
  run_id: str,
  session_id: str,
  parent_run_id: nullable(str),
  project_id: str,
  goal: str,
  mode: contract("RunMode"),
  origin_id: contract("OriginId"),
  state: contract("RunState"),
  state_reason: nullable(str),
  created_at: str,
  updated_at: str,
  is_lost: bool,
});

/** A worker asks for a new token of its run. `lease_epoch` is the lease it holds. */
export interface RunRenew {
  readonly run_id: string;
  readonly lease_epoch: number;
}

/** The new token; it ends at the earlier of its own lifetime and the deadline of the run. */
export interface RunToken {
  readonly run_token: string;
  readonly expires_at: string;
}

export interface RunMethods {
  "run.submit": {
    params: {
      command_id?: string;
      contract: TaskContract;
      /** The run that asked for this one. Its origin counts, whatever this run says. */
      parent_run_id?: string;
      /** Where the work comes from (a flag of `ledger.record_telemetry`), stated once. */
      origin_id?: string;
    };
    result: { run: Run; run_token: string };
  };
  "run.get": { params: { run_id: string }; result: Run };
  "run.renew_token": { params: RunRenew; result: RunToken };
  "run.events": {
    params: { run_id: string; after_seq?: number; limit?: number; follow?: boolean };
    result: {
      run_id: string;
      events: RunEvent[];
      last_seq: number;
      head_seq: number;
      reset?: { cursor: number; snapshot: Run };
    };
  };
  "run.cancel": { params: CancelRequest; result: { run: Run } };
  "run.resume": {
    params: { command_id?: string; run_id: string };
    result: { run: Run; run_token: string };
  };
  "run.review": {
    params: { run_id: string };
    result: { run: Run; is_lost: boolean; effects: EffectRecord[]; approvals: WaitingApprovals };
  };
  "run.list": {
    params: {
      project_id?: string;
      session_id?: string;
      open?: boolean;
      origin_id?: OriginId;
      outcome?: TerminalState;
      git_branch?: string;
      since?: string;
      until?: string;
      cursor?: string;
      limit?: number;
    };
    result: { runs: RunSummary[]; next_cursor: string | null };
  };
  "run.receipt": {
    params: { run_id: string };
    result: { run_id: string; receipt: ResultReceipt | null };
  };
  "run.reconcile": { params: { run_id: string; effect_id: string }; result: EffectRecord };
}

export const effectRecord = object<EffectRecord>({
  effect_id: str,
  run_id: str,
  approval_id: nullable(str),
  kind: str,
  target: str,
  before_sha256: nullable(str),
  after_sha256: nullable(str),
  state: contract("EffectState"),
  updated_at: str,
});

export const runSpecs: Specs<RunMethods> = {
  "run.submit": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "RunSubmit", result: "RunWithToken" },
    params: object<RunMethods["run.submit"]["params"]>({
      command_id: optional(contract("Id")),
      contract: contract("TaskContract"),
      parent_run_id: optional(contract("Id")),
      origin_id: optional(str),
    }),
    result: object<RunMethods["run.submit"]["result"]>({ run: contract("Run"), run_token: str }),
  },
  "run.renew_token": {
    principals: WORKER,
    writes: false,
    repeat: "none",
    types: { params: "RunRenew", result: "RunToken" },
    params: object<RunRenew>({ run_id: contract("Id"), lease_epoch: int }),
    result: object<RunToken>({ run_token: str, expires_at: str }),
  },
  "run.get": {
    principals: WORKER_READ,
    writes: false,
    repeat: "none",
    types: { params: "RunRef", result: "Run" },
    params: object<RunMethods["run.get"]["params"]>({ run_id: contract("Id") }),
    result: contract("Run"),
  },
  "run.events": {
    principals: WORKER_READ,
    writes: false,
    repeat: "none",
    types: { params: "EventsRequest", result: "EventsReply" },
    params: object<RunMethods["run.events"]["params"]>({
      run_id: contract("Id"),
      after_seq: optional(int),
      limit: optional(int),
      follow: optional(bool),
    }),
    result: object<RunMethods["run.events"]["result"]>({
      run_id: str,
      events: list(contract("RunEvent")),
      last_seq: int,
      head_seq: int,
      reset: optional(
        object<{ cursor: number; snapshot: Run }>({ cursor: int, snapshot: contract("Run") }),
      ),
    }),
  },
  "run.cancel": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "CancelRequest", result: "RunReply" },
    params: contract("CancelRequest"),
    result: object<{ run: Run }>({ run: contract("Run") }),
  },
  "run.resume": {
    ...AFTER_OLD_COMMANDS,
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ResumeRequest", result: "RunWithToken" },
    params: object<RunMethods["run.resume"]["params"]>({
      command_id: optional(contract("Id")),
      run_id: contract("Id"),
    }),
    result: object<RunMethods["run.resume"]["result"]>({ run: contract("Run"), run_token: str }),
  },
  "run.review": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "RunRef", result: "ReviewReply" },
    params: object<RunMethods["run.review"]["params"]>({ run_id: contract("Id") }),
    result: object<RunMethods["run.review"]["result"]>({
      run: contract("Run"),
      is_lost: bool,
      effects: list(effectRecord),
      approvals: waitingApprovals,
    }),
  },
  "run.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "RunQuery", result: "RunPage" },
    params: object<RunMethods["run.list"]["params"]>({
      project_id: optional(contract("Id")),
      session_id: optional(contract("Id")),
      open: optional(bool),
      origin_id: optional(contract("OriginId")),
      outcome: optional(contract("TerminalState")),
      git_branch: optional(str),
      since: optional(str),
      until: optional(str),
      cursor: optional(str),
      limit: optional(int),
    }),
    result: object<RunMethods["run.list"]["result"]>({
      runs: list(runSummary),
      next_cursor: nullable(str),
    }),
  },
  "run.receipt": {
    principals: WORKER_READ,
    writes: false,
    repeat: "none",
    types: { params: "RunRef", result: "ReceiptReply" },
    params: object<RunMethods["run.receipt"]["params"]>({ run_id: contract("Id") }),
    result: object<RunMethods["run.receipt"]["result"]>({
      run_id: str,
      receipt: nullable(contract("ResultReceipt")),
    }),
  },
  "run.reconcile": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ReconcileRequest", result: "EffectRecord" },
    params: object<RunMethods["run.reconcile"]["params"]>({
      run_id: contract("Id"),
      effect_id: contract("Id"),
    }),
    result: effectRecord,
  },
};
