/**
 * The method table of the client (decision 0002, "Method table"; plan Appendix B). Each method has its parameter
 * type, its answer type and whether it changes something. The parameters are checked before a request is sent and
 * the answer is checked before it is returned. A method that the kernel does not register answers -32601, and a
 * method that is not in this table cannot be called.
 */
import type { ContractTypes } from "../contracts.generated.ts";
import { ContractError } from "../errors.ts";
import {
  bool,
  type Check,
  contract,
  int,
  list,
  literal,
  nullable,
  object,
  optional,
  str,
} from "./checks.ts";

type Run = ContractTypes["Run"];
type RunEvent = ContractTypes["RunEvent"];
type TaskContract = ContractTypes["TaskContract"];
type CancelRequest = ContractTypes["CancelRequest"];
type ResultReceipt = ContractTypes["ResultReceipt"];

export interface MethodParams {
  "kernel.ping": Record<string, never>;
  "kernel.version": Record<string, never>;
  "kernel.health": Record<string, never>;
  "run.submit": { command_id: string; contract: TaskContract };
  "run.get": { run_id: string };
  "run.events": { run_id: string; after_seq?: number; limit?: number; follow?: boolean };
  "run.cancel": CancelRequest;
  "run.resume": { command_id: string; run_id: string };
  "run.receipt": { run_id: string };
  "store.put_blob": {
    project_id: string;
    retention_class: "temporary" | "session" | "evidence" | "permanent";
    data_hex: string;
  };
  "store.get_blob": { project_id: string; sha256: string; offset: number; length: number };
}

export interface MethodResults {
  "kernel.ping": { pong: true };
  "kernel.version": { server_version: string; protocol: { major: number; minor: number } };
  "kernel.health": { status: string; instance_id: string; server_version: string; clients: number };
  "run.submit": { run: Run; run_token: string };
  "run.get": Run;
  "run.events": {
    run_id: string;
    events: RunEvent[];
    last_seq: number;
    head_seq?: number;
    reset?: { cursor: number; snapshot: Run };
  };
  "run.cancel": { run: Run };
  "run.resume": { run: Run };
  "run.receipt": { run_id: string; receipt: ResultReceipt | null };
  "store.put_blob": { sha256: string; bytes: number; project_id: string; retention_class: string };
  /** Assumed until M1.1c defines store.get_blob: the bytes of one range as hexadecimal digits. */
  "store.get_blob": { sha256: string; size: number; offset: number; data_hex: string };
}

export type MethodName = keyof MethodParams;
export type ParamsOf<M extends MethodName> = MethodParams[M];
export type ResultOf<M extends MethodName> = MethodResults[M];

export interface MethodSpec<M extends MethodName> {
  /** True when the kernel changes something for this call. Such a call is never repeated by the client. */
  readonly writes: boolean;
  readonly params: Check<MethodParams[M]>;
  readonly result: Check<MethodResults[M]>;
}

const none = object<Record<string, never>>({}, true);
const pong = object<{ pong: true }>({ pong: literal(true) }, false);
const version = object<MethodResults["kernel.version"]>(
  {
    server_version: str,
    protocol: object({ major: int, minor: int }, false),
  },
  false,
);
const health = object<MethodResults["kernel.health"]>(
  { status: str, instance_id: str, server_version: str, clients: int },
  false,
);

const RETENTION: readonly string[] = ["temporary", "session", "evidence", "permanent"];

const retentionClass: Check<MethodParams["store.put_blob"]["retention_class"]> = (value, path) => {
  const text = str(value, path);
  if (!RETENTION.includes(text)) {
    throw new ContractError(
      "ERR_SCHEMA_ENUM",
      path,
      "retention_class is one of temporary, session, evidence, permanent",
    );
  }
  return text as MethodParams["store.put_blob"]["retention_class"];
};

export const METHODS: { readonly [M in MethodName]: MethodSpec<M> } = {
  "kernel.ping": { writes: false, params: none, result: pong },
  "kernel.version": { writes: false, params: none, result: version },
  "kernel.health": { writes: false, params: none, result: health },
  "run.submit": {
    writes: true,
    params: object({ command_id: contract("Id"), contract: contract("TaskContract") }, true),
    result: object({ run: contract("Run"), run_token: str }, false),
  },
  "run.get": {
    writes: false,
    params: object({ run_id: contract("Id") }, true),
    result: contract("Run"),
  },
  "run.events": {
    writes: false,
    params: object<MethodParams["run.events"]>(
      {
        run_id: contract("Id"),
        after_seq: optional(int),
        limit: optional(int),
        follow: optional(bool),
      },
      true,
    ),
    result: object(
      {
        run_id: str,
        events: list(contract("RunEvent")),
        last_seq: int,
        head_seq: optional(int),
        reset: optional(object({ cursor: int, snapshot: contract("Run") }, true)),
      },
      false,
    ),
  },
  "run.cancel": {
    writes: true,
    params: contract("CancelRequest"),
    result: object({ run: contract("Run") }, false),
  },
  "run.resume": {
    writes: true,
    params: object({ command_id: contract("Id"), run_id: contract("Id") }, true),
    result: object({ run: contract("Run") }, false),
  },
  "run.receipt": {
    writes: false,
    params: object({ run_id: contract("Id") }, true),
    result: object({ run_id: str, receipt: nullable(contract("ResultReceipt")) }, false),
  },
  "store.put_blob": {
    writes: true,
    params: object(
      {
        project_id: contract("Id"),
        retention_class: retentionClass,
        data_hex: str,
      },
      true,
    ),
    result: object({ sha256: str, bytes: int, project_id: str, retention_class: str }, false),
  },
  "store.get_blob": {
    writes: false,
    params: object({ project_id: contract("Id"), sha256: str, offset: int, length: int }, true),
    result: object({ sha256: str, size: int, offset: int, data_hex: str }, false),
  },
};

export function isMethod(name: string): name is MethodName {
  return Object.hasOwn(METHODS, name);
}
