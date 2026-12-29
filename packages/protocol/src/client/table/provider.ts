/**
 * The `provider.*` methods: a run asks a provider of the owner through the kernel, which keeps the key (methods/provider.rs, decision
 * 0002 "Asking a provider"). Only the worker of a run may call them.
 */
import type { JsonValue } from "../../reader.ts";
import { anyJson, bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { type NoParams, OWNER_SYSTEM, type Specs, WORKER } from "./shape.ts";

export interface ProviderAsk {
  readonly run_id: string;
  /**
   * The reservation of `guards.reserve` that pays for this request and for no other one. It is of this run, of this provider and of the
   * model in the body, and the request may cost and have at most what it reserved.
   */
  readonly entry_id: string;
  /** The ID of a provider in `config/models.json`. */
  readonly provider: string;
  /** Below the address of the provider, for example `chat/completions`. */
  readonly path: string;
  /** Null or absent for a list of models. */
  readonly body?: JsonValue;
  /** The name of one of the keys that the person has given this provider. Absent: the first one. */
  readonly key_name?: string;
}

const providerAsk = object<ProviderAsk>({
  run_id: contract("Id"),
  entry_id: contract("Id"),
  provider: str,
  path: str,
  body: optional(anyJson),
  key_name: optional(str),
});

export interface ProviderAsked {
  readonly request_id: string;
}

export const providerAsked = object<ProviderAsked>({ request_id: str });

export interface ProviderRead {
  readonly run_id: string;
  readonly request_id: string;
  /** How long to wait for something new, 30 seconds at most. */
  readonly wait_ms?: number;
  /** Ends the request now. */
  readonly stop?: boolean;
}

export const providerRead = object<ProviderRead>({
  run_id: contract("Id"),
  request_id: str,
  wait_ms: optional(int),
  stop: optional(bool),
});

export interface ProviderHeader {
  readonly name: string;
  readonly value: string;
}

export const providerHeader = object<ProviderHeader>({ name: str, value: str });

export interface ProviderFailed {
  readonly code: string;
  readonly message: string;
}

export const providerFailed = object<ProviderFailed>({ code: str, message: str });

export interface ProviderPiece {
  /** Null while there is no answer. */
  readonly status: number | null;
  readonly headers: ProviderHeader[];
  readonly data_base64: string;
  /** Nothing more will come. */
  readonly has_ended: boolean;
  /** Why there is no whole answer. */
  readonly failed: ProviderFailed | null;
  /** What the request can have cost at most, in millionths of a dollar. */
  readonly most_micro_usd: number | null;
}

const providerPiece = object<ProviderPiece>({
  status: nullable(int),
  headers: list(providerHeader),
  data_base64: str,
  has_ended: bool,
  failed: nullable(providerFailed),
  most_micro_usd: nullable(int),
});

export interface ProviderLoad {
  /** The ID of a provider in `config/models.json`. */
  readonly provider: string;
  /** Requests that have not ended. */
  readonly open: number;
  /** Those of them of whose answer nothing has come yet. */
  readonly waiting: number;
}

const providerLoad = object<ProviderLoad>({ provider: str, open: int, waiting: int });

export interface ProvidersNow {
  /** By name. A provider without a request is not there. */
  readonly providers: ProviderLoad[];
}

const providersNow = object<ProvidersNow>({ providers: list(providerLoad) });

export interface RequestBegun {
  readonly run_id: string;
  /** The reservation that pays for the request. */
  readonly entry_id: string;
}

const none = object<NoParams>({});

export interface ProviderMethods {
  /** A run that asks a server on this computer itself: the first word of the answer is there. */
  "provider.has_begun": { params: RequestBegun; result: { is_known: boolean } };
  "provider.now": { params: NoParams; result: ProvidersNow };
  "provider.open_request": { params: ProviderAsk; result: ProviderAsked };
  "provider.read_answer": { params: ProviderRead; result: ProviderPiece };
}

export const providerSpecs: Specs<ProviderMethods> = {
  "provider.has_begun": {
    principals: WORKER,
    writes: false,
    repeat: "none",
    types: { params: "RequestBegun", result: "RequestKnown" },
    params: object<RequestBegun>({ run_id: contract("Id"), entry_id: contract("Id") }),
    result: object<{ is_known: boolean }>({ is_known: bool }),
  },
  "provider.now": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "ProvidersNow" },
    params: none,
    result: providersNow,
  },
  "provider.open_request": {
    principals: WORKER,
    writes: true,
    repeat: "not_safe",
    types: { params: "ProviderAsk", result: "ProviderAsked" },
    params: providerAsk,
    result: providerAsked,
  },
  "provider.read_answer": {
    principals: WORKER,
    writes: true,
    repeat: "not_safe",
    types: { params: "ProviderRead", result: "ProviderPiece" },
    params: providerRead,
    result: providerPiece,
  },
};
