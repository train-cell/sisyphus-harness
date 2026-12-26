/**
 * The jobs of the settings page (plan §13, H9, Appendix C "cron"). The page reads each job as the kernel keeps it, and the cron package
 * puts the words on it: the schedule as a sentence, the next three moments on the clock of the job's zone, and the runs. A proposal and its
 * yes go through the cron service, so the page and the terminal say the same and refuse the same. Nothing here starts a job: a start is a
 * request of its own, and the kernel keeps it.
 */
import {
  BLUEPRINT_FORMAT,
  type Call,
  type Clock,
  CronError,
  CronService,
  type Language,
  localText,
  momentsAfter,
  parseBlueprint,
  runIdOf,
  scheduleText,
  Zone,
} from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { RuntimeError } from "@harness/runtime";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** The moments that the page shows for a job, and the executions it reads for one. */
const MOMENTS = 3;
const HISTORY = 10;
/** The missed moments are counted up to this many; a longer count says so. */
const MISSED_LIMIT = 100;
/** Statuses of an execution that had a run, which has a page of its own. */
const RUN_STATUSES = new Set(["running", "succeeded", "failed", "cancelled"]);

export interface JobsQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly language?: string;
}

export interface JobMoment {
  readonly local: string;
  readonly utc: string;
}

export interface JobRun {
  readonly exec_id: string;
  /** The status as the kernel names it; the page says it in its own words. */
  readonly status: string;
  readonly scheduled: string;
  /** The page of the run, or null for a moment that had no run. */
  readonly run_path: string | null;
  readonly summary: string | null;
}

export interface JobRight {
  readonly permission: string;
  readonly scopes: readonly string[];
}

export interface JobView {
  readonly job_id: string;
  readonly name: string;
  readonly enabled: boolean;
  /** null for a job that cannot be read; `problem` says where. */
  readonly schedule: string | null;
  readonly timezone: string | null;
  readonly next: readonly JobMoment[];
  readonly asked_utc: string | null;
  readonly consecutive_failures: number;
  readonly rights: readonly JobRight[];
  readonly rights_applied: boolean;
  readonly last: JobRun | null;
  readonly history: readonly JobRun[];
  readonly missed: number;
  readonly missed_more: boolean;
  readonly problem: string | null;
}

export interface JobsPage {
  readonly items: readonly JobView[];
  readonly next_cursor: string | null;
}

export interface Proposed {
  readonly name: string;
  readonly timezone: string;
  readonly schedule: string;
  readonly next: readonly JobMoment[];
  readonly notes: readonly string[];
}

export interface NewJob {
  readonly name: string;
  /** When, in words, in Greek or English. */
  readonly when: string;
  /** What the job says when it runs. */
  readonly text: string;
  readonly timezone: string;
}

/** The yes: the same job, and the moments that the person was shown, as UTC texts. */
export interface SavedJob extends NewJob {
  readonly shown: readonly string[];
}

interface CronPage {
  readonly items: readonly Job[];
  readonly unreadable: readonly {
    readonly job_id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly delivery_channel: string | null;
    readonly problem: string;
  }[];
  readonly next_cursor: string | null;
}

/** The moments of a job that come after `after`, up to `count`, in the order of time. */
function take(trigger: Job["trigger"], zone: Zone, after: number, count: number): number[] {
  const moments: number[] = [];
  for (const moment of momentsAfter(trigger, zone, after)) {
    moments.push(moment);
    if (moments.length === count) break;
  }
  return moments;
}

const momentOf = (moment: number, zone: Zone): JobMoment => ({
  local: localText(moment, zone),
  utc: new Date(moment).toISOString(),
});

function runOf(execution: Execution, zone: Zone): JobRun {
  const { text } = execution.summary as { text?: unknown };
  return {
    exec_id: execution.exec_id,
    status: execution.status,
    scheduled: localText(Date.parse(execution.scheduled_utc), zone),
    run_path: RUN_STATUSES.has(execution.status) ? `/runs/${runIdOf(execution.exec_id)}` : null,
    summary: typeof text === "string" ? text : null,
  };
}

async function jobViewOf(call: Call, job: Job, now: number, language: Language): Promise<JobView> {
  const zone = new Zone(job.timezone);
  const rows = (await call("cron.history", { job_id: job.job_id, limit: HISTORY })) as Execution[];
  const missedRows = (await call("cron.history", {
    job_id: job.job_id,
    status: "skipped_missed",
    limit: MISSED_LIMIT,
  })) as Execution[];
  const history = rows.map((row) => runOf(row, zone));
  return {
    job_id: job.job_id,
    name: job.name,
    enabled: job.enabled,
    schedule: scheduleText(job.trigger, zone, language),
    timezone: zone.name,
    next: job.enabled
      ? take(job.trigger, zone, now, MOMENTS).map((moment) => momentOf(moment, zone))
      : [],
    asked_utc: job.asked_utc ?? null,
    consecutive_failures: job.consecutive_failures,
    rights: job.permissions.map(({ permission, scopes }) => ({ permission, scopes })),
    rights_applied: job.permissions_applied === true,
    last: history.find((line) => line.run_path !== null) ?? null,
    history,
    missed: missedRows.length,
    missed_more: missedRows.length === MISSED_LIMIT,
    problem: null,
  };
}

/** The jobs of one page, each with its moments and its runs. A job that cannot be read is listed with its problem. */
export async function jobsViewOf(call: Call, query: JobsQuery, clock: Clock): Promise<JobsPage> {
  const page = (await call("cron.list", {
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    cursor: query.cursor ?? null,
  })) as CronPage;
  const now = clock.now().getTime();
  const language: Language = query.language === "el" ? "el" : "en";
  const items: JobView[] = [];
  for (const job of page.items) {
    try {
      items.push(await jobViewOf(call, job, now, language));
    } catch (error) {
      items.push(brokenOf(job.job_id, job.name, job.enabled, messageOf(error)));
    }
  }
  for (const broken of page.unreadable)
    items.push(brokenOf(broken.job_id, broken.name, broken.enabled, broken.problem));
  return { items, next_cursor: page.next_cursor };
}

function brokenOf(job_id: string, name: string, enabled: boolean, problem: string): JobView {
  return {
    job_id,
    name,
    enabled,
    schedule: null,
    timezone: null,
    next: [],
    asked_utc: null,
    consecutive_failures: 0,
    rights: [],
    rights_applied: false,
    last: null,
    history: [],
    missed: 0,
    missed_more: false,
    problem,
  };
}

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== "" ? error.message : "the job cannot be read";

/** A refusal of the cron package, with its sentence, as the server answers it. A stale yes is a conflict; the rest are input. */
function refusalOf(error: unknown): unknown {
  if (!(error instanceof CronError)) return error;
  const code = error.code === "ERR_CRON_PROPOSAL_OLD" ? "ERR_STALE_PROPOSAL" : "ERR_INPUT_CRON";
  return new RuntimeError(code, error.message);
}

function wishOf(input: NewJob) {
  return {
    name: input.name,
    text: input.when,
    timezone: input.timezone,
    does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: input.text }),
  };
}

/** What a person sees before the yes: the schedule, and the next moments on the clock of the zone. Nothing is saved. */
export async function proposeJobOf(call: Call, input: NewJob, clock: Clock): Promise<Proposed> {
  const service = new CronService({ call, clock });
  try {
    const proposal = service.propose(wishOf(input));
    return {
      name: proposal.job.name,
      timezone: proposal.job.timezone,
      schedule: proposal.schedule,
      next: proposal.next.map((local, index) => ({ local, utc: proposal.next_utc[index] ?? "" })),
      notes: proposal.notes,
    };
  } catch (error) {
    throw refusalOf(error);
  }
}

/** The yes. The cron service saves only when the moments that it finds now are the ones that were shown. */
export async function saveJobOf(call: Call, input: SavedJob, clock: Clock): Promise<Job> {
  const service = new CronService({ call, clock });
  try {
    const proposal = service.propose(wishOf(input));
    return await service.save({ ...proposal, next_utc: [...input.shown] });
  } catch (error) {
    throw refusalOf(error);
  }
}
