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

export interface ModelRecorded {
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

/** The rules of this build, for whoever shows a person why. */
export interface AbilityRules {
  readonly suite: { readonly version: string; readonly sha256: string };
  readonly min_attempts: number;
  readonly least_bound: number;
  readonly unreported_version_days: number;
  readonly small: string[];
  readonly large: string[];
  /** How much a change of level 1 may be at most. The kernel counts it in the files. */
  readonly small_size: { readonly files: number; readonly lines: number };
}

const LEVEL_REASONS = [
  "measured",
  "lowered",
  "not_measured",
  "another_version",
  "other_exercises",
  "too_old",
  "damaged",
  "no_rules",
] as const;
export type LevelReason = (typeof LEVEL_REASONS)[number];

/** What a model may change in the harness now: 0 nothing, 1 small things, 2 also its own code (plan Appendix J3). */
export interface ModelLevel {
  readonly level: number;
  readonly reason: LevelReason;
  readonly text: string;
  /** The kinds of exercises that keep it from the next level. */
  readonly held_by: string[];
  readonly newest: ModelNewest | null;
  readonly rules: AbilityRules | null;
}

export interface AbilityMethods {
  "ability.level": { params: ModelRequest; result: ModelLevel };
  "ability.lower": { params: LevelRequest; result: ModelLevel };
  "ability.record_model": { params: AbilityReceipt; result: ModelRecorded };
  "ability.hardware": { params: NoParams; result: HardwareAnswer };
  "ability.record_hardware": { params: HardwareProfile; result: HardwareRecorded };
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
      small: list(str),
      large: list(str),
      small_size: object<AbilityRules["small_size"]>({ files: int, lines: int }),
    }),
  ),
});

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
  "ability.record_model": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "AbilityReceipt", result: "ModelRecorded" },
    params: contract("AbilityReceipt"),
    result: object<ModelRecorded>({ receipt_sha256: str, recorded_at: str, kept: int }),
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
};
