/**
 * The `cron.*`, `memory.*`, `flags.*`, `profiles.*`, `arena.*` and `ideas.*` methods (records.rs). The records are the
 * ledger's own serde types. A page is `{items, next_cursor}`; a list without a page is a plain array.
 */

import { ContractError } from "../../errors.ts";
import type { JsonValue } from "../../reader.ts";
import type { Check } from "../checks.ts";
import {
  anyJson,
  bool,
  int,
  list,
  literal,
  nullable,
  num,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";
import { type Listing, listing } from "./store.ts";

export const ORIGINS = ["human", "harness", "imported", "upstream"] as const;
export const IDEA_STATES = ["new", "testing", "adopted", "rejected"] as const;
export const ARENA_PURPOSES = ["baseline", "noise", "candidate", "drift", "release"] as const;
export const ARENA_OUTCOMES = ["solved", "failed", "timeout", "crashed"] as const;
export const LAYERS = ["working", "episodic", "semantic", "procedural"] as const;
export type OriginKind = (typeof ORIGINS)[number];
export type IdeaState = (typeof IDEA_STATES)[number];
export type ArenaPurpose = (typeof ARENA_PURPOSES)[number];
export type ArenaOutcome = (typeof ARENA_OUTCOMES)[number];
export type Layer = (typeof LAYERS)[number];
export type ProfileStatus = "unverified" | "verified" | "retired";

export interface Page<T> {
  readonly items: T[];
  readonly next_cursor: string | null;
}
export interface JobRecord {
  readonly job_id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly consecutive_failures: number;
  readonly last_run_utc: string | null;
  readonly next_run_utc: string | null;
}
export interface ExecutionRecord {
  readonly exec_id: string;
  readonly job_id: string;
  readonly scheduled_utc: string;
  readonly lease_epoch: number;
  readonly status: string;
  readonly tokens_used: number | null;
}
export interface FlagRow {
  readonly flag_id: string;
  readonly model_id: string;
  readonly value: JsonValue;
  readonly proven_benefit: boolean;
  readonly evidence_run_id: string | null;
  readonly times_fired_30d: number;
  readonly updated_at: string;
}
export interface ProfileRecord {
  readonly profile_id: string;
  readonly model_id: string;
  readonly model_version: string;
  readonly status: ProfileStatus;
  readonly settings: JsonValue;
  readonly evidence_run_id: string | null;
  readonly updated_at: string;
}
export interface NoteRecord {
  readonly note_id: string;
  readonly rel_path: string;
  readonly project_id: string;
  readonly layer: Layer;
  readonly title: string;
  readonly content_sha256: string;
  readonly valid_from: string;
  readonly valid_to: string | null;
  readonly expired_reason: string | null;
  readonly pinned: boolean;
  readonly ai_visible: boolean;
  readonly probation: boolean;
  readonly tags: string[];
}
export interface IdeaCard {
  readonly idea_id: string;
  readonly source_url: string;
  readonly source_version: string | null;
  readonly license: string | null;
  readonly summary: string;
  readonly state: IdeaState;
  readonly reason: string | null;
  readonly created_at: string;
}
/** One row of `arena.report`: the outcome, its class and its count, in the order the ledger returns them. */
export type OutcomeCount = [string, string, number];

export interface RecordMethods {
  "cron.list": { params: Listing; result: Page<JobRecord> };
  "cron.register": {
    params: {
      job_id?: string | null;
      name: string;
      schedule_expr: string;
      timezone: string;
      origin: OriginKind;
      blueprint_sha256: string;
      delivery_channel?: string | null;
      quiet_hours?: JsonValue | null;
      next_run_utc?: string | null;
    };
    result: JobRecord;
  };
  "cron.pause": { params: { job_id: string }; result: JobRecord };
  "cron.resume": { params: { job_id: string }; result: JobRecord };
  "cron.record_execution": {
    params: {
      job_id: string;
      scheduled_utc: string;
      started_utc: string;
      finished_utc: string;
      ok: boolean;
      tokens_used: number;
    };
    result: ExecutionRecord;
  };
  "cron.history": { params: { job_id: string }; result: ExecutionRecord[] };
  "memory.index_sync": {
    params: { project_id: string };
    result: { indexed: number; removed: number; unindexed: string[] };
  };
  "memory.fts_search": {
    params: { project_id: string; query: string; for_ai: boolean; limit: number };
    result: NoteRecord[];
  };
  "memory.get_note": { params: { note_id: string }; result: NoteRecord };
  "memory.list_probation": {
    params: Listing & { project_id: string };
    result: Page<NoteRecord>;
  };
  "flags.list": { params: Listing; result: Page<FlagRow> };
  "flags.get": {
    params: { flag_id: string; model_id: string };
    result: { enabled: boolean; times_fired: number };
  };
  "flags.set": {
    params: {
      flag_id: string;
      model_id: string;
      enabled: boolean;
      proven_benefit: boolean;
      evidence_run_id?: string | null;
    };
    result: { saved: true };
  };
  "profiles.list": { params: Listing; result: Page<ProfileRecord> };
  "profiles.get": { params: { profile_id: string }; result: ProfileRecord };
  "profiles.stage": {
    params: { profile_id: string; model_id: string; model_version: string; settings: JsonValue };
    result: ProfileRecord;
  };
  "arena.register_experiment": {
    params: {
      experiment_id: string;
      hypothesis: string;
      primary_outcome: string;
      margin: number;
      max_attempts: number;
      stopping_rule: string;
      scorer_sha256: string;
      registered_utc: string;
    };
    result: { registered: true };
  };
  "arena.record_run": {
    params: {
      arena_run_id: string;
      experiment_id?: string | null;
      purpose: ArenaPurpose;
      arm: string;
      model_id: string;
      suite_id: string;
      suite_sha256: string;
      started_utc: string;
    };
    result: { started: true };
  };
  "arena.record_result": {
    params: {
      arena_run_id: string;
      result: {
        task_id: string;
        repetition: number;
        outcome: ArenaOutcome;
        cost_usd?: number | null;
        input_uncached_tokens?: number | null;
        input_cached_tokens?: number | null;
        output_tokens?: number | null;
        turns?: number | null;
        tool_errors?: number | null;
        wall_ms?: number | null;
        evidence_sha256: string;
      };
    };
    result: { recorded: true };
  };
  "arena.report": {
    params: { experiment_id: string };
    result: { counts: OutcomeCount[] };
  };
  "ideas.list": { params: Listing; result: Page<IdeaCard> };
  "ideas.add": {
    params: {
      source_url: string;
      source_version?: string | null;
      license?: string | null;
      summary: string;
    };
    result: IdeaCard;
  };
  "ideas.resolve": {
    params: { idea_id: string; to: IdeaState; reason?: string | null };
    result: IdeaCard;
  };
}

const origin = oneOf<OriginKind>(...ORIGINS);
const ideaState = oneOf<IdeaState>(...IDEA_STATES);
const layer = oneOf<Layer>(...LAYERS);
const profileStatus = oneOf<ProfileStatus>("unverified", "verified", "retired");
const json = anyJson;

/** A page of records: the records, and the cursor of the next page. */
function page<T>(item: Check<T>): Check<Page<T>> {
  return object<Page<T>>({ items: list(item), next_cursor: nullable(str) }, false);
}
/** A record the ledger writes: no extra keys, and every nullable field present (null when empty). */
function record<T extends object>(shape: Parameters<typeof object<T>>[0]): Check<T> {
  return object<T>(shape, false);
}

const jobRecord = record<JobRecord>({
  job_id: str,
  name: str,
  enabled: bool,
  consecutive_failures: int,
  last_run_utc: nullable(str),
  next_run_utc: nullable(str),
});
const executionRecord = record<ExecutionRecord>({
  exec_id: str,
  job_id: str,
  scheduled_utc: str,
  lease_epoch: int,
  status: str,
  tokens_used: nullable(int),
});
const flagRow = record<FlagRow>({
  flag_id: str,
  model_id: str,
  value: json,
  proven_benefit: bool,
  evidence_run_id: nullable(str),
  times_fired_30d: int,
  updated_at: str,
});
const profileRecord = record<ProfileRecord>({
  profile_id: str,
  model_id: str,
  model_version: str,
  status: profileStatus,
  settings: json,
  evidence_run_id: nullable(str),
  updated_at: str,
});
const noteRecord = record<NoteRecord>({
  note_id: str,
  rel_path: str,
  project_id: str,
  layer,
  title: str,
  content_sha256: str,
  valid_from: str,
  valid_to: nullable(str),
  expired_reason: nullable(str),
  pinned: bool,
  ai_visible: bool,
  probation: bool,
  tags: list(str),
});
const ideaCard = record<IdeaCard>({
  idea_id: str,
  source_url: str,
  source_version: nullable(str),
  license: nullable(str),
  summary: str,
  state: ideaState,
  reason: nullable(str),
  created_at: str,
});

/** One `arena.report` row: `[outcome, class, count]`. */
const outcomeCount: Check<OutcomeCount> = (value, path) => {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new ContractError("ERR_SCHEMA_TYPE", path, "must be a three-part outcome count");
  }
  return [str(value[0], `${path}/0`), str(value[1], `${path}/1`), int(value[2], `${path}/2`)];
};

export const recordSpecs: Specs<RecordMethods> = {
  "cron.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: listing,
    result: page(jobRecord),
  },
  "cron.register": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["cron.register"]["params"]>(
      {
        job_id: optional(nullable(str)),
        name: str,
        schedule_expr: str,
        timezone: str,
        origin,
        blueprint_sha256: str,
        delivery_channel: optional(nullable(str)),
        quiet_hours: optional(nullable(json)),
        next_run_utc: optional(nullable(str)),
      },
      true,
    ),
    result: jobRecord,
  },
  "cron.pause": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<{ job_id: string }>({ job_id: str }, true),
    result: jobRecord,
  },
  "cron.resume": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<{ job_id: string }>({ job_id: str }, true),
    result: jobRecord,
  },
  "cron.record_execution": {
    principals: SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["cron.record_execution"]["params"]>(
      {
        job_id: str,
        scheduled_utc: str,
        started_utc: str,
        finished_utc: str,
        ok: bool,
        tokens_used: int,
      },
      true,
    ),
    result: executionRecord,
  },
  "cron.history": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<{ job_id: string }>({ job_id: str }, true),
    result: list(executionRecord),
  },
  "memory.index_sync": {
    principals: SYSTEM,
    writes: true,
    commandId: false,
    params: object<{ project_id: string }>({ project_id: str }, true),
    result: object<RecordMethods["memory.index_sync"]["result"]>(
      { indexed: int, removed: int, unindexed: list(str) },
      false,
    ),
  },
  "memory.fts_search": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<RecordMethods["memory.fts_search"]["params"]>(
      { project_id: str, query: str, for_ai: bool, limit: int },
      true,
    ),
    result: list(noteRecord),
  },
  "memory.get_note": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<{ note_id: string }>({ note_id: str }, true),
    result: noteRecord,
  },
  "memory.list_probation": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<RecordMethods["memory.list_probation"]["params"]>(
      {
        project_id: str,
        limit: optional(int),
        cursor: optional(nullable(str)),
      },
      true,
    ),
    result: page(noteRecord),
  },
  "flags.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: listing,
    result: page(flagRow),
  },
  "flags.get": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<RecordMethods["flags.get"]["params"]>({ flag_id: str, model_id: str }, true),
    result: object<RecordMethods["flags.get"]["result"]>(
      { enabled: bool, times_fired: int },
      false,
    ),
  },
  "flags.set": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["flags.set"]["params"]>(
      {
        flag_id: str,
        model_id: str,
        enabled: bool,
        proven_benefit: bool,
        evidence_run_id: optional(nullable(str)),
      },
      true,
    ),
    result: object<{ saved: true }>({ saved: literal(true) }, false),
  },
  "profiles.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: listing,
    result: page(profileRecord),
  },
  "profiles.get": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<{ profile_id: string }>({ profile_id: str }, true),
    result: profileRecord,
  },
  "profiles.stage": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["profiles.stage"]["params"]>(
      { profile_id: str, model_id: str, model_version: str, settings: json },
      true,
    ),
    result: profileRecord,
  },
  "arena.register_experiment": {
    principals: SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["arena.register_experiment"]["params"]>(
      {
        experiment_id: str,
        hypothesis: str,
        primary_outcome: str,
        margin: num,
        max_attempts: int,
        stopping_rule: str,
        scorer_sha256: str,
        registered_utc: str,
      },
      true,
    ),
    result: object<{ registered: true }>({ registered: literal(true) }, false),
  },
  "arena.record_run": {
    principals: SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["arena.record_run"]["params"]>(
      {
        arena_run_id: str,
        experiment_id: optional(nullable(str)),
        purpose: oneOf<ArenaPurpose>(...ARENA_PURPOSES),
        arm: str,
        model_id: str,
        suite_id: str,
        suite_sha256: str,
        started_utc: str,
      },
      true,
    ),
    result: object<{ started: true }>({ started: literal(true) }, false),
  },
  "arena.record_result": {
    principals: SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["arena.record_result"]["params"]>(
      {
        arena_run_id: str,
        result: object<RecordMethods["arena.record_result"]["params"]["result"]>(
          {
            task_id: str,
            repetition: int,
            outcome: oneOf<ArenaOutcome>(...ARENA_OUTCOMES),
            cost_usd: optional(nullable(num)),
            input_uncached_tokens: optional(nullable(int)),
            input_cached_tokens: optional(nullable(int)),
            output_tokens: optional(nullable(int)),
            turns: optional(nullable(int)),
            tool_errors: optional(nullable(int)),
            wall_ms: optional(nullable(int)),
            evidence_sha256: str,
          },
          true,
        ),
      },
      true,
    ),
    result: object<{ recorded: true }>({ recorded: literal(true) }, false),
  },
  "arena.report": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: object<{ experiment_id: string }>({ experiment_id: str }, true),
    result: object<{ counts: OutcomeCount[] }>({ counts: list(outcomeCount) }, false),
  },
  "ideas.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    commandId: false,
    params: listing,
    result: page(ideaCard),
  },
  "ideas.add": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["ideas.add"]["params"]>(
      {
        source_url: str,
        source_version: optional(nullable(str)),
        license: optional(nullable(str)),
        summary: str,
      },
      true,
    ),
    result: ideaCard,
  },
  "ideas.resolve": {
    principals: OWNER_SYSTEM,
    writes: true,
    commandId: false,
    params: object<RecordMethods["ideas.resolve"]["params"]>(
      { idea_id: str, to: ideaState, reason: optional(nullable(str)) },
      true,
    ),
    result: ideaCard,
  },
};
