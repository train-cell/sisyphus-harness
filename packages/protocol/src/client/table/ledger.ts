/**
 * The `ledger.*` methods: sessions, telemetry, spans, snapshots, the run stream, the outbox, handoffs, entries and
 * retention (ledger.rs). The records are the ledger's own serde types; an optional field the ledger writes as null is
 * nullable, and a field that a method does not validate as an ID is a string.
 */
import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import type { Check } from "../checks.ts";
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
import { type Page, page } from "./page.ts";
import { type Specs, SYSTEM } from "./shape.ts";
import type { Listing } from "./store.ts";
import { type UsedParts, usedParts } from "./work.ts";

type RunEvent = ContractTypes["RunEvent"];
type Surface = ContractTypes["Surface"];
type RunMode = ContractTypes["RunMode"];
type SessionStatus = ContractTypes["SessionStatus"];

export const EVENT_KINDS = [
  "task_done",
  "task_fail",
  "user_correction",
  "retry",
  "compaction",
  "tool_error",
  "capability_gap",
  "tokenizer_drift",
  "cost_spike",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export type StatusCode = "OK" | "ERROR" | "UNSET";
export type OutboxState = "pending" | "acked" | "unknown" | "dead_letter";

export interface SessionRecord {
  readonly session_id: string;
  readonly parent_session_id: string | null;
  readonly forked_from_turn: number | null;
  readonly project_id: string | null;
  readonly repo_root: string | null;
  readonly worktree_path: string | null;
  readonly git_branch: string | null;
  readonly surface: Surface;
  readonly mode: RunMode;
  readonly model_profile: string;
  readonly status: SessionStatus;
  readonly created_at: string;
  readonly updated_at: string;
}
export interface TelemetryRecord {
  readonly event_id: string;
  readonly ts_utc: string;
  /** Where it came from. What a trial or a test has caused says nothing about the work of a person. */
  readonly origin_id: ContractTypes["OriginId"];
  readonly session_hash: string;
  readonly project_id: string | null;
  readonly model_id: string;
  readonly kind: EventKind;
  readonly failure_class: string | null;
  readonly gap_signature: string | null;
  readonly completion_tokens: number | null;
  readonly wall_ms: number | null;
  readonly provider_id: string;
  readonly metadata: JsonValue;
}
export interface NewTelemetry {
  readonly origin_id: string;
  readonly session_hash: string;
  readonly project_id?: string | null;
  readonly model_id: string;
  readonly provider_id: string;
  readonly kind: EventKind;
  readonly failure_class?: string | null;
  readonly gap_signature?: string | null;
  readonly artifact_versions: JsonValue;
  readonly prompt_tokens?: number | null;
  readonly cached_tokens?: number | null;
  readonly completion_tokens?: number | null;
  readonly predicted_tokens?: number | null;
  readonly wall_ms?: number | null;
  readonly ttft_ms?: number | null;
  readonly decode_tps?: number | null;
  readonly metadata: JsonValue;
}
export interface CountedCode {
  readonly code: string;
  readonly times: number;
}
/** The calls of one tool that ended in the same way. */
export interface ObservedStep {
  readonly tool: string;
  /** Null: they worked. */
  readonly code: string | null;
  readonly times: number;
  /** The last call of the tool ended like this, so nothing repaired it. */
  readonly is_last: boolean;
  readonly total_ms: number;
  readonly longest_ms: number;
}
/** A run that has ended, in codes and numbers and without a word of it (observe.rs says what each member means). */
export interface ObservedRun {
  readonly seq: number;
  readonly run_id: string;
  readonly task_id: string;
  readonly went_on_as: string | null;
  readonly is_helper: boolean;
  readonly conversation_id: string;
  readonly project_id: string | null;
  readonly mode: string;
  /** The origins of everything that it came from. `unknown` stands for one that nobody wrote down. */
  readonly came_from: string[];
  readonly state: string;
  readonly state_reason: string | null;
  readonly ended_utc: string;
  readonly wall_ms: number | null;
  readonly provider_id: string | null;
  readonly model_id: string | null;
  readonly task_class: string | null;
  readonly language: string | null;
  readonly project_type: string | null;
  /** The digest of what stood behind the choice of the model: rules, template, settings and computer. */
  readonly policy: string | null;
  readonly prompt_tokens: number | null;
  readonly cached_tokens: number | null;
  readonly completion_tokens: number | null;
  readonly cost_usd: number | null;
  readonly turns: number;
  readonly compactions: number;
  readonly repairs: number;
  readonly checks: readonly {
    readonly kind: string;
    readonly is_required: boolean;
    readonly outcome: string;
    readonly times: number;
  }[];
  readonly retries: CountedCode[];
  readonly refused_answers: CountedCode[];
  /** How often the model has read a whole output after its short form, by the name of the form. */
  readonly asked_filters: CountedCode[];
  readonly steps: ObservedStep[];
  /** Null when the worker did not say it. That is not the same as nothing. */
  readonly used: UsedParts | null;
  readonly same_request_as: string | null;
  readonly same_work_as: string | null;
}
export interface GapCount {
  readonly gap_signature: string;
  readonly count: number;
}
/** One trace in a list, without its spans. */
export interface TraceSummary {
  readonly trace_id: string;
  readonly session_id: string | null;
  readonly project_id: string | null;
  readonly turn_index: number | null;
  /** The name of the span that began first. */
  readonly name: string;
  readonly spans: number;
  readonly errors: number;
  readonly wall_ms: number;
  readonly ended_utc: string;
}
/** One turn in the list of a session: what its context held, without the messages. */
export interface TurnSummary {
  readonly snapshot_id: string;
  readonly turn_index: number;
  readonly parent_snapshot_id: string | null;
  readonly created_utc: string;
  readonly model_id: string;
  readonly git_branch: string | null;
  readonly git_head_sha: string | null;
  readonly context_budget: JsonValue;
  /** How many hooks ran in it. */
  readonly hooks: number;
  readonly is_compacted: boolean;
}
export interface SpanRecord {
  readonly span_id: string;
  readonly trace_id: string;
  readonly parent_span_id: string | null;
  readonly name: string;
  readonly start_ns: number;
  readonly end_ns: number;
  readonly status: StatusCode;
  readonly attributes: JsonValue;
}
export interface SnapshotRecord {
  readonly snapshot_id: string;
  readonly session_id: string;
  readonly turn_index: number;
  readonly parent_snapshot_id: string | null;
  readonly model_id: string;
  readonly context_budget: JsonValue;
  readonly messages_manifest: JsonValue;
  readonly hooks_executed: JsonValue;
  readonly compaction_diff: JsonValue | null;
  readonly pinned_state: JsonValue;
}
export interface HandoffContent {
  readonly project_id: string;
  readonly repo_root: string;
  readonly git_branch: string | null;
  readonly session_id: string;
  readonly compaction_epoch: number;
  readonly active_contract: JsonValue | null;
  readonly open_acs: JsonValue | null;
  readonly pinned_state: JsonValue;
  readonly summary_md: string;
}
export interface HandoffRecord {
  readonly handoff_id: string;
  readonly content: HandoffContent;
  readonly created_at: string;
}
export interface OutboxRecord {
  readonly outbox_id: string;
  readonly target: string;
  readonly idempotency_key: string;
  readonly payload: JsonValue;
  readonly attempts: number;
  readonly next_retry_utc: string;
  readonly last_error: string | null;
  readonly state: OutboxState;
}
/** An entry with its place in the tree of its session. */
export interface EntryNode {
  /** Grows with every entry of every branch. */
  readonly seq: number;
  readonly entry: EntryRecord;
  /** The run of this session that wrote it. Null for a copy in a fork, and for an entry that no run wrote. */
  readonly run_id: string | null;
  /** The handles of the exact message, in order. */
  readonly message: string[] | null;
}
export interface EntryNodes {
  readonly nodes: EntryNode[];
  /** The runs of the session that have not ended, oldest first. */
  readonly open_runs: string[];
}
export interface EntryRecord {
  readonly entry_id: string;
  readonly session_id: string;
  readonly parent_entry_id: string | null;
  readonly turn_index: number;
  readonly role: string;
  readonly content_sha256: string;
  readonly created_at: string;
}
export interface PruneReport {
  readonly frames_pruned: number;
  readonly spans: { readonly spans_moved: number; readonly day_rows_written: number };
}

export interface LedgerMethods {
  "ledger.session_create": {
    params: {
      session_id?: string;
      surface: Surface;
      mode: RunMode;
      model_profile: string;
      project_id?: string | null;
      repo_root?: string | null;
      worktree_path?: string | null;
      git_branch?: string | null;
    };
    result: SessionRecord;
  };
  "ledger.session_get": { params: { session_id: string }; result: SessionRecord };
  "ledger.session_list": {
    params: { project_id?: string; limit?: number };
    result: { sessions: SessionRecord[] };
  };
  "ledger.session_update": {
    params: { session_id: string; status: SessionStatus; expected?: string | null };
    result: SessionRecord;
  };
  "ledger.record_telemetry": { params: NewTelemetry; result: string | null };
  "ledger.query_telemetry": {
    params: { kind?: EventKind | null; since_utc: string; limit: number };
    result: TelemetryRecord[];
  };
  /** The runs that have ended and that the observer has not looked at, the oldest first. */
  "ledger.observe": {
    params: { limit: number };
    result: { after: number; runs: ObservedRun[]; through: number };
  };
  /** Keeps the findings of such a page and goes on behind it. On low disk neither happens. */
  "ledger.keep_findings": {
    params: { after: number; through: number; events: NewTelemetry[] };
    result: { is_kept: boolean };
  };
  "ledger.query_gaps": { params: { since_utc: string }; result: GapCount[] };
  "ledger.write_span": {
    params: {
      span_id?: string | null;
      trace_id: string;
      parent_span_id?: string | null;
      session_id?: string | null;
      turn_index?: number | null;
      name: string;
      start_ns: number;
      end_ns: number;
      status: StatusCode;
      attributes: JsonValue;
      events: JsonValue;
    };
    result: string | null;
  };
  "ledger.query_trace": { params: { trace_id: string }; result: SpanRecord[] };
  /** A page may hold fewer than were asked for, or none, while its cursor leads to more. */
  "ledger.list_traces": {
    params: Listing & { project_id?: string | null };
    result: Page<TraceSummary>;
  };
  "ledger.session_turns": { params: Listing & { session_id: string }; result: Page<TurnSummary> };
  "ledger.save_turn_snapshot": {
    params: {
      session_id: string;
      turn_index: number;
      parent_snapshot_id?: string | null;
      project_id?: string | null;
      git_branch?: string | null;
      git_head_sha?: string | null;
      model_id: string;
      tokenizer_profile_id: string;
      context_budget: JsonValue;
      messages_manifest: JsonValue;
      hooks_executed: JsonValue;
      compaction_diff?: JsonValue | null;
      pinned_state: JsonValue;
    };
    result: { snapshot: SnapshotRecord; created: boolean };
  };
  "ledger.get_turn_snapshots": {
    params: { session_id: string; turn_index: number };
    result: SnapshotRecord;
  };
  "ledger.fork_session": {
    params: {
      source_id: string;
      at_turn: number;
      /** The fork gets the path to this entry and no other branch. The turn is the one of the entry. */
      at_entry?: string | null;
      new_id?: string | null;
    };
    result: SessionRecord;
  };
  "ledger.append_stream_event": {
    params: { run_id: string; lease_epoch: number; text: string };
    result: { written: number; replayed: boolean };
  };
  "ledger.replay_stream_events": {
    params: { run_id: string; after_seq: number; limit: number };
    result: RunEvent[];
  };
  "ledger.outbox_enqueue": {
    params: { target: string; key: string; payload: JsonValue; next_retry_utc: string };
    result: { outbox: OutboxRecord; created: boolean };
  };
  /** What waits for one target, oldest first. */
  "ledger.outbox_pending": {
    /** `after` is the last row of the page before. */
    params: { target: string; limit: number; after?: string };
    result: OutboxRecord[];
  };
  "ledger.outbox_ack": { params: { outbox_id: string }; result: OutboxRecord };
  "ledger.save_handoff": {
    params: {
      project_id: string;
      repo_root: string;
      git_branch?: string | null;
      session_id: string;
      compaction_epoch: number;
      active_contract?: JsonValue | null;
      open_acs?: JsonValue | null;
      pinned_state: JsonValue;
      summary_md: string;
    };
    result: { handoff: HandoffRecord; created: boolean };
  };
  "ledger.get_latest_handoff": {
    params: { session_id: string };
    result: HandoffRecord | null;
  };
  "ledger.prune_expired": { params: Record<never, never>; result: PruneReport };
  "ledger.append_entry": {
    params: {
      entry_id?: string | null;
      session_id: string;
      parent_entry_id?: string | null;
      turn_index: number;
      role: string;
      body: string;
      project_id?: string | null;
    };
    result: EntryRecord;
  };
  "ledger.get_branch": { params: { leaf_entry_id: string }; result: EntryRecord[] };
  /** Every branch of a session, oldest entry first, after a `seq`. */
  "ledger.session_entries": {
    params: { session_id: string; after: number; limit: number };
    result: EntryNodes;
  };
}

/** A record of the ledger, as the ledger writes it, for a check that returns it unchanged. */
function record<T extends object>(shape: Parameters<typeof object<T>>[0]): Check<T> {
  return object<T>(shape);
}

const kind = oneOf<EventKind>(...EVENT_KINDS);
const statusCode = oneOf<StatusCode>("OK", "ERROR", "UNSET");
const outboxState = oneOf<OutboxState>("pending", "acked", "unknown", "dead_letter");
const id = contract("Id");
const json = anyJson;
const newTelemetry = object<NewTelemetry>({
  origin_id: str,
  session_hash: str,
  project_id: optional(nullable(str)),
  model_id: str,
  provider_id: str,
  kind,
  failure_class: optional(nullable(str)),
  gap_signature: optional(nullable(str)),
  artifact_versions: json,
  prompt_tokens: optional(nullable(int)),
  cached_tokens: optional(nullable(int)),
  completion_tokens: optional(nullable(int)),
  predicted_tokens: optional(nullable(int)),
  wall_ms: optional(nullable(int)),
  ttft_ms: optional(nullable(int)),
  decode_tps: optional(nullable(num)),
  metadata: json,
});
const counted = record<CountedCode>({ code: str, times: int });
const observedRun = record<ObservedRun>({
  seq: int,
  run_id: str,
  task_id: str,
  went_on_as: nullable(str),
  is_helper: bool,
  conversation_id: str,
  project_id: nullable(str),
  mode: str,
  came_from: list(str),
  state: str,
  state_reason: nullable(str),
  ended_utc: str,
  wall_ms: nullable(int),
  provider_id: nullable(str),
  model_id: nullable(str),
  task_class: nullable(str),
  language: nullable(str),
  project_type: nullable(str),
  policy: nullable(str),
  prompt_tokens: nullable(int),
  cached_tokens: nullable(int),
  completion_tokens: nullable(int),
  cost_usd: nullable(num),
  turns: int,
  compactions: int,
  repairs: int,
  checks: list(
    record<ObservedRun["checks"][number]>({
      kind: str,
      is_required: bool,
      outcome: str,
      times: int,
    }),
  ),
  retries: list(counted),
  refused_answers: list(counted),
  asked_filters: list(counted),
  steps: list(
    record<ObservedStep>({
      tool: str,
      code: nullable(str),
      times: int,
      is_last: bool,
      total_ms: int,
      longest_ms: int,
    }),
  ),
  used: nullable(object<UsedParts>(usedParts)),
  same_request_as: nullable(str),
  same_work_as: nullable(str),
});
const jsonOrNull = optional(nullable(anyJson));
const surface = contract("Surface");
const mode = contract("RunMode");
const sessionStatus = contract("SessionStatus");

const sessionRecord = record<SessionRecord>({
  session_id: str,
  parent_session_id: nullable(str),
  forked_from_turn: nullable(int),
  project_id: nullable(str),
  repo_root: nullable(str),
  worktree_path: nullable(str),
  git_branch: nullable(str),
  surface,
  mode,
  model_profile: str,
  status: sessionStatus,
  created_at: str,
  updated_at: str,
});
const snapshotRecord = record<SnapshotRecord>({
  snapshot_id: str,
  session_id: str,
  turn_index: int,
  parent_snapshot_id: nullable(str),
  model_id: str,
  context_budget: json,
  messages_manifest: json,
  hooks_executed: json,
  compaction_diff: nullable(json),
  pinned_state: json,
});
const handoffContent = record<HandoffContent>({
  project_id: str,
  repo_root: str,
  git_branch: nullable(str),
  session_id: str,
  compaction_epoch: int,
  active_contract: nullable(json),
  open_acs: nullable(json),
  pinned_state: json,
  summary_md: str,
});
const handoffRecord = record<HandoffRecord>({
  handoff_id: str,
  content: handoffContent,
  created_at: str,
});
const outboxRecord = record<OutboxRecord>({
  outbox_id: str,
  target: str,
  idempotency_key: str,
  payload: json,
  attempts: int,
  next_retry_utc: str,
  last_error: nullable(str),
  state: outboxState,
});
const entryRecord = record<EntryRecord>({
  entry_id: str,
  session_id: str,
  parent_entry_id: nullable(str),
  turn_index: int,
  role: str,
  content_sha256: str,
  created_at: str,
});
const entryNode = record<EntryNode>({
  seq: int,
  entry: entryRecord,
  run_id: nullable(str),
  message: nullable(list(str)),
});

export const ledgerSpecs: Specs<LedgerMethods> = {
  "ledger.session_create": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewSession", result: "SessionRecord" },
    params: object<LedgerMethods["ledger.session_create"]["params"]>({
      session_id: optional(id),
      surface,
      mode,
      model_profile: str,
      project_id: optional(nullable(str)),
      repo_root: optional(nullable(str)),
      worktree_path: optional(nullable(str)),
      git_branch: optional(nullable(str)),
    }),
    result: sessionRecord,
  },
  "ledger.session_get": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SessionRef", result: "SessionRecord" },
    params: object<LedgerMethods["ledger.session_get"]["params"]>({ session_id: id }),
    result: sessionRecord,
  },
  "ledger.session_list": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SessionList", result: "SessionPage" },
    params: object<LedgerMethods["ledger.session_list"]["params"]>({
      project_id: optional(id),
      limit: optional(int),
    }),
    result: object<{ sessions: SessionRecord[] }>({ sessions: list(sessionRecord) }),
  },
  "ledger.session_update": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "SessionUpdate", result: "SessionRecord" },
    params: object<LedgerMethods["ledger.session_update"]["params"]>({
      session_id: id,
      status: sessionStatus,
      expected: optional(nullable(str)),
    }),
    result: sessionRecord,
  },
  "ledger.record_telemetry": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewTelemetry", result: "string|null" },
    params: newTelemetry,
    result: nullable(str),
  },
  "ledger.query_telemetry": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "TelemetryQuery", result: "[TelemetryRecord]" },
    params: object<LedgerMethods["ledger.query_telemetry"]["params"]>({
      kind: optional(nullable(kind)),
      since_utc: str,
      limit: int,
    }),
    result: list(
      record<TelemetryRecord>({
        event_id: str,
        ts_utc: str,
        origin_id: contract("OriginId"),
        session_hash: str,
        project_id: nullable(str),
        model_id: str,
        kind,
        failure_class: nullable(str),
        gap_signature: nullable(str),
        completion_tokens: nullable(int),
        wall_ms: nullable(int),
        provider_id: str,
        metadata: json,
      }),
    ),
  },
  "ledger.observe": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ObserveRequest", result: "UnreadRuns" },
    params: object<{ limit: number }>({ limit: int }),
    result: object<LedgerMethods["ledger.observe"]["result"]>({
      after: int,
      runs: list(observedRun),
      through: int,
    }),
  },
  "ledger.keep_findings": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "Findings", result: "FindingsKept" },
    params: object<LedgerMethods["ledger.keep_findings"]["params"]>({
      after: int,
      through: int,
      events: list(newTelemetry),
    }),
    result: object<{ is_kept: boolean }>({ is_kept: bool }),
  },
  "ledger.query_gaps": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SinceRequest", result: "[GapCount]" },
    params: object<{ since_utc: string }>({ since_utc: str }),
    result: list(record<GapCount>({ gap_signature: str, count: int })),
  },
  "ledger.write_span": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewSpan", result: "string|null" },
    params: object<LedgerMethods["ledger.write_span"]["params"]>({
      span_id: optional(nullable(str)),
      trace_id: str,
      parent_span_id: optional(nullable(str)),
      session_id: optional(nullable(str)),
      turn_index: optional(nullable(int)),
      name: str,
      start_ns: int,
      end_ns: int,
      status: statusCode,
      attributes: json,
      events: json,
    }),
    result: nullable(str),
  },
  "ledger.query_trace": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "TraceRequest", result: "[SpanRecord]" },
    params: object<{ trace_id: string }>({ trace_id: str }),
    result: list(
      record<SpanRecord>({
        span_id: str,
        trace_id: str,
        parent_span_id: nullable(str),
        name: str,
        start_ns: int,
        end_ns: int,
        status: statusCode,
        attributes: json,
      }),
    ),
  },
  "ledger.list_traces": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "TraceList", result: "TracePage" },
    params: object<LedgerMethods["ledger.list_traces"]["params"]>({
      project_id: optional(nullable(str)),
      limit: optional(int),
      cursor: optional(nullable(str)),
    }),
    result: page(
      object<TraceSummary>({
        trace_id: str,
        session_id: nullable(str),
        project_id: nullable(str),
        turn_index: nullable(int),
        name: str,
        spans: int,
        errors: int,
        wall_ms: int,
        ended_utc: str,
      }),
    ),
  },
  "ledger.session_turns": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "TurnList", result: "TurnPage" },
    params: object<LedgerMethods["ledger.session_turns"]["params"]>({
      session_id: str,
      limit: optional(int),
      cursor: optional(nullable(str)),
    }),
    result: page(
      object<TurnSummary>({
        snapshot_id: str,
        turn_index: int,
        parent_snapshot_id: nullable(str),
        created_utc: str,
        model_id: str,
        git_branch: nullable(str),
        git_head_sha: nullable(str),
        context_budget: json,
        hooks: int,
        is_compacted: bool,
      }),
    ),
  },
  "ledger.save_turn_snapshot": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewSnapshot", result: "SnapshotSaved" },
    params: object<LedgerMethods["ledger.save_turn_snapshot"]["params"]>({
      session_id: str,
      turn_index: int,
      parent_snapshot_id: optional(nullable(str)),
      project_id: optional(nullable(str)),
      git_branch: optional(nullable(str)),
      git_head_sha: optional(nullable(str)),
      model_id: str,
      tokenizer_profile_id: str,
      context_budget: json,
      messages_manifest: json,
      hooks_executed: json,
      compaction_diff: jsonOrNull,
      pinned_state: json,
    }),
    result: object<{ snapshot: SnapshotRecord; created: boolean }>({
      snapshot: snapshotRecord,
      created: bool,
    }),
  },
  "ledger.get_turn_snapshots": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SnapshotRequest", result: "SnapshotRecord" },
    params: object<LedgerMethods["ledger.get_turn_snapshots"]["params"]>({
      session_id: str,
      turn_index: int,
    }),
    result: snapshotRecord,
  },
  "ledger.fork_session": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ForkRequest", result: "SessionRecord" },
    params: object<LedgerMethods["ledger.fork_session"]["params"]>({
      source_id: str,
      at_turn: int,
      at_entry: optional(nullable(id)),
      new_id: optional(nullable(str)),
    }),
    result: sessionRecord,
  },
  "ledger.append_stream_event": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "AppendText", result: "AppendReply" },
    params: object<LedgerMethods["ledger.append_stream_event"]["params"]>({
      run_id: str,
      lease_epoch: int,
      text: str,
    }),
    result: object<{ written: number; replayed: boolean }>({ written: int, replayed: bool }),
  },
  "ledger.replay_stream_events": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ReplayRequest", result: "[RunEvent]" },
    params: object<LedgerMethods["ledger.replay_stream_events"]["params"]>({
      run_id: str,
      after_seq: int,
      limit: int,
    }),
    result: list(contract("RunEvent")),
  },
  "ledger.outbox_enqueue": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "OutboxRequest", result: "OutboxEnqueued" },
    params: object<LedgerMethods["ledger.outbox_enqueue"]["params"]>({
      target: str,
      key: str,
      payload: json,
      next_retry_utc: str,
    }),
    result: object<{ outbox: OutboxRecord; created: boolean }>({
      outbox: outboxRecord,
      created: bool,
    }),
  },
  "ledger.outbox_pending": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "OutboxPending", result: "[OutboxRecord]" },
    params: object<LedgerMethods["ledger.outbox_pending"]["params"]>({
      target: str,
      limit: int,
      after: optional(str),
    }),
    result: list(outboxRecord),
  },
  "ledger.outbox_ack": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "OutboxAck", result: "OutboxRecord" },
    params: object<{ outbox_id: string }>({ outbox_id: str }),
    result: outboxRecord,
  },
  "ledger.save_handoff": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewHandoff", result: "HandoffSaved" },
    params: object<LedgerMethods["ledger.save_handoff"]["params"]>({
      project_id: str,
      repo_root: str,
      git_branch: optional(nullable(str)),
      session_id: str,
      compaction_epoch: int,
      active_contract: jsonOrNull,
      open_acs: jsonOrNull,
      pinned_state: json,
      summary_md: str,
    }),
    result: object<{ handoff: HandoffRecord; created: boolean }>({
      handoff: handoffRecord,
      created: bool,
    }),
  },
  "ledger.get_latest_handoff": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "LatestHandoff", result: "HandoffRecord|null" },
    params: object<{ session_id: string }>({ session_id: str }),
    result: nullable(handoffRecord),
  },
  "ledger.prune_expired": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: null, result: "PruneReport" },
    params: object<Record<never, never>>({}),
    result: object<PruneReport>({
      frames_pruned: int,
      spans: object<PruneReport["spans"]>({ spans_moved: int, day_rows_written: int }),
    }),
  },
  "ledger.append_entry": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewEntry", result: "EntryRecord" },
    params: object<LedgerMethods["ledger.append_entry"]["params"]>({
      entry_id: optional(nullable(str)),
      session_id: str,
      parent_entry_id: optional(nullable(str)),
      turn_index: int,
      role: str,
      body: str,
      project_id: optional(nullable(str)),
    }),
    result: entryRecord,
  },
  "ledger.get_branch": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "BranchRequest", result: "[EntryRecord]" },
    params: object<{ leaf_entry_id: string }>({ leaf_entry_id: str }),
    result: list(entryRecord),
  },
  "ledger.session_entries": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "SessionEntries", result: "EntryNodes" },
    params: object<LedgerMethods["ledger.session_entries"]["params"]>({
      session_id: str,
      after: int,
      limit: int,
    }),
    result: record<EntryNodes>({ nodes: list(entryNode), open_runs: list(str) }),
  },
};
