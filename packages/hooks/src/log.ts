/**
 * The record of every hook that ran (plan H5, Appendix A `hooks_executed`, §15). Each one is a span in the kernel, and each
 * turn has its list for the snapshot. Spans hold digests and numbers only: a reason or an argument can be private text.
 */
import { createHash } from "node:crypto";
import { type ContractTypes, decode, type KernelClient } from "@harness/protocol";
import type { Clock, TaskContract } from "@harness/runtime";
import type { HookInput } from "./rights.ts";

export type HookExecution = ContractTypes["HookExecution"];

export interface HookRecord {
  readonly input: HookInput;
  readonly execution: HookExecution;
  readonly security: boolean;
  /** The digest of the arguments that the hook got, and of those that the next one gets. */
  readonly beforeSha256: string;
  readonly afterSha256: string;
  /** What became of it for the call: a hook that failed can refuse, and a change can turn into a question. */
  readonly verdict: "allow" | "ask" | "deny";
  /** Why it failed, for people. Null when it did not. */
  readonly problem: string | null;
  readonly turn: number;
  /** The call of the tool that the hook belongs to. Absent for a hook of a turn or of the run. */
  readonly callId?: string;
}

export interface HookLog {
  /** Throws when the record cannot be written. */
  add(record: HookRecord): Promise<void>;
  /** The hooks of one turn, oldest first, for `hooks_executed` of its snapshot. */
  executions(turn: number): readonly HookExecution[];
}

/** As many as a snapshot can hold. All of them are in the spans. */
const MAX_IN_SNAPSHOT = 1_024;
/** A snapshot is saved soon after its turn, so older turns are let go. */
const MAX_TURNS = 64;

export class MemoryHookLog implements HookLog {
  readonly records: HookRecord[] = [];
  readonly #turns = new Map<number, HookExecution[]>();

  async add(record: HookRecord): Promise<void> {
    this.records.push(record);
    this.keep(record);
  }

  keep({ execution, turn }: HookRecord): void {
    const list = this.#turns.get(turn) ?? [];
    this.#turns.set(turn, list);
    const [oldest] = this.#turns.keys();
    if (this.#turns.size > MAX_TURNS && oldest !== undefined) this.#turns.delete(oldest);
    list.push(decode("HookExecution", withoutArguments(execution)));
    if (list.length > MAX_IN_SNAPSHOT) list.shift();
  }

  executions(turn: number): readonly HookExecution[] {
    return [...(this.#turns.get(turn) ?? [])];
  }
}

/** A changed argument can hold a secret, and the snapshot is kept. The span has its digest. */
function withoutArguments(execution: HookExecution): HookExecution {
  if (execution.decision === undefined) return execution;
  const { changed_arguments: _values, ...decision } = execution.decision;
  return { ...execution, decision };
}

export interface KernelLogOptions {
  readonly client: KernelClient;
  readonly contract: TaskContract;
  readonly modelId: string;
  readonly providerId: string;
  /** The trace that the spans belong to, and when it began. Without it the run is the trace. */
  readonly trace?: {
    readonly id: string;
    readonly startedMs: number;
    readonly parentSpanId?: string;
  };
  readonly startedMs: number;
  readonly clock: Pick<Clock, "now">;
  /** The span that a hook hangs below: the call of its tool, or else its turn. `startedMs` is when the hook began. */
  readonly parentOf?: (turn: number, callId: string | undefined, startedMs: number) => string;
  /** Where the run comes from. A run that nobody marked is one of the user. */
  readonly originId?: ContractTypes["OriginId"];
}

export class KernelHookLog implements HookLog {
  readonly #options: KernelLogOptions;
  readonly #turns = new MemoryHookLog();

  constructor(options: KernelLogOptions) {
    this.#options = options;
  }

  executions(turn: number): readonly HookExecution[] {
    return this.#turns.executions(turn);
  }

  async add(record: HookRecord): Promise<void> {
    this.#turns.keep(record);
    const { client, contract, trace, startedMs, clock } = this.#options;
    const { execution, input, turn } = record;
    const { status, duration_ms, decision } = execution;
    const ok = status === "ok";
    const origin = trace?.startedMs ?? startedMs;
    const end = Math.max(clock.now() - origin, duration_ms);
    const span_id = await client.call("ledger.write_span", {
      trace_id: trace?.id ?? contract.run_id,
      parent_span_id:
        this.#options.parentOf === undefined
          ? (trace?.parentSpanId ?? null)
          : this.#options.parentOf(turn, record.callId, origin + end - duration_ms),
      session_id: contract.session_id,
      turn_index: turn,
      name: "harness.hook.exec",
      start_ns: nanoseconds(end - duration_ms),
      end_ns: nanoseconds(end),
      status: ok ? "OK" : "ERROR",
      attributes: {
        event: execution.event,
        hook_id: execution.hook_id,
        security: record.security,
        hook_status: status,
        decision: decision?.action ?? null,
        verdict: record.verdict,
        duration_ms,
        output_bytes: execution.output_bytes,
        arguments_before_sha256: record.beforeSha256,
        arguments_after_sha256: record.afterSha256,
        tool_name: input.tool_name ?? null,
      },
      events: ok
        ? []
        : [{ name: "hook_error", offset_ns: nanoseconds(duration_ms), attributes: { status } }],
    });
    if (!ok) await this.#tellMetrics(record, span_id);
  }

  /** The failures of a hook are what a later repair of it starts from (plan H5, "Mode A"). */
  async #tellMetrics({ execution }: HookRecord, spanId: string | null): Promise<void> {
    const { client, contract, modelId, providerId } = this.#options;
    const { hook_id, event, status, duration_ms } = execution;
    await client.call("ledger.record_telemetry", {
      origin_id: this.#options.originId ?? "user",
      session_hash: createHash("sha256").update(contract.session_id).digest("hex"),
      project_id: contract.project.project_id,
      model_id: modelId,
      provider_id: providerId,
      kind: "tool_error",
      failure_class: "hook_error",
      artifact_versions: {},
      wall_ms: duration_ms,
      metadata: { hook_id, event, status, span_id: spanId },
    });
  }
}

const nanoseconds = (ms: number) => Math.round(ms) * 1_000_000;
