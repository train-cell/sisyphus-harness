/** The `ability.*` methods: what this computer and what a model can do, as it was measured (ability.rs, plan Appendix J). */
import type { ContractTypes } from "../../contracts.generated.ts";
import {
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
import { type NoParams, OWNER, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type HardwareProfile = ContractTypes["HardwareProfile"];
type AbilityReceipt = ContractTypes["AbilityReceipt"];
type AbilityFamily = ContractTypes["AbilityFamily"];

/** The newest measurement. It counts while nothing in `changed` differs on this computer. */
export interface HardwareNewest {
  readonly profile: HardwareProfile;
  readonly recorded_at: string;
  /** Null when the measurement lies ahead of the clock, so that nobody knows its age. */
  readonly age_seconds: number | null;
  readonly changed: string[];
}

/** How much may work at the same time. */
export interface AtOnce {
  /** `careful`: nobody measured this computer with this version of its system. */
  readonly basis: "measured" | "careful";
  readonly runs: number;
  readonly sandboxes: number;
  readonly test_jobs: number;
  /** Now: 0 while background work has to wait. */
  readonly cron_jobs: number;
}

export interface HardwareAnswer {
  readonly newest: HardwareNewest | null;
  /** The newest measurement is there and does not read. `newest` is null then, and the numbers are careful. */
  readonly is_damaged: boolean;
  /**
   * What the harness keeps to while the computer has room: the measured limits, but none higher than this computer can hold. A person is
   * shown these. The profile is what another program said.
   */
  readonly limits: AtOnce;
  /** What of the limits there is room for now. Whoever starts several things asks for this. */
  readonly at_once: AtOnce;
}

export interface HardwareRecorded {
  readonly profile_sha256: string;
  readonly recorded_at: string;
  readonly kept: number;
}

/** A kind of exercise in a measurement, with what one attempt may use. */
export interface ExamFamily {
  readonly name: AbilityFamily;
  readonly time_limit_s: number;
  readonly token_limit: number;
  /** How many of them there are at most. */
  readonly attempts: number;
  /** The level that is decided with it. Null when it only says something about the model. */
  readonly decides: number | null;
}

/** What a measurement would ask, in its order. */
export interface ExamPlan {
  readonly suite: { readonly version: string; readonly sha256: string };
  readonly families: ExamFamily[];
}

export interface ExamBegun {
  readonly exam_id: string;
  readonly began_at: string;
}

/** An exercise that has counted already, for another try that does not count. */
export interface ExerciseAgain {
  readonly task_family: AbilityFamily;
  readonly exercise: number;
}

export interface ExerciseRequest {
  readonly exam_id: string;
  readonly again?: ExerciseAgain;
}

/** What the model gets: the words, and the project at the beginning. */
export interface Exercise {
  readonly task_family: AbilityFamily;
  readonly exercise: number;
  readonly counts: boolean;
  readonly prompt: string;
  readonly files: { readonly path: string; readonly text: string }[];
  readonly language: string;
  readonly time_limit_s: number;
  readonly token_limit: number;
}

export interface ExerciseAnswer {
  /** Null when the measurement has all that it needs. */
  readonly exercise: Exercise | null;
}

export interface JudgeRequest {
  readonly exam_id: string;
  readonly run_id: string;
}

export interface ExerciseVerdict {
  readonly task_family: AbilityFamily;
  readonly exercise: number;
  readonly counts: boolean;
  readonly passed: boolean;
  /** What was wrong. Null for an exercise that passed. */
  readonly why: string | null;
}

export interface ExamEnd {
  readonly exam_id: string;
  readonly speed: ContractTypes["AbilitySpeed"];
}

export interface ExamResult {
  readonly receipt: AbilityReceipt;
  readonly receipt_sha256: string;
  readonly recorded_at: string;
  readonly kept: number;
}

/** One exact model, as its provider and its receipt name it. */
export interface ModelRequest {
  readonly provider_id: string;
  readonly model_id: string;
  readonly version: string;
  readonly quantization?: string | null;
}

export interface LevelRequest extends ModelRequest {
  readonly level: number;
  readonly reason: string;
}

/** What the owner has said about a measurement. */
export interface LevelLowered {
  readonly level: number;
  readonly reason: string;
  readonly lowered_at: string;
}

export interface ModelNewest {
  readonly receipt: AbilityReceipt;
  readonly recorded_at: string;
  /** Null when the measurement lies ahead of the clock, so that nobody knows its age. */
  readonly age_seconds: number | null;
  readonly lowered: LevelLowered | null;
}

/** What the exercises of one kind have shown together. */
export interface CountedExercises {
  readonly task_family: AbilityFamily;
  readonly attempts: number;
  readonly passed: number;
  /** What the model can do at least, as far as so few attempts can tell. */
  readonly lower_bound: number;
}

/**
 * All exercises of the days that count (`counted_days`), up to the newest measurement: a second one adds to the first and does not replace
 * it, and what was shown in one that broke off counts too.
 */
export interface LevelEvidence {
  readonly measurements: number;
  /** So many of them have no result. */
  readonly broken_off: number;
  readonly exercises: CountedExercises[];
}

/** The rules of this build, for whoever shows a person why. */
export interface AbilityRules {
  readonly suite: { readonly version: string; readonly sha256: string };
  readonly min_attempts: number;
  readonly least_bound: number;
  readonly unreported_version_days: number;
  readonly counted_days: number;
  readonly small: string[];
  readonly large: string[];
  /** How much a change of level 1 may be at most. The kernel counts it in the files. */
  readonly small_size: { readonly files: number; readonly lines: number };
  /** So many changes of one model, or of all, may fail one after the other before the brake holds. */
  readonly in_a_row: { readonly model: number; readonly all: number };
  /** So many changes may come into use in 24 hours. */
  readonly daily: { readonly level_1: number; readonly level_2: number };
}

/** Changes that failed one after the other, the newest first. */
export interface BrakeRow {
  readonly failed: number;
  readonly candidates: string[];
  readonly holds: boolean;
}

export interface BrakeOfModel {
  readonly provider_id: string;
  readonly model_id: string;
  readonly row: BrakeRow;
}

const LEVEL_REASONS = [
  "measured",
  "lowered",
  "not_measured",
  "another_version",
  "unfinished",
  "before_exams",
  "other_exercises",
  "too_old",
  "damaged",
  "no_rules",
  "braked",
] as const;
export type LevelReason = (typeof LEVEL_REASONS)[number];

/** What a model may change in the harness now: 0 nothing, 1 small things, 2 also its own code (plan Appendix J3). */
export interface ModelLevel {
  readonly level: number;
  readonly reason: LevelReason;
  readonly text: string;
  /** The kinds of exercises that keep it from the next level. */
  readonly held_by: string[];
  /** Null when nothing that it has shown counts. */
  readonly evidence: LevelEvidence | null;
  /** Its last changes, when they failed one after the other. */
  readonly failed_in_a_row: string[];
  readonly newest: ModelNewest | null;
  readonly rules: AbilityRules | null;
}

export interface AbilityMethods {
  "ability.level": { params: ModelRequest; result: ModelLevel };
  "ability.lower": { params: LevelRequest; result: ModelLevel };
  "ability.exam_plan": { params: NoParams; result: ExamPlan };
  "ability.begin_exam": { params: ContractTypes["AbilityModel"]; result: ExamBegun };
  "ability.next_exercise": { params: ExerciseRequest; result: ExerciseAnswer };
  "ability.judge": { params: JudgeRequest; result: ExerciseVerdict };
  "ability.end_exam": { params: ExamEnd; result: ExamResult };
  "ability.hardware": { params: NoParams; result: HardwareAnswer };
  "ability.record_hardware": { params: HardwareProfile; result: HardwareRecorded };
  "ability.brake": {
    params: NoParams;
    result: { readonly everybody: BrakeRow; readonly models: BrakeOfModel[] };
  };
  /** The owner lets a model go on, or everybody. */
  "ability.release_brake": {
    params: { readonly model?: { readonly provider_id: string; readonly model_id: string } | null };
    result: { readonly released: boolean };
  };
}

const atOnce = object<AtOnce>({
  basis: oneOf("measured", "careful"),
  runs: int,
  sandboxes: int,
  test_jobs: int,
  cron_jobs: int,
});

const exactModel = {
  provider_id: str,
  model_id: str,
  version: str,
  quantization: optional(nullable(str)),
};

const modelLevel = object<ModelLevel>({
  level: int,
  reason: oneOf(...LEVEL_REASONS),
  text: str,
  held_by: list(str),
  evidence: nullable(
    object<LevelEvidence>({
      measurements: int,
      broken_off: int,
      exercises: list(
        object<CountedExercises>({
          task_family: contract("AbilityFamily"),
          attempts: int,
          passed: int,
          lower_bound: num,
        }),
      ),
    }),
  ),
  failed_in_a_row: list(str),
  newest: nullable(
    object<ModelNewest>({
      receipt: contract("AbilityReceipt"),
      recorded_at: str,
      age_seconds: nullable(int),
      lowered: nullable(object<LevelLowered>({ level: int, reason: str, lowered_at: str })),
    }),
  ),
  rules: nullable(
    object<AbilityRules>({
      suite: object<AbilityRules["suite"]>({ version: str, sha256: str }),
      min_attempts: int,
      least_bound: num,
      unreported_version_days: int,
      counted_days: int,
      small: list(str),
      large: list(str),
      small_size: object<AbilityRules["small_size"]>({ files: int, lines: int }),
      in_a_row: object<AbilityRules["in_a_row"]>({ model: int, all: int }),
      daily: object<AbilityRules["daily"]>({ level_1: int, level_2: int }),
    }),
  ),
});

const brakeRow = object<BrakeRow>({ failed: int, candidates: list(str), holds: bool });

/** Longer than the kernel gives the examiner to make an exercise, and to judge one with programs that may hang. */
const MADE_MS = 150_000;
const JUDGED_MS = 930_000;

export const abilitySpecs: Specs<AbilityMethods> = {
  "ability.level": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "ModelRequest", result: "ModelLevel" },
    params: object<ModelRequest>(exactModel),
    result: modelLevel,
  },
  "ability.lower": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "LevelRequest", result: "ModelLevel" },
    params: object<LevelRequest>({ ...exactModel, level: int, reason: str }),
    result: modelLevel,
  },
  "ability.exam_plan": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    deadlineMs: JUDGED_MS,
    types: { params: null, result: "ExamPlan" },
    params: object<NoParams>({}),
    result: object<ExamPlan>({
      suite: object<ExamPlan["suite"]>({ version: str, sha256: str }),
      families: list(
        object<ExamFamily>({
          name: contract("AbilityFamily"),
          time_limit_s: int,
          token_limit: int,
          attempts: int,
          decides: nullable(int),
        }),
      ),
    }),
  },
  "ability.begin_exam": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    deadlineMs: MADE_MS,
    types: { params: "AbilityModel", result: "ExamBegun" },
    params: contract("AbilityModel"),
    result: object<ExamBegun>({ exam_id: str, began_at: str }),
  },
  "ability.next_exercise": {
    principals: SYSTEM,
    writes: false,
    repeat: "none",
    deadlineMs: MADE_MS,
    types: { params: "ExerciseRequest", result: "ExerciseAnswer" },
    params: object<ExerciseRequest>({
      exam_id: str,
      again: optional(
        object<ExerciseAgain>({ task_family: contract("AbilityFamily"), exercise: int }),
      ),
    }),
    result: object<ExerciseAnswer>({
      exercise: nullable(
        object<Exercise>({
          task_family: contract("AbilityFamily"),
          exercise: int,
          counts: bool,
          prompt: str,
          files: list(object<Exercise["files"][number]>({ path: str, text: str })),
          language: str,
          time_limit_s: int,
          token_limit: int,
        }),
      ),
    }),
  },
  "ability.judge": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    deadlineMs: JUDGED_MS,
    types: { params: "JudgeRequest", result: "ExerciseVerdict" },
    params: object<JudgeRequest>({ exam_id: str, run_id: str }),
    result: object<ExerciseVerdict>({
      task_family: contract("AbilityFamily"),
      exercise: int,
      counts: bool,
      passed: bool,
      why: nullable(str),
    }),
  },
  "ability.end_exam": {
    principals: SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: "ExamEnd", result: "ExamResult" },
    params: object<ExamEnd>({ exam_id: str, speed: contract("AbilitySpeed") }),
    result: object<ExamResult>({
      receipt: contract("AbilityReceipt"),
      receipt_sha256: str,
      recorded_at: str,
      kept: int,
    }),
  },
  "ability.hardware": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "HardwareAnswer" },
    params: object<NoParams>({}),
    result: object<HardwareAnswer>({
      newest: nullable(
        object<HardwareNewest>({
          profile: contract("HardwareProfile"),
          recorded_at: str,
          age_seconds: nullable(int),
          changed: list(str),
        }),
      ),
      is_damaged: bool,
      limits: atOnce,
      at_once: atOnce,
    }),
  },
  "ability.record_hardware": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "HardwareProfile", result: "HardwareRecorded" },
    params: contract("HardwareProfile"),
    result: object<HardwareRecorded>({ profile_sha256: str, recorded_at: str, kept: int }),
  },
  "ability.brake": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "BrakeNow" },
    params: object<NoParams>({}),
    result: object<AbilityMethods["ability.brake"]["result"]>({
      everybody: brakeRow,
      models: list(object<BrakeOfModel>({ provider_id: str, model_id: str, row: brakeRow })),
    }),
  },
  "ability.release_brake": {
    principals: OWNER,
    writes: true,
    repeat: "command_id",
    types: { params: "BrakeRelease", result: "BrakeReleased" },
    params: object<AbilityMethods["ability.release_brake"]["params"]>({
      model: optional(
        nullable(
          object<{ readonly provider_id: string; readonly model_id: string }>({
            provider_id: str,
            model_id: str,
          }),
        ),
      ),
    }),
    result: object<{ readonly released: boolean }>({ released: bool }),
  },
};
