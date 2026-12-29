/**
 * The jobs of the settings page (plan §13, H9, Appendix C "cron"). The page reads each job as the kernel keeps it, and the cron package
 * puts the words on it: the schedule as a sentence, the next three moments on the clock of the job's zone, and the runs. A proposal and its
 * yes go through the cron service, so the page and the terminal say the same and refuse the same. Nothing here starts a job: a start is a
 * request of its own, and the kernel keeps it.
 */
import type {
  SiteJob,
  SiteJobMoment,
  SiteJobProposal,
  SiteJobRun,
  SiteJobs,
  SiteJobWish,
} from "@harness/bff";
import {
  BLUEPRINT_FORMAT,
  type Call,
  type Clock,
  CronError,
  CronService,
  isOver,
  type Language,
  localText,
  momentsAfter,
  parseBlueprint,
  quietUntil,
  restOf,
  runIdOf,
  scheduleText,
  Zone,
} from "@harness/cron";
import type { ContractTypes } from "@harness/protocol";
import { RuntimeError } from "@harness/runtime";
import { codeOf } from "../cause.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** The moments that the page shows for a job, and the executions it reads for one. */
const MOMENTS = 3;
const HISTORY = 10;
/** The missed moments are counted up to this many; a longer count says so. */
const MISSED_LIMIT = 100;
/** Statuses of an execution that had a run, which has a page of its own. */
const RUN_STATUSES = ["running", "succeeded", "failed", "cancelled"] as const;
/** So many moments in quiet hours are passed over. A job whose moments all fall into them has none that runs. */
const MOST_HELD = 10_000;

export interface JobsQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly language?: string;
}

/** The yes: the same job, and the moments that the person was shown, as UTC texts. */
export type SavedJob = SiteJobWish & { readonly shown: readonly string[] };

/** The next moments at which the job really runs: one in its quiet hours is held, and a timer waits for their end. */
export function nextOf({ trigger, quiet_hours }: Job, zone: Zone, now: number): number[] {
  const moments: number[] = [];
  let held = 0;
  for (const moment of momentsAfter(trigger, zone, now)) {
    const end = quietUntil(quiet_hours ?? null, zone, moment);
    if (end === null) moments.push(moment);
    else if (trigger.kind === "once") moments.push(end);
    else held += 1;
    if (moments.length === MOMENTS || held === MOST_HELD) break;
  }
  return moments;
}

export const momentOf = (moment: number, zone: Zone): SiteJobMoment => ({
  local: localText(moment, zone),
  utc: new Date(moment).toISOString(),
});

export const hadRun = ({ status }: Execution): boolean =>
  RUN_STATUSES.some((one) => one === status);

/** Where the run of an execution is shown. Null for a reminder, and for one that failed before its run began: a link would lead to nothing. */
export async function runPathOf(call: Call, execution: Execution): Promise<string | null> {
  if (!hadRun(execution)) return null;
  const run_id = runIdOf(execution.exec_id);
  try {
    await call("run.get", { run_id });
    return `/runs/${run_id}`;
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
}

async function runOf(call: Call, execution: Execution, zone: Zone): Promise<SiteJobRun> {
  const { text } = execution.summary as { text?: unknown };
  return {
    exec_id: execution.exec_id,
    status: execution.status,
    scheduled: localText(Date.parse(execution.scheduled_utc), zone),
    run_path: await runPathOf(call, execution),
    summary: typeof text === "string" ? text : null,
  };
}

/** The last execution that had a run. After many moments without one it is older than the lines of the history, and is asked for. */
export async function lastOf(call: Call, job: Pick<Job, "job_id">, history: readonly Execution[]) {
  const there = history.find(hadRun);
  if (there !== undefined || history.length < HISTORY) return there ?? null;
  const found = await Promise.all(
    RUN_STATUSES.map((status) => call("cron.history", { job_id: job.job_id, status, limit: 1 })),
  );
  const newest = found.flat().sort((a, b) => b.scheduled_utc.localeCompare(a.scheduled_utc));
  return newest[0] ?? null;
}

async function jobViewOf(call: Call, job: Job, now: number, language: Language): Promise<SiteJob> {
  const { job_id } = job;
  let plan: Pick<SiteJob, "schedule" | "next">;
  let zone: Zone;
  try {
    zone = new Zone(job.timezone);
    plan = {
      schedule: scheduleText(job.trigger, zone, language),
      next: job.enabled ? nextOf(job, zone, now).map((moment) => momentOf(moment, zone)) : [],
    };
  } catch (error) {
    // Trouble of this job only. Every other error is one of the kernel, and then nothing of the page is known.
    if (!(error instanceof CronError)) throw error;
    return brokenOf(job_id, job.name, job.enabled, error.message);
  }
  const rows = await call("cron.history", { job_id, limit: HISTORY });
  const missed = await call("cron.history", {
    job_id,
    status: "skipped_missed",
    limit: MISSED_LIMIT,
  });
  const last = await lastOf(call, job, rows);
  const rest = restOf(job, await isOver(call, job, now), zone, language);
  const due = job.enabled ? job.next_run_utc : null;
  return {
    job_id,
    name: job.name,
    enabled: job.enabled,
    ...rest,
    ...plan,
    timezone: zone.name,
    due_utc: due !== null && Date.parse(due) <= now ? due : null,
    asked_utc: job.asked_utc ?? null,
    consecutive_failures: job.consecutive_failures,
    rights: job.permissions.map(({ permission, scopes }) => ({ permission, scopes })),
    rights_applied: job.permissions_applied === true,
    last: last === null ? null : await runOf(call, last, zone),
    history: await Promise.all(rows.map((row) => runOf(call, row, zone))),
    missed: missed.length,
    missed_more: missed.length === MISSED_LIMIT,
    problem: null,
  };
}

/** The jobs of one page, each with its moments and its runs. A job that cannot be read is listed with its problem. */
export async function jobsViewOf(call: Call, query: JobsQuery, clock: Clock): Promise<SiteJobs> {
  const page = await call("cron.list", {
    ...(query.limit === undefined ? {} : { limit: query.limit }),
    cursor: query.cursor ?? null,
  });
  const now = clock.now().getTime();
  const language: Language = query.language === "el" ? "el" : "en";
  const items: SiteJob[] = [];
  for (const job of page.items) items.push(await jobViewOf(call, job, now, language));
  for (const { job_id, name, enabled, problem } of page.unreadable)
    items.push(brokenOf(job_id, name, enabled, problem));
  return { items, next_cursor: page.next_cursor };
}

function brokenOf(job_id: string, name: string, enabled: boolean, problem: string): SiteJob {
  return {
    job_id,
    name,
    enabled,
    paused: null,
    over: null,
    schedule: null,
    timezone: null,
    next: [],
    due_utc: null,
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

/** A refusal of the cron package, with its sentence, as the server answers it. A stale yes is a conflict; the rest are input. */
function refusalOf(error: unknown): unknown {
  if (!(error instanceof CronError)) return error;
  const code = error.code === "ERR_CRON_PROPOSAL_OLD" ? "ERR_STALE_PROPOSAL" : "ERR_INPUT_CRON";
  return new RuntimeError(code, error.message);
}

function wishOf(input: SiteJobWish) {
  return {
    name: input.name,
    text: input.when,
    timezone: input.timezone,
    does: parseBlueprint({ format: BLUEPRINT_FORMAT, kind: "remind", text: input.text }),
  };
}

/** What a person sees before the yes: the schedule, and the next moments on the clock of the zone. Nothing is saved. */
export async function proposeJobOf(
  call: Call,
  input: SiteJobWish,
  clock: Clock,
): Promise<SiteJobProposal> {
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

/** Goes on from now, as the cron service does it: the moments of the pause were not missed, because the person did not want them. */
export async function resumeJobOf(call: Call, jobId: string, clock: Clock): Promise<Job> {
  try {
    return await new CronService({ call, clock }).resume(jobId);
  } catch (error) {
    throw refusalOf(error);
  }
}
