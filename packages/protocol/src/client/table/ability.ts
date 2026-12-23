/** The `ability.*` methods: what this computer can do, as it was measured (ability.rs, plan Appendix J1). */
import type { ContractTypes } from "../../contracts.generated.ts";
import { bool, contract, int, list, nullable, object, oneOf, str } from "../checks.ts";
import { type NoParams, OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";

type HardwareProfile = ContractTypes["HardwareProfile"];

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

export interface AbilityMethods {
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
