/**
 * Starts jobs at their planned moments (plan §13, H9). The kernel owns the plan and decides each moment once. This program only looks at
 * the clock, so it can stop, start again or run twice, and no moment gets a second run.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Clock } from "./clock.ts";
import { type Decision, decide, GRACE_MS, type MissedSummary, type PlannedJob } from "./decide.ts";
import { Activity, type Outcome, type Tools } from "./execution.ts";
import { codeOf } from "./kernel.ts";
import {
  languageOf,
  pausedText,
  type ResultNote,
  resultText,
  type SkippedJob,
  skippedText,
} from "./say.ts";
import { nextMoment } from "./schedule/moments.ts";
import { quietUntil } from "./schedule/quiet.ts";
import { localText, Zone } from "./schedule/zone.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];
type Skipped = "skipped_missed" | "skipped_quiet" | "skipped_pressure";

/** The kernel pauses a job after so many failures in a row. */
const FAILURES_BEFORE_PAUSE = 5;
/** One scheduler at a time starts jobs. The lock ends with the connection. */
const OWN_LOCK: {
  locks: { kind: "resource"; name: string }[];
  owner: string;
} = {
  locks: [{ kind: "resource", name: "cron-scheduler" }],
  owner: "cron-scheduler",
};
const MINUTE_MS = 60_000;

/** What happens with the jobs, for a log or a screen. */
export type Notice =
  | { readonly kind: "started" | "taken_over"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "ended"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "skipped"; readonly job: Job; readonly execution: Execution }
  | { readonly kind: "paused"; readonly job: Job }
  /** The moment came, and there is no room for it: `slot`, or what the machine is short of. */
  | { readonly kind: "held"; readonly job: Job; readonly waitsFor: readonly string[] }
  | { readonly kind: "problem"; readonly job: Job | null; readonly code: string };

export interface SchedulerOptions extends Omit<Tools, "clock"> {
  readonly clock: Clock;
  /** Why work that nobody waits for has to wait now. Empty: there is room. */
  readonly room: () => Promise<readonly string[]>;
  /** So many jobs run at the same time. */
  readonly atOnce?: number;
  /** So many missed moments of a job with the policy `run_all` run after each other. */
  readonly catchUp?: number;
  /** So long a job waits for room on the machine before its moment is skipped. */
  readonly holdMs?: number;
  /** The longest pause between two looks at the clock. */
  readonly lookEveryMs?: number;
  readonly onNotice?: (notice: Notice) => void;
}

/** A moment that came on time and waits. */
interface Held {
  readonly moment: number;
  /** Who waits longest comes first. */
  readonly since: number;
  readonly why: "slot" | "room";
  /** Since when it waits for this reason. */
  readonly from: number;
}

interface Active {
  readonly activity: Activity;
  /** Ends when the end is written down. */
  readonly recorded: Promise<void>;
}

export type Standing = "working" | "standby" | "offline";

export class Scheduler {
  readonly #options: Required<Omit<SchedulerOptions, "onNotice">>;
  readonly #notify: (notice: Notice) => void;
  readonly #active = new Map<string, Active>();
  readonly #held = new Map<string, Held>();
  /** Jobs whose start got no clear answer: perhaps the kernel has begun them, and nobody follows them. */
  readonly #unsure = new Set<string>();
  readonly #zones = new Map<string, Zone>();
  /** One tick at a time. */
  #ticking: Promise<Standing> | undefined;
  #hasLock = false;
  #lastLook = Number.NEGATIVE_INFINITY;
  #awakeSince = 0;
  #timer: NodeJS.Timeout | undefined;
  #isRunning = false;
  #isAbandoned = false;
  /** The next planned moment of all jobs, as the last tick saw it. */
  #nextPlanned = Number.POSITIVE_INFINITY;

  constructor(options: SchedulerOptions) {
    const { onNotice, ...rest } = options;
    this.#options = {
      atOnce: 2,
      catchUp: 10,
      holdMs: 30 * MINUTE_MS,
      lookEveryMs: 5_000,
      ...rest,
    };
    this.#notify = onNotice ?? (() => undefined);
  }

  /** Looks at the clock now and then, until `stop`. */
  start(): void {
    if (this.#isRunning) return;
    this.#isRunning = true;
    void this.#loop();
  }

  async #loop(): Promise<void> {
    while (this.#isRunning) {
      this.#isWoken = false;
      const standing = await this.tick();
      if (!this.#isRunning) return;
      // Somebody asked while this look went on, perhaps after the jobs were read.
      if (this.#isWoken) continue;
      const { clock, lookEveryMs } = this.#options;
      const until =
        standing === "working" ? this.#nextPlanned - clock.now().getTime() : lookEveryMs;
      const pause = Math.min(lookEveryMs, Math.max(until, 50));
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
        this.#timer = setTimeout(resolve, pause);
      });
      clearTimeout(this.#timer);
    }
  }

  #wake: () => void = () => undefined;
  #isWoken = false;

  /** Looks again at once, for example after somebody asked for a run. */
  wake(): void {
    this.#isWoken = true;
    this.#wake();
  }

  /** Begins nothing more. Workers go on by themselves, and the next scheduler writes their end down. */
  async stop(): Promise<void> {
    this.#isRunning = false;
    this.wake();
    await this.#ticking;
    this.#isAbandoned = true;
    if (this.#hasLock) {
      this.#hasLock = false;
      // intentionally ignored: the lock ends with the connection anyway
      await this.#options.call("guards.release_lock", OWN_LOCK).catch(() => undefined);
    }
  }

  /** As if this program had died: nothing more is written. For tests. */
  abandon(): void {
    this.#isRunning = false;
    this.#isAbandoned = true;
    this.wake();
  }

  /** Waits until everything that runs now has ended and is written down. */
  async settled(): Promise<void> {
    await Promise.all([...this.#active.values()].map((active) => active.recorded));
  }

  /** The jobs that run now. */
  get running(): readonly string[] {
    return [...this.#active.keys()];
  }

  cancel(jobId: string): boolean {
    const active = this.#active.get(jobId);
    active?.activity.cancel();
    return active !== undefined;
  }

  /** Looks at the clock and at every job once. */
  tick(): Promise<Standing> {
    this.#ticking ??= this.#look().finally(() => {
      this.#ticking = undefined;
    });
    return this.#ticking;
  }

  async #look(): Promise<Standing> {
    const { call, clock, lookEveryMs } = this.#options;
    for (const { activity } of this.#active.values()) activity.checkDeadline();
    try {
      await call("guards.acquire_lock", OWN_LOCK);
    } catch (error) {
      this.#hasLock = false;
      return codeOf(error) === "ERR_LOCKED" ? "standby" : this.#offline(error);
    }
    const now = clock.now().getTime();
    // A gap means sleep, a clock that was set, or a kernel that was gone. A clock set back is no gap.
    const isAwake = this.#hasLock && now - this.#lastLook <= Math.max(GRACE_MS, 2 * lookEveryMs);
    if (!isAwake) this.#awakeSince = now;
    this.#awakeSince = Math.min(this.#awakeSince, now);
    this.#lastLook = now;
    try {
      const jobs = await this.#jobs();
      const open = this.#hasLock ? jobs.filter(({ job_id }) => this.#unsure.has(job_id)) : jobs;
      this.#hasLock = true;
      for (const job of open) await this.#guarded(job, () => this.#takeOver(job));
      await this.#settleAll(jobs);
      return "working";
    } catch (error) {
      return this.#offline(error);
    }
  }

  #offline(error: unknown): Standing {
    this.#notify({ kind: "problem", job: null, code: codeOf(error) });
    return "offline";
  }

  async #jobs(): Promise<Job[]> {
    const jobs: Job[] = [];
    let cursor: string | null = null;
    do {
      const page: { items: Job[]; next_cursor: string | null } = await this.#options.call(
        "cron.list",
        { limit: 200, cursor },
      );
      jobs.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor !== null);
    return jobs;
  }

  /** The trouble of one job is no trouble of the others. */
  async #guarded(job: Job, act: () => Promise<void>): Promise<void> {
    try {
      await act();
    } catch (error) {
      const code = codeOf(error);
      // Somebody else decided the moment, or paused the job, since the list was read.
      if (code === "ERR_COMMAND_CONFLICT") return;
      this.#notify({ kind: "problem", job, code });
    }
  }

  async #settleAll(jobs: readonly Job[]): Promise<void> {
    const skipped: { job: Job; note: SkippedJob; execution: Execution }[] = [];
    let room: Promise<readonly string[]> | undefined;
    const askRoom = () => {
      room ??= this.#options.room();
      return room;
    };
    const place = (job: Job): number =>
      this.#held.get(job.job_id)?.since ?? Date.parse(job.next_run_utc ?? "");
    // Who waits longest comes first. The names make the order the same each time.
    const due = jobs
      .filter((job) => job.enabled && job.next_run_utc !== null)
      .sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name));
    this.#nextPlanned = Number.POSITIVE_INFINITY;
    for (const job of due) {
      if (this.#active.has(job.job_id)) continue;
      await this.#guarded(job, async () => {
        const next = await this.#settle(job, askRoom, (execution, following) => {
          const { missed = 0 } = execution.summary as MissedSummary;
          if (execution.status === "skipped_missed" || execution.status === "skipped_pressure") {
            const note = { name: job.name, missed: Math.max(missed, 1), next: following };
            skipped.push({ job, note, execution });
          }
        });
        if (next !== null) this.#nextPlanned = Math.min(this.#nextPlanned, next);
      });
    }
    await this.#tellSkipped(skipped);
  }

  #planOf(job: Job, planned: number): PlannedJob {
    const zone = this.#zones.get(job.timezone) ?? new Zone(job.timezone);
    this.#zones.set(job.timezone, zone);
    return {
      trigger: job.trigger,
      zone,
      quiet: job.quiet_hours ?? null,
      policy: job.missed_run_policy,
      planned,
    };
  }

  /** Decides every moment of a job that has come. The answer is when to look again. */
  async #settle(
    job: Job,
    askRoom: () => Promise<readonly string[]>,
    onSkipped: (execution: Execution, following: string | null) => void,
  ): Promise<number | null> {
    const { clock, catchUp, atOnce } = this.#options;
    let planned: number | null = Date.parse(job.next_run_utc ?? "");
    const skip = async (
      status: Skipped,
      moment: number,
      next: number | null,
      summary: object,
    ): Promise<void> => {
      const execution = await this.#decideMoment(job, status, moment, next, summary);
      this.#held.delete(job.job_id);
      this.#notify({ kind: "skipped", job, execution });
      onSkipped(execution, next === null ? null : localText(next, new Zone(job.timezone)));
      planned = next;
    };
    while (planned !== null) {
      const now = clock.now().getTime();
      const plan = this.#planOf(job, planned);
      const held = this.#held.get(job.job_id);
      if (held !== undefined && held.moment === planned && (await this.#isTooLate(plan, held))) {
        const waitsFor = await askRoom();
        if (waitsFor.length > 0) {
          const next = nextMoment(plan.trigger, plan.zone, held.moment);
          await skip("skipped_pressure", held.moment, next, { waits_for: [...waitsFor] });
          continue;
        }
      }
      const decision: Decision = decide(plan, {
        now,
        awakeSince: this.#awakeSince,
        held: held?.moment ?? null,
        catchUp,
      });
      if (decision.act === "wait") return decision.until;
      const { moment, next, summary } = decision;
      if (decision.act === "skip") {
        await skip(decision.status, moment, next, summary);
        continue;
      }
      const waitsFor = this.#active.size >= atOnce ? ["slot"] : await askRoom();
      if (waitsFor.length > 0) {
        const why = waitsFor[0] === "slot" ? "slot" : "room";
        if (held?.moment !== moment || held.why !== why) {
          const from = held?.why === why ? held.from : now;
          this.#held.set(job.job_id, { moment, since: held?.since ?? now, why, from });
          this.#notify({ kind: "held", job, waitsFor });
        }
        return null;
      }
      this.#unsure.add(job.job_id);
      const execution = await this.#decideMoment(job, "running", moment, next, summary);
      this.#unsure.delete(job.job_id);
      this.#held.delete(job.job_id);
      this.#notify({ kind: "started", job, execution });
      this.#follow(job, execution, false);
      return next;
    }
    return null;
  }

  /** A moment waits for room on the machine for half an hour, or until the next one comes. A timer has no next one, so it waits on. */
  async #isTooLate(plan: PlannedJob, held: Held): Promise<boolean> {
    if (held.why !== "room") return false;
    const now = this.#options.clock.now().getTime();
    const next = nextMoment(plan.trigger, plan.zone, held.moment);
    return next !== null && (next <= now || now - held.from >= this.#options.holdMs);
  }

  #decideMoment(
    job: Job,
    status: "running" | Skipped,
    moment: number,
    next: number | null,
    summary: object,
  ): Promise<Execution> {
    return this.#options.call("cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: new Date(moment).toISOString(),
      at_utc: this.#options.clock.now().toISOString(),
      status,
      next_run_utc: next === null ? null : new Date(next).toISOString(),
      summary: { ...summary },
    });
  }

  /** An execution that still runs in the list, although no scheduler is there that began it. */
  async #takeOver(job: Job): Promise<void> {
    const { call, clock } = this.#options;
    if (this.#active.has(job.job_id)) return;
    const [open] = await call("cron.history", { job_id: job.job_id, status: "running", limit: 1 });
    if (open === undefined) {
      this.#unsure.delete(job.job_id);
      return;
    }
    const execution = await call("cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: open.scheduled_utc,
      at_utc: clock.now().toISOString(),
      status: "running",
      lease_epoch: open.lease_epoch,
    });
    this.#unsure.delete(job.job_id);
    this.#notify({ kind: "taken_over", job, execution });
    this.#follow(job, execution, true);
  }

  #follow(job: Job, execution: Execution, isTakenOver: boolean): void {
    const activity = new Activity(this.#options, job, execution, isTakenOver);
    const recorded = activity.done.then((outcome) => this.#record(job, execution, outcome));
    this.#active.set(job.job_id, { activity, recorded });
  }

  /** Writes the end down, however long the kernel is away. */
  async #record(job: Job, execution: Execution, outcome: Outcome): Promise<void> {
    for (let pause = 100; !this.#isAbandoned; pause = Math.min(pause * 2, 5_000)) {
      try {
        await this.#end(job, execution, outcome);
        break;
      } catch (error) {
        const code = codeOf(error);
        this.#notify({ kind: "problem", job, code });
        // Another scheduler has it now, or it was over before.
        if (["ERR_STALE_LEASE", "ERR_INVALID_TRANSITION"].includes(code)) break;
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    this.#active.delete(job.job_id);
    this.wake();
  }

  async #end(job: Job, execution: Execution, outcome: Outcome): Promise<void> {
    const { call, clock } = this.#options;
    const { changes, reason, answer } = outcome;
    const note: ResultNote = {
      name: job.name,
      status: outcome.status,
      missed: execution.summary as MissedSummary,
      ...(reason === undefined ? {} : { reason }),
      ...(answer === undefined ? {} : { answer }),
      ...(changes !== undefined && "files" in changes ? { files: changes.files } : {}),
    };
    const text = resultText(note, languageOf(`${job.name} ${answer ?? ""}`));
    const isQueued = await this.#send(job, `cron-${execution.exec_id}`, {
      kind: "cron_result",
      job_id: job.job_id,
      exec_id: execution.exec_id,
      status: outcome.status,
      text,
    });
    const ended = await call("cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: execution.scheduled_utc,
      at_utc: clock.now().toISOString(),
      status: outcome.status,
      lease_epoch: execution.lease_epoch,
      tokens_used: outcome.tokens,
      delivery_status: isQueued ? "queued" : "not_requested",
      summary: {
        text: text.slice(0, 2000),
        ...(reason === undefined ? {} : { reason }),
        ...(changes === undefined ? {} : { changes: { ...changes } }),
      },
    });
    this.#notify({ kind: "ended", job, execution: ended });
    if (ended.status === "failed") await this.#tellPause(job, ended);
  }

  async #tellPause(job: Job, ended: Execution): Promise<void> {
    const now = (await this.#jobs()).find((each) => each.job_id === job.job_id);
    if (now === undefined || now.enabled || now.consecutive_failures < FAILURES_BEFORE_PAUSE)
      return;
    this.#notify({ kind: "paused", job: now });
    await this.#send(job, `cron-paused-${ended.exec_id}`, {
      kind: "cron_paused",
      job_id: job.job_id,
      text: pausedText(job.name, now.consecutive_failures, languageOf(job.name)),
    });
  }

  /** One message for each channel, however many jobs were skipped. */
  async #tellSkipped(
    skipped: readonly { job: Job; note: SkippedJob; execution: Execution }[],
  ): Promise<void> {
    const byChannel = Map.groupBy(skipped, ({ job }) => job.delivery_channel ?? null);
    for (const [channel, group] of byChannel) {
      const [first] = group;
      if (channel === null || first === undefined) continue;
      const names = group.map(({ job }) => job.name).join(" ");
      await this.#guarded(first.job, async () => {
        await this.#send(first.job, `cron-skipped-${first.execution.exec_id}`, {
          kind: "cron_skipped",
          job_ids: group.map(({ job }) => job.job_id),
          text: skippedText(
            group.map(({ note }) => note),
            languageOf(names),
          ),
        });
      });
    }
  }

  /** Puts a message into the durable outbox, once for its key. Quiet hours hold it back until they end. */
  async #send(job: Job, key: string, payload: Record<string, string | string[]>): Promise<boolean> {
    if (job.delivery_channel == null) return false;
    const now = this.#options.clock.now().getTime();
    const { quiet, zone } = this.#planOf(job, now);
    try {
      await this.#options.call("ledger.outbox_enqueue", {
        target: job.delivery_channel,
        key,
        payload,
        next_retry_utc: new Date(quietUntil(quiet, zone, now) ?? now).toISOString(),
      });
    } catch (error) {
      // The scheduler before this one has sent it, perhaps in other words.
      if (codeOf(error) !== "ERR_COMMAND_CONFLICT") throw error;
    }
    return true;
  }
}
