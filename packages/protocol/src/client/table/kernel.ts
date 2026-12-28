/** The `kernel.*` methods: liveness, version, health, shutdown, resource status and away mode (kernel.rs, guards_machine.rs). */
import {
  bool,
  contract,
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
import { ANY, type NoParams, OWNER_SYSTEM, type Specs } from "./shape.ts";

const WORK = ["cron", "trials"] as const;
const LEVELS = ["normal", "warning", "critical"] as const;
const REASONS = [
  "foreground",
  "memory",
  "memory_unknown",
  "load",
  "load_unknown",
  "gpu",
  "battery",
  "battery_unknown",
  "heat",
] as const;

type Work = (typeof WORK)[number];
type Level = (typeof LEVELS)[number];

/** The time while nobody is here: what may run, how much it may spend, and why it ended. */
export interface AwayMode {
  readonly is_on: boolean;
  readonly since_utc: string | null;
  readonly until_utc: string | null;
  readonly may_run: Work[];
  readonly max_tokens: number | null;
  readonly max_cost_usd: number | null;
  /** The words of the owner. */
  readonly reason: string | null;
  readonly keeps_awake: boolean;
  readonly ended: "time" | "battery" | "person" | null;
  /** When it ended. An answer that a kernel from before 2026-12-28 has kept for a repeat does not have it. */
  readonly ended_utc?: string | null;
}

/** What the computer says. A value that it does not tell is null. */
export interface Machine {
  readonly memory: Level | null;
  readonly memory_free_percent: number | null;
  readonly memory_total_bytes: number | null;
  readonly load_per_core: number | null;
  readonly gpu_busy_percent: number | null;
  readonly power: "none" | "mains" | "battery" | "unknown";
  readonly battery_percent: number | null;
  readonly heat: Level | null;
  readonly foreground_runs: number;
  /** Why work that nobody waits for may not begin now. Empty: it may. */
  readonly background_waits_for: (typeof REASONS)[number][];
  readonly away: AwayMode;
}

/** Something that the kernel could not do as it should. It goes on, and a person should know of it. */
export interface Trouble {
  readonly code: string;
  readonly artifact_id: string | null;
  readonly candidate_id: string | null;
  /** In English, for whoever looks for the cause. */
  readonly detail: string;
}

export interface KernelMethods {
  "kernel.ping": { params: NoParams; result: { pong: true } };
  "kernel.version": {
    params: NoParams;
    result: { server_version: string; protocol: { major: number; minor: number } };
  };
  "kernel.health": {
    params: NoParams;
    result: {
      status: "ok" | "stopping";
      instance_id: string;
      server_version: string;
      clients: number;
      troubles: Trouble[];
    };
  };
  "kernel.shutdown": { params: NoParams; result: { stopping: true } };
  "kernel.resource_status": {
    params: NoParams;
    result: { clients: number; max_clients: number; free_bytes: number | null; machine: Machine };
  };
  "kernel.away_mode_set": {
    params: {
      command_id?: string;
      /** The end, or null to be back now. */
      until_utc: string | null;
      may_run?: Work[];
      max_tokens?: number;
      max_cost_usd?: number;
      reason?: string | null;
    };
    result: AwayMode;
  };
  "kernel.away_mode_status": { params: NoParams; result: AwayMode };
}

type Version = KernelMethods["kernel.version"]["result"];
type Health = KernelMethods["kernel.health"]["result"];
type Resources = KernelMethods["kernel.resource_status"]["result"];

const none = object<NoParams>({});

const awayMode = object<AwayMode>({
  is_on: bool,
  since_utc: nullable(str),
  until_utc: nullable(str),
  may_run: list(oneOf(...WORK)),
  max_tokens: nullable(int),
  max_cost_usd: nullable(num),
  reason: nullable(str),
  keeps_awake: bool,
  ended: nullable(oneOf("time", "battery", "person")),
  ended_utc: optional(nullable(str)),
});

const machine = object<Machine>({
  memory: nullable(oneOf(...LEVELS)),
  memory_free_percent: nullable(int),
  memory_total_bytes: nullable(int),
  load_per_core: nullable(num),
  gpu_busy_percent: nullable(int),
  power: oneOf("none", "mains", "battery", "unknown"),
  battery_percent: nullable(int),
  heat: nullable(oneOf(...LEVELS)),
  foreground_runs: int,
  background_waits_for: list(oneOf(...REASONS)),
  away: awayMode,
});

export const kernelSpecs: Specs<KernelMethods> = {
  "kernel.ping": {
    principals: ANY,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Pong" },
    params: none,
    result: object<KernelMethods["kernel.ping"]["result"]>({ pong: literal(true) }),
  },
  "kernel.version": {
    principals: ANY,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Version" },
    params: none,
    result: object<Version>({
      server_version: str,
      protocol: object<Version["protocol"]>({ major: int, minor: int }),
    }),
  },
  "kernel.health": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "Health" },
    params: none,
    result: object<Health>({
      status: oneOf("ok", "stopping"),
      instance_id: str,
      server_version: str,
      clients: int,
      troubles: list(
        object<Trouble>({
          code: str,
          artifact_id: nullable(str),
          candidate_id: nullable(str),
          detail: str,
        }),
      ),
    }),
  },
  "kernel.shutdown": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "not_safe",
    types: { params: null, result: "Stopping" },
    params: none,
    result: object<KernelMethods["kernel.shutdown"]["result"]>({ stopping: literal(true) }),
  },
  "kernel.resource_status": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "ResourceStatus" },
    params: none,
    result: object<Resources>({
      clients: int,
      max_clients: int,
      free_bytes: nullable(int),
      machine,
    }),
  },
  "kernel.away_mode_set": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "AwayRequest", result: "AwayMode" },
    params: object<KernelMethods["kernel.away_mode_set"]["params"]>({
      command_id: optional(contract("Id")),
      until_utc: nullable(str),
      may_run: optional(list(oneOf(...WORK))),
      max_tokens: optional(int),
      max_cost_usd: optional(num),
      reason: optional(nullable(str)),
    }),
    result: awayMode,
  },
  "kernel.away_mode_status": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: null, result: "AwayMode" },
    params: none,
    result: awayMode,
  },
};
