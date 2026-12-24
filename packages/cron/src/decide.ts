/**
 * What happens to a job whose planned moment has come: it runs, it waits, or a row says that it was skipped. This is a pure function of
 * the plan and the time, so a scheduler that starts again decides as the one before it would have.
 */
import type { ContractTypes } from "@harness/protocol";
import { matches, momentsAfter, nextMoment, type Trigger } from "./schedule/moments.ts";
import { type QuietHours, quietUntil } from "./schedule/quiet.ts";
import type { Zone } from "./schedule/zone.ts";

/** A moment that is seen this much later was missed. The scheduler looks far more often. */
export const GRACE_MS = 60_000;

export interface PlannedJob {
  readonly trigger: Trigger;
  readonly zone: Zone;
  readonly quiet: QuietHours | null;
  readonly policy: ContractTypes["MissedRunPolicy"];
  /** The plan: the first moment that nobody has decided yet. */
  readonly planned: number;
}

export interface Situation {
  readonly now: number;
  /** Since when the scheduler has looked at the jobs without a pause. */
  readonly awakeSince: number;
  /** A moment that was seen on time and waits for room. */
  readonly held: number | null;
  /** The most missed moments of one job that run one after the other. */
  readonly catchUp: number;
  /** A person waits for a run of this job now, so quiet hours hold back none that is due. */
  readonly isAsked?: boolean;
}

/**
 * What the row of an execution says about moments that did not run on time. `why`: the harness was `off`, it was `busy`, or there were
 * more than the `limit`.
 */
export interface MissedSummary {
  readonly missed?: number;
  readonly quiet?: number;
  readonly from?: string;
  readonly to?: string;
  readonly why?: "off" | "busy" | "limit";
}

export type Decision =
  | { readonly act: "wait"; readonly until: number }
  | {
      readonly act: "skip";
      readonly status: "skipped_missed" | "skipped_quiet";
      readonly moment: number;
      readonly next: number | null;
      readonly summary: MissedSummary;
    }
  | {
      readonly act: "run";
      readonly moment: number;
      readonly next: number | null;
      readonly summary: MissedSummary;
    };

const utc = (moment: number): string => new Date(moment).toISOString();

export function decide(job: PlannedJob, situation: Situation): Decision {
  const { trigger, zone, planned } = job;
  if (planned > situation.now) return { act: "wait", until: planned };
  const isOwn = matches(trigger, zone, planned);
  if (!isOwn && trigger.kind !== "event") {
    // Somebody set the plan to this moment by hand, so neither the hour nor a delay stands against it.
    const next = nextMoment(trigger, zone, planned);
    return { act: "run", moment: planned, next, summary: {} };
  }
  return trigger.kind === "cron_expression"
    ? decideRepeated(job, situation)
    : decideSingle(job, situation);
}

/** A timer or an event: nothing comes after it, so quiet hours hold it back and do not skip it. */
function decideSingle(job: PlannedJob, situation: Situation): Decision {
  const { trigger, zone, quiet, policy, planned } = job;
  const { now, held, awakeSince, isAsked = false } = situation;
  const quietEnd = quietUntil(quiet, zone, now);
  if (quietEnd !== null && !isAsked) return { act: "wait", until: quietEnd };
  const due = quietUntil(quiet, zone, planned) ?? planned;
  const common = { moment: planned, next: nextMoment(trigger, zone, planned) };
  if (now - due <= GRACE_MS || held === planned) return { act: "run", ...common, summary: {} };
  const why = due >= awakeSince - GRACE_MS ? "busy" : "off";
  const summary: MissedSummary = { missed: 1, from: utc(planned), to: utc(planned), why };
  return policy === "skip" && why === "off"
    ? { act: "skip", status: "skipped_missed", ...common, summary }
    : { act: "run", ...common, summary };
}

interface Due {
  /** The moments that count, at most the newest `catchUp` + 1 of them. */
  readonly newest: number[];
  readonly count: number;
  readonly first: number;
  readonly quiet: { count: number; first: number; last: number };
}

/** Every planned moment up to now. Those in quiet hours would not have run, so nobody missed them. */
function dueMoments(job: PlannedJob, now: number, keep: number): Due {
  const newest: number[] = [];
  const quiet = { count: 0, first: 0, last: 0 };
  let count = 0;
  let first = 0;
  for (const moment of momentsAfter(job.trigger, job.zone, job.planned - 1)) {
    if (moment > now) break;
    if (quietUntil(job.quiet, job.zone, moment) !== null) {
      if (quiet.count === 0) quiet.first = moment;
      quiet.last = moment;
      quiet.count += 1;
      continue;
    }
    if (count === 0) first = moment;
    count += 1;
    newest.push(moment);
    if (newest.length > keep) newest.shift();
  }
  return { newest, count, first, quiet };
}

function decideRepeated(job: PlannedJob, situation: Situation): Decision {
  const { trigger, zone, policy } = job;
  const { now, held, awakeSince, catchUp, isAsked = false } = situation;
  const due = dueMoments(job, now, catchUp + 1);
  const last = due.newest.at(-1);
  const quietEnd = quietUntil(job.quiet, zone, now);
  if (last === undefined) return skipQuiet(job, due, quietEnd ?? now);
  if (quietEnd !== null && !isAsked) return { act: "wait", until: quietEnd };

  const after = nextMoment(trigger, zone, now);
  const isOnTime = now - last <= GRACE_MS || held === last;
  const late = due.count - (isOnTime ? 1 : 0);
  const before = due.newest.at(-2);
  const quiet = due.quiet.count > 0 ? { quiet: due.quiet.count } : {};
  if (late === 0) return { act: "run", moment: last, next: after, summary: quiet };

  const lastLate = isOnTime && before !== undefined ? before : last;
  const why = due.first >= awakeSince - GRACE_MS ? "busy" : "off";
  const all: MissedSummary = {
    missed: late,
    from: utc(due.first),
    to: utc(lastLate),
    why,
    ...quiet,
  };
  if (policy === "run_once") return { act: "run", moment: last, next: after, summary: all };
  if (policy === "skip") {
    const next = isOnTime ? last : after;
    return { act: "skip", status: "skipped_missed", moment: lastLate, next, summary: all };
  }
  const [oldest = last, second] = due.newest;
  if (due.count > catchUp) {
    const summary: MissedSummary = {
      missed: due.count - catchUp,
      from: utc(due.first),
      to: utc(oldest),
      why: "limit",
    };
    const next = second ?? after;
    return { act: "skip", status: "skipped_missed", moment: oldest, next, summary };
  }
  const isLate = oldest !== last || !isOnTime;
  const one: MissedSummary = { missed: 1, from: utc(oldest), to: utc(oldest), why };
  return { act: "run", moment: oldest, next: second ?? after, summary: isLate ? one : {} };
}

/** One row for all moments of a quiet stretch, those that are still to come too. */
function skipQuiet(job: PlannedJob, due: Due, end: number): Decision {
  let { count, last } = due.quiet;
  let next: number | null = null;
  for (const moment of momentsAfter(job.trigger, job.zone, last)) {
    next = moment;
    if (moment >= end) break;
    last = moment;
    count += 1;
  }
  const summary: MissedSummary = { quiet: count, from: utc(due.quiet.first), to: utc(last) };
  return { act: "skip", status: "skipped_quiet", moment: due.quiet.last, next, summary };
}
