/**
 * The plan of a job after a clock that was wrong (guide, "When clocks change"). A look at a clock that is ahead moves the plan behind it,
 * and with the right clock the job would wait for that time, perhaps for years. So a plan that is later than the next own moment of the
 * job goes back to it. A moment that has a row keeps it and gets no second run.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Clock } from "./clock.ts";
import type { Call } from "./kernel.ts";
import type { MovedJob } from "./say.ts";
import { momentsAfter } from "./schedule/moments.ts";
import { quietUntil } from "./schedule/quiet.ts";
import { localText, zoneOf } from "./schedule/zone.ts";
import type { Messages, Told } from "./tell.ts";

type Job = ContractTypes["CronJob"];

/**
 * A small correction of the clock moves no plan. A run may have stood for several missed moments, and only the last of them has a row, so
 * after a correction by a few minutes the others would run again.
 */
const SMALL_MS = 10 * 60_000;
const PAGE = 1000;

/** The first moment after `now` at which the job may run, or null when there is none before the end of the plan. */
export function firstFree(
  job: Job,
  now: number,
  planned: number,
  decided: ReadonlySet<number>,
): number | null {
  const zone = zoneOf(job.timezone);
  for (const moment of momentsAfter(job.trigger, zone, now)) {
    if (moment >= planned - SMALL_MS) return null;
    if (!decided.has(moment) && quietUntil(job.quiet_hours, zone, moment) === null) return moment;
  }
  return null;
}

export interface PlanKeeperOptions {
  readonly call: Call;
  readonly clock: Clock;
  readonly messages: Messages;
  /** Keeps the trouble of one job from the others. */
  readonly guarded: (job: Job, act: () => Promise<void>) => Promise<void>;
  readonly onMoved: (job: Job, note: MovedJob) => void;
}

interface Late {
  readonly job: Job;
  readonly replaces: string;
  readonly to: number;
}

export class PlanKeeper {
  readonly #options: PlanKeeperOptions;
  /** Plans that were right at a moment. They stay right until the clock goes back or the plan moves. */
  readonly #right = new Map<string, { readonly plan: string; readonly at: number }>();

  constructor(options: PlanKeeperOptions) {
    this.#options = options;
  }

  /** The jobs with the plans that they should have. Whoever gets the results of a job reads that it was planned again. */
  async check(jobs: readonly Job[]): Promise<Job[]> {
    const { call, clock, guarded, messages, onMoved } = this.#options;
    const now = clock.now().getTime();
    const late: Late[] = [];
    for (const job of jobs) {
      const replaces = job.next_run_utc;
      if (!job.enabled || replaces === null || Date.parse(replaces) <= now) continue;
      await guarded(job, async () => {
        const to = await this.#placeOf(job, replaces, now);
        if (to !== null) late.push({ job, replaces, to });
      });
    }
    // The message goes first: after a crash the next scheduler sees the same plan, and the outbox has the same key.
    const told = late
      .filter(({ job }) => job.trigger.kind !== "event")
      .map((each): Told<MovedJob> => {
        const key = `${each.job.job_id}-${Date.parse(each.replaces)}-${each.to}`;
        return { job: each.job, key, note: noteOf(each) };
      });
    for (const { jobs, send } of messages.plannedAgain(told)) await guarded(jobs[0], send);
    const moved = new Map<string, Job>();
    for (const each of late) {
      const { job, replaces, to } = each;
      await guarded(job, async () => {
        const next_run_utc = new Date(to).toISOString();
        const params = { job_id: job.job_id, next_run_utc, replaces_utc: replaces };
        const again = await call("cron.resume", params);
        moved.set(job.job_id, again);
        onMoved(again, noteOf(each));
      });
    }
    return jobs.map((job) => moved.get(job.job_id) ?? job);
  }

  /** Where the plan of a job belongs, or null when it is right. */
  async #placeOf(job: Job, plan: string, now: number): Promise<number | null> {
    const right = this.#right.get(job.job_id);
    if (right?.plan === plan && right.at <= now) return null;
    const planned = Date.parse(plan);
    // An event has happened already, so its job never waits for a later time.
    if (job.trigger.kind === "event") return planned - now > SMALL_MS ? now : null;
    // A timer has one moment, and that is its plan.
    const isLate =
      job.trigger.kind === "cron_expression" && firstFree(job, now, planned, new Set()) !== null;
    const to = isLate ? firstFree(job, now, planned, await this.#decided(job, plan, now)) : null;
    if (to === null) this.#right.set(job.job_id, { plan, at: now });
    return to;
  }

  /** The moments between now and the plan that have a row, from the time when the clock was ahead. */
  async #decided(job: Job, plan: string, now: number): Promise<Set<number>> {
    const decided = new Set<number>();
    for (let before_utc = plan; ; ) {
      const params = { job_id: job.job_id, before_utc, limit: PAGE };
      const rows = await this.#options.call("cron.history", params);
      for (const { scheduled_utc } of rows) decided.add(Date.parse(scheduled_utc));
      const last = rows.at(-1);
      if (last === undefined || rows.length < PAGE || Date.parse(last.scheduled_utc) <= now) {
        return decided;
      }
      before_utc = last.scheduled_utc;
    }
  }
}

function noteOf({ job, replaces, to }: Late): MovedJob {
  const zone = zoneOf(job.timezone);
  return { name: job.name, from: localText(Date.parse(replaces), zone), to: localText(to, zone) };
}
