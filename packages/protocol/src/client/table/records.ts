/**
 * The `cron.*`, `memory.*`, `flags.*`, `profiles.*`, `arena.*` and `ideas.*` methods (records.rs). Each answer is the
 * contract type that the kernel names (`harness-kernel --methods`), except the few shapes that are not contracts. A page
 * is `{items, next_cursor}`; a list without a page is a plain array. Optional members are left out when they have no
 * value (the kernel leaves them out too).
 */

import type { ContractTypes } from "../../contracts.generated.ts";
import type { JsonValue } from "../../reader.ts";
import {
  anyJson,
  bool,
  type Check,
  contract,
  int,
  list,
  nullable,
  object,
  oneOf,
  optional,
  str,
} from "../checks.ts";
import { OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";
import { type Listing, listing } from "./store.ts";

type C = ContractTypes;

export const ORIGINS = ["human", "harness", "imported", "upstream"] as const;
export const IDEA_STATES = ["new", "testing", "adopted", "rejected"] as const;
export const ARENA_PURPOSES = ["baseline", "noise", "candidate", "drift", "release"] as const;
export const ARENA_OUTCOMES = ["solved", "failed", "timeout", "crashed"] as const;

export type IdeaState = (typeof IDEA_STATES)[number];
export type ArenaPurpose = (typeof ARENA_PURPOSES)[number];
export type ArenaOutcome = (typeof ARENA_OUTCOMES)[number];

export interface Page<T> {
  readonly items: T[];
  readonly next_cursor: string | null;
}

/** The shapes of this namespace that are not contract types. */
export interface IndexSync {
  readonly indexed: number;
  readonly removed: number;
  readonly unindexed: string[];
}
export interface ArmOutcomeCount {
  readonly arm: string;
  readonly outcome: string;
  readonly count: number;
}
export interface ArmCounts {
  readonly counts: ArmOutcomeCount[];
}
export interface NewJob {
  readonly job_id?: string | null;
  readonly name: string;
  readonly trigger: C["CronTrigger"];
  readonly timezone: string;
  readonly origin_kind: C["CronOriginKind"];
  readonly blueprint_sha256: string;
  readonly delivery_channel?: string | null;
  readonly quiet_hours?: C["QuietHours"] | null;
  readonly missed_run_policy: C["MissedRunPolicy"];
  readonly permissions: C["PermissionGrant"][];
  readonly next_run_utc?: string | null;
}
/** A job whose stored row cannot be read. It runs nothing, and `problem` names the member. */
export interface UnreadableJob {
  readonly job_id: string;
  /** As far as it can be read. */
  readonly name: string;
  readonly enabled: boolean;
  readonly delivery_channel: string | null;
  readonly problem: string;
}
/** Every job of a page is in one of the two lists. */
export interface CronPage extends Page<C["CronJob"]> {
  readonly unreadable: UnreadableJob[];
}
export interface JobPause {
  readonly job_id: string;
  readonly expected?: boolean;
}
/**
 * `next_run_utc` is the new plan. Without it the old one stays, and its moments count as missed. With `replaces_utc`, the plan that the
 * caller saw, only the plan of an active job moves, and its failures in a row stay.
 */
export interface JobResume {
  readonly job_id: string;
  readonly expected?: boolean;
  readonly next_run_utc?: string;
  readonly replaces_utc?: string;
}
/** A run now, besides the schedule. A person asks without an event; the host names the event that has come. */
export interface JobTrigger {
  readonly job_id: string;
  readonly event?: string;
}
/**
 * What the scheduler did with a moment. Without a lease it is decided: `running` begins it, `skipped_*` does not, and
 * `next_run_utc` says what is planned after it, or null. The run that a person asked for names the request in `answers_utc`, as the job
 * has it in `asked_utc`, and no plan, because the plan stays. With the lease, `running` takes the execution over and the other statuses
 * end it.
 */
export interface ExecutionReport {
  readonly job_id: string;
  readonly scheduled_utc: string;
  readonly status: C["CronStatus"];
  readonly at_utc: string;
  readonly lease_epoch?: number | null;
  readonly next_run_utc?: string | null;
  readonly answers_utc?: string;
  readonly tokens_used?: number | null;
  readonly delivery_status?: string | null;
  readonly summary?: JsonValue;
}
/** The newest moment comes first. The last moment of a page is the `before_utc` of the next one. */
export interface HistoryRequest {
  readonly job_id: string;
  readonly status?: C["CronStatus"];
  readonly before_utc?: string;
  readonly limit?: number;
}
export interface ProjectRef {
  readonly project_id: string;
}
export interface NoteSearch {
  readonly project_id: string;
  readonly query: string;
  readonly for_ai: boolean;
  readonly limit: number;
}
export interface NoteRef {
  readonly note_id: string;
}
export type ProbationList = Listing & { readonly project_id: string };
export interface FlagRef {
  readonly flag_id: string;
  readonly model_id: string;
}
export interface FlagSetting {
  readonly flag_id: string;
  readonly model_id: string;
  readonly value: C["FlagValue"];
  readonly default_value: C["FlagValue"];
  readonly proven_benefit: boolean;
  readonly evidence_run_id?: string;
  readonly expected?: string;
}
export interface ProfileRef {
  readonly profile_id: string;
}
export interface ProfileStage {
  readonly profile_id: string;
  readonly model_id: string;
  readonly model_version: string;
  readonly settings: C["ProfileSettings"];
  readonly expected?: string;
}
export interface ArenaResultRequest {
  readonly arena_run_id: string;
  readonly result: C["ArenaAttempt"];
}
export interface ExperimentRef {
  readonly experiment_id: string;
}
export interface IdeaAdd {
  readonly source_url: string;
  readonly source_version?: string | null;
  readonly license?: string | null;
  readonly summary: string;
}
export interface IdeaMove {
  readonly idea_id: string;
  readonly to: IdeaState;
  readonly reason?: string | null;
  readonly expected?: string | null;
}

export interface RecordMethods {
  "cron.list": { params: Listing; result: CronPage };
  "cron.register": { params: NewJob; result: C["CronJob"] };
  /** null: the job is paused now, and its stored row cannot be read. */
  "cron.pause": { params: JobPause; result: C["CronJob"] | null };
  "cron.resume": { params: JobResume; result: C["CronJob"] };
  "cron.trigger_now": { params: JobTrigger; result: C["CronJob"] };
  "cron.record_execution": { params: ExecutionReport; result: C["CronExecution"] };
  "cron.history": { params: HistoryRequest; result: C["CronExecution"][] };
  "memory.index_sync": { params: ProjectRef; result: IndexSync };
  "memory.fts_search": { params: NoteSearch; result: C["MemoryHit"][] };
  "memory.get_note": { params: NoteRef; result: C["NoteHeader"] };
  "memory.list_probation": { params: ProbationList; result: Page<C["NoteHeader"]> };
  "flags.list": { params: Listing; result: Page<C["FeatureFlag"]> };
  "flags.get": { params: FlagRef; result: C["FeatureFlag"] };
  "flags.set": { params: FlagSetting; result: C["FeatureFlag"] };
  "profiles.list": { params: Listing; result: Page<C["ModelProfile"]> };
  "profiles.get": { params: ProfileRef; result: C["ModelProfile"] };
  "profiles.stage": { params: ProfileStage; result: C["ModelProfile"] };
  "arena.register_experiment": {
    params: C["ExperimentRegistration"];
    result: C["ExperimentRegistration"];
  };
  "arena.record_run": { params: C["ArenaRun"]; result: C["ArenaRun"] };
  "arena.record_result": { params: ArenaResultRequest; result: C["ArenaAttempt"] };
  "arena.report": { params: ExperimentRef; result: ArmCounts };
  "ideas.list": { params: Listing; result: Page<C["IdeaCard"]> };
  "ideas.add": { params: IdeaAdd; result: C["IdeaCard"] };
  "ideas.resolve": { params: IdeaMove; result: C["IdeaCard"] };
}

const ideaState = oneOf<IdeaState>(...IDEA_STATES);

/** A page of records: the records, and the cursor of the next page. */
function page<T>(item: Check<T>): Check<Page<T>> {
  return object<Page<T>>({ items: list(item), next_cursor: nullable(str) });
}

export const recordSpecs: Specs<RecordMethods> = {
  "cron.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "CronPage" },
    params: listing,
    result: object<CronPage>({
      items: list(contract("CronJob")),
      unreadable: list(
        object<UnreadableJob>({
          job_id: str,
          name: str,
          enabled: bool,
          delivery_channel: nullable(str),
          problem: str,
        }),
      ),
      next_cursor: nullable(str),
    }),
  },
  "cron.register": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "NewJob", result: "CronJob" },
    params: object<NewJob>({
      job_id: optional(nullable(str)),
      name: str,
      trigger: contract("CronTrigger"),
      timezone: str,
      origin_kind: contract("CronOriginKind"),
      blueprint_sha256: str,
      delivery_channel: optional(nullable(str)),
      quiet_hours: optional(nullable(contract("QuietHours"))),
      missed_run_policy: contract("MissedRunPolicy"),
      permissions: list(contract("PermissionGrant")),
      next_run_utc: optional(nullable(str)),
    }),
    result: contract("CronJob"),
  },
  "cron.pause": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "JobPause", result: "CronJob|null" },
    params: object<JobPause>({ job_id: str, expected: optional(bool) }),
    result: nullable(contract("CronJob")),
  },
  "cron.resume": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "JobResume", result: "CronJob" },
    params: object<JobResume>({
      job_id: str,
      expected: optional(bool),
      next_run_utc: optional(str),
      replaces_utc: optional(str),
    }),
    result: contract("CronJob"),
  },
  "cron.trigger_now": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "JobTrigger", result: "CronJob" },
    params: object<JobTrigger>({ job_id: str, event: optional(str) }),
    result: contract("CronJob"),
  },
  "cron.record_execution": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ExecutionReport", result: "CronExecution" },
    params: object<ExecutionReport>({
      job_id: str,
      scheduled_utc: str,
      status: contract("CronStatus"),
      at_utc: str,
      lease_epoch: optional(nullable(int)),
      next_run_utc: optional(nullable(str)),
      answers_utc: optional(str),
      tokens_used: optional(nullable(int)),
      delivery_status: optional(nullable(str)),
      summary: optional(anyJson),
    }),
    result: contract("CronExecution"),
  },
  "cron.history": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "HistoryRequest", result: "[CronExecution]" },
    params: object<HistoryRequest>({
      job_id: str,
      status: optional(contract("CronStatus")),
      before_utc: optional(str),
      limit: optional(int),
    }),
    result: list(contract("CronExecution")),
  },
  "memory.index_sync": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ProjectRef", result: "IndexSync" },
    params: object<ProjectRef>({ project_id: str }),
    result: object<IndexSync>({ indexed: int, removed: int, unindexed: list(str) }),
  },
  "memory.fts_search": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "NoteSearch", result: "[MemoryHit]" },
    params: object<NoteSearch>({ project_id: str, query: str, for_ai: bool, limit: int }),
    result: list(contract("MemoryHit")),
  },
  "memory.get_note": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "NoteRef", result: "NoteHeader" },
    params: object<NoteRef>({ note_id: str }),
    result: contract("NoteHeader"),
  },
  "memory.list_probation": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ProbationList", result: "ProbationPage" },
    params: object<ProbationList>({
      project_id: str,
      limit: optional(int),
      cursor: optional(nullable(str)),
    }),
    result: page(contract("NoteHeader")),
  },
  "flags.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "FlagPage" },
    params: listing,
    result: page(contract("FeatureFlag")),
  },
  "flags.get": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "FlagRef", result: "FeatureFlag" },
    params: object<FlagRef>({ flag_id: str, model_id: str }),
    result: contract("FeatureFlag"),
  },
  "flags.set": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "FlagSetting", result: "FeatureFlag" },
    params: object<FlagSetting>({
      flag_id: str,
      model_id: str,
      value: contract("FlagValue"),
      default_value: contract("FlagValue"),
      proven_benefit: bool,
      evidence_run_id: optional(str),
      expected: optional(str),
    }),
    result: contract("FeatureFlag"),
  },
  "profiles.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "ProfilePage" },
    params: listing,
    result: page(contract("ModelProfile")),
  },
  "profiles.get": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ProfileRef", result: "ModelProfile" },
    params: object<ProfileRef>({ profile_id: str }),
    result: contract("ModelProfile"),
  },
  "profiles.stage": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ProfileStage", result: "ModelProfile" },
    params: object<ProfileStage>({
      profile_id: str,
      model_id: str,
      model_version: str,
      settings: contract("ProfileSettings"),
      expected: optional(str),
    }),
    result: contract("ModelProfile"),
  },
  "arena.register_experiment": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ExperimentRegistration", result: "ExperimentRegistration" },
    params: contract("ExperimentRegistration"),
    result: contract("ExperimentRegistration"),
  },
  "arena.record_run": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArenaRun", result: "ArenaRun" },
    params: contract("ArenaRun"),
    result: contract("ArenaRun"),
  },
  "arena.record_result": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "ArenaResultRequest", result: "ArenaAttempt" },
    params: object<ArenaResultRequest>({ arena_run_id: str, result: contract("ArenaAttempt") }),
    result: contract("ArenaAttempt"),
  },
  "arena.report": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ExperimentRef", result: "ArmCounts" },
    params: object<ExperimentRef>({ experiment_id: str }),
    result: object<ArmCounts>({
      counts: list(object<ArmOutcomeCount>({ arm: str, outcome: str, count: int })),
    }),
  },
  "ideas.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "Listing", result: "IdeaPage" },
    params: listing,
    result: page(contract("IdeaCard")),
  },
  "ideas.add": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "IdeaAdd", result: "IdeaCard" },
    params: object<IdeaAdd>({
      source_url: str,
      source_version: optional(nullable(str)),
      license: optional(nullable(str)),
      summary: str,
    }),
    result: contract("IdeaCard"),
  },
  "ideas.resolve": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "IdeaMove", result: "IdeaCard" },
    params: object<IdeaMove>({
      idea_id: str,
      to: ideaState,
      reason: optional(nullable(str)),
      expected: optional(nullable(str)),
    }),
    result: contract("IdeaCard"),
  },
};
