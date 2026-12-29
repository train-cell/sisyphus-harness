/**
 * The `trace.*` methods: the spans of one run for a collector of the owner (methods/trace.rs, decision D72). Only the connection of the
 * owner may call them.
 */
import { contract, int, list, nullable, object, str } from "../checks.ts";
import { OWNER, type Specs } from "./shape.ts";

/** What an export would send now, and what it leaves out. */
export interface TraceParcel {
  readonly run_id: string;
  /** The collector as `config/telemetry.json` has it, with its port. */
  readonly host: string;
  /** The path of that address. Of a part that can be a key only the beginning. */
  readonly path: string;
  /** The stored key that goes along, by its name, and the header in which it goes (decision D177). Null when none does. */
  readonly key_name: string | null;
  readonly key_header: string | null;
  readonly spans: number;
  /** The names of the attributes that go. */
  readonly attributes: string[];
  readonly spans_left_out: number;
  readonly attributes_left_out: number;
  readonly events_left_out: number;
  /** Each request as it would go, byte for byte. */
  readonly bodies: string[];
  /** Of the address and of every body. A yes names it. */
  readonly sha256: string;
}

export interface TraceExport {
  readonly run_id: string;
  /** The `sha256` of the parcel that the owner has seen. */
  readonly agreed_sha256: string;
}

export interface TraceExported {
  readonly run_id: string;
  readonly host: string;
  readonly spans: number;
  /** The spans in requests that the collector took, without those that it says it did not take. */
  readonly taken: number;
  /** `taken`, `refused` (the last request was not sent, or the collector said no) or `unknown`. */
  readonly outcome: string;
  readonly http_status: number | null;
  /** A code. Null when everything was taken. */
  readonly reason: string | null;
  readonly rejected: number;
}

export interface TraceMethods {
  "trace.export_preview": { params: { run_id: string }; result: TraceParcel };
  "trace.export_run": { params: TraceExport; result: TraceExported };
}

export const traceSpecs: Specs<TraceMethods> = {
  "trace.export_preview": {
    principals: OWNER,
    writes: false,
    repeat: "none",
    types: { params: "TraceLook", result: "TraceParcel" },
    params: object<{ run_id: string }>({ run_id: contract("Id") }),
    result: object<TraceParcel>({
      run_id: str,
      host: str,
      path: str,
      key_name: nullable(str),
      key_header: nullable(str),
      spans: int,
      attributes: list(str),
      spans_left_out: int,
      attributes_left_out: int,
      events_left_out: int,
      bodies: list(str),
      sha256: str,
    }),
  },
  "trace.export_run": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    // The kernel gives all requests of an export two minutes together.
    deadlineMs: 140_000,
    types: { params: "TraceExport", result: "TraceExported" },
    params: object<TraceExport>({
      run_id: contract("Id"),
      agreed_sha256: contract("Sha256"),
    }),
    result: object<TraceExported>({
      run_id: str,
      host: str,
      spans: int,
      taken: int,
      outcome: str,
      http_status: nullable(int),
      reason: nullable(str),
      rejected: int,
    }),
  },
};
