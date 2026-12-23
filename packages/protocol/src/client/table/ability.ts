/** The `ability.*` methods: what this computer can do, as it was measured (ability.rs, plan Appendix J1). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { contract, int, list, nullable, object, oneOf, str } from "../checks.ts";
import { type NoParams, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type HardwareProfile = ContractTypes["HardwareProfile"];

/** The newest measurement. It counts while nothing in `changed` differs on this computer. */
export interface HardwareNewest {
  readonly profile: HardwareProfile;
  readonly recorded_at: string;
  readonly age_seconds: number;
  readonly changed: string[];
}

/**
 * How much may work at the same time now: the lower one of the measured limit and the room on this computer. Whoever starts
 * several things asks for this and never reads the limits of the profile.
 */
export interface AtOnce {
  /** `careful`: nobody measured this computer with this version of its system. */
  readonly basis: "measured" | "careful";
  readonly runs: number;
  readonly sandboxes: number;
  readonly test_jobs: number;
  /** 0 while background work has to wait. */
  readonly cron_jobs: number;
}

export interface HardwareAnswer {
  readonly newest: HardwareNewest | null;
  readonly at_once: AtOnce;
}

export interface HardwareRecorded {
  readonly profile_sha256: string;
  readonly recorded_at: string;
  readonly kept: number;
}

export interface AbilityMethods {
  "ability.hardware": { params: NoParams; result: HardwareAnswer };
  "ability.record_hardware": { params: HardwareProfile; result: HardwareRecorded };
}

export const abilitySpecs: Specs<AbilityMethods> = {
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
          age_seconds: int,
          changed: list(str),
        }),
      ),
      at_once: object<AtOnce>({
        basis: oneOf("measured", "careful"),
        runs: int,
        sandboxes: int,
        test_jobs: int,
        cron_jobs: int,
      }),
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
