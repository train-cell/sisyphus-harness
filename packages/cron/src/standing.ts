/** Why a job does nothing by itself: a person or its failures have paused it, or its only moment has passed (plan §13, H9). */
import type { ContractTypes } from "@harness/protocol";
import type { Call } from "./kernel.ts";
import { type Language, overText, pausedByText } from "./say.ts";
import { localText, type Zone } from "./schedule/zone.ts";

type Job = ContractTypes["CronJob"];

/**
 * A one-time job whose moment has passed. While a run of it is asked for or at work it is not over: only the kernel knows of the run, so it is
 * asked, and only for a job that has no moment left.
 */
export async function isOver(call: Call, job: Job, now: number): Promise<boolean> {
  const { job_id, trigger, enabled } = job;
  if (trigger.kind !== "once" || (job.asked_utc ?? null) !== null) return false;
  // A moment that is due stays the plan of an active job until its run begins. A resume of a paused one would refuse it.
  const isAhead = enabled ? job.next_run_utc !== null : Date.parse(trigger.at_utc) > now;
  if (isAhead) return false;
  return (await call("cron.history", { job_id, status: "running", limit: 1 })).length === 0;
}

export interface Rest {
  /** Who paused it and when, on the clock of the job. Null for one that is not paused. */
  readonly paused: string | null;
  /** Said of a one-time job that is over. */
  readonly over: string | null;
}

/** The sentences for whoever wonders why a job does not run. The terminal and the page say the same ones. */
export const restOf = (
  { paused }: Job,
  isOverNow: boolean,
  zone: Zone,
  language: Language,
): Rest => ({
  paused:
    paused === undefined
      ? null
      : pausedByText(paused, localText(Date.parse(paused.at_utc), zone), language),
  over: isOverNow ? overText(language) : null,
});
