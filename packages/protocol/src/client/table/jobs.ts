/**
 * The `jobs.*` methods (jobs.rs of the kernel, M1.8): a command that goes on after its turn. `jobs.start` begins one with its own
 * approval, which is no yes to a command; `jobs.list`, `jobs.read` and `jobs.stop` look at the jobs of a session and stop one. The end
 * of a job is told to its session once; a job of a kernel that was killed is `lost` and told in the same way.
 */
import { bool, contract, int, list, nullable, object, optional, str } from "../checks.ts";
import { OWNER_SYSTEM, type Specs, SYSTEM } from "./shape.ts";
import { type ActionRequest, actionRequest } from "./trust.ts";

export interface JobEnd {
  /** How the job ended: `exited`, `signal`, `deadline`, `output_limit`, `stopped`, or `lost` when the kernel stopped first. */
  readonly end: string;
  readonly code: number | null;
  readonly duration_ms: number;
}

/** One piece of the output of a job, kept as a blob of the job's project. */
export interface LogPiece {
  readonly sha256: string;
  readonly bytes: number;
}

export interface JobRecord {
  readonly job_id: string;
  readonly run_id: string;
  readonly session_id: string;
  readonly project_id: string;
  readonly title: string;
  /** `running`, `ended` or `lost` (the kernel stopped while it ran). */
  readonly state: string;
  readonly end: JobEnd | null;
  readonly log: LogPiece[];
  readonly effect_id: string;
  readonly started_at: string;
  readonly ended_at: string | null;
}

export interface JobStart {
  readonly run_id: string;
  readonly lease_epoch: number;
  readonly request: ActionRequest;
  readonly wall_ms?: number;
  readonly approval_id?: string;
}

export interface JobQuery {
  readonly session_id?: string;
  readonly limit: number;
}

export interface JobRead {
  readonly job_id: string;
  readonly offset?: number;
  readonly limit: number;
}

export interface JobOutput {
  readonly job: JobRecord;
  readonly offset: number;
  readonly total: number;
  readonly data_hex: string;
}

export interface JobStop {
  readonly job_id: string;
}

export interface JobStopped {
  readonly job_id: string;
  readonly stopped: boolean;
}

export interface JobsMethods {
  "jobs.start": { params: JobStart; result: JobRecord };
  "jobs.list": { params: JobQuery; result: JobRecord[] };
  "jobs.read": { params: JobRead; result: JobOutput };
  "jobs.stop": { params: JobStop; result: JobStopped };
}

const jobEnd = object<JobEnd>({
  end: str,
  code: nullable(int),
  duration_ms: int,
});

const logPiece = object<LogPiece>({
  sha256: str,
  bytes: int,
});

const jobRecord = object<JobRecord>({
  job_id: contract("Id"),
  run_id: contract("Id"),
  session_id: contract("Id"),
  project_id: contract("Id"),
  title: str,
  state: str,
  end: nullable(jobEnd),
  log: list(logPiece),
  effect_id: str,
  started_at: str,
  ended_at: nullable(str),
});

const jobStart = object<JobStart>({
  run_id: contract("Id"),
  lease_epoch: int,
  request: actionRequest,
  wall_ms: optional(int),
  approval_id: optional(contract("Id")),
});

const jobQuery = object<JobQuery>({
  session_id: optional(contract("Id")),
  limit: int,
});

const jobRead = object<JobRead>({
  job_id: contract("Id"),
  offset: optional(int),
  limit: int,
});

const jobOutput = object<JobOutput>({
  job: jobRecord,
  offset: int,
  total: int,
  data_hex: str,
});

const jobStop = object<JobStop>({
  job_id: contract("Id"),
});

const jobStopped = object<JobStopped>({
  job_id: str,
  stopped: bool,
});

export const jobsSpecs: Specs<JobsMethods> = {
  "jobs.start": {
    principals: SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "JobStart", result: "JobRecord" },
    params: jobStart,
    result: jobRecord,
  },
  "jobs.list": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "JobQuery", result: "[JobRecord]" },
    params: jobQuery,
    result: list(jobRecord),
  },
  "jobs.read": {
    principals: OWNER_SYSTEM,
    writes: false,
    repeat: "none",
    types: { params: "JobRead", result: "JobOutput" },
    params: jobRead,
    result: jobOutput,
  },
  "jobs.stop": {
    principals: OWNER_SYSTEM,
    writes: true,
    repeat: "command_id",
    types: { params: "JobStop", result: "JobStopped" },
    params: jobStop,
    result: jobStopped,
  },
};
