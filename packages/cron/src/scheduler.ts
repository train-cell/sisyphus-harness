/**
 * Starts jobs at their planned moments (plan §13, H9). The kernel owns the plan and decides each moment once. This program only looks at
 * the clock, so it can stop, start again or run twice, and no moment gets a second run.
 */
import type { ContractTypes } from "@harness/protocol";
import { type Decision, decide, GRACE_MS, type MissedSummary, type PlannedJob } from "./decide.ts";
import { Activity, type Outcome, readBlueprint } from "./execution.ts";
import { codeOf, mayPass } from "./kernel.ts";
import type { Notice, SchedulerOptions } from "./options.ts";
import { PlanKeeper } from "./plan-again.ts";
import { languageOf, type ResultNote, resultText, type SkippedJob } from "./say.ts";
import { nextMoment } from "./schedule/moments.ts";
import { localText, zoneOf } from "./schedule/zone.ts";
import { Messages, type Told } from "./tell.ts";
import { readJobs, UnreadableWatch } from "./unreadable.ts";
import { cutTo } from "./worker.ts";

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
/** The person is away and has allowed no jobs for that time (`reasonsToWait`). */
const WHILE_AWAY = "away";
const MINUTE_MS = 60_000;
/** So often an end that the kernel refuses is tried. After that it is written without the words of the job, and then left alone. */
const REFUSALS = 5;

/** A moment that came on time and waits, or a run that a person asked for. */
interface Held {
  /** The planned moment, or when the person asked. */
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

/** The first moment of a job that nobody has decided yet. */
const planOf = (job: Job): number | null =>
  job.next_run_utc === null ? null : Date.parse(job.next_run_utc);
/** Since when a person waits for a run of a job. */
const askedOf = (job: Job): number | null =>
  job.asked_utc === undefined ? null : Date.parse(job.asked_utc);

export class Scheduler {
  readonly #options: Required<
    Omit<SchedulerOptions, "onNotice" | "answerOf" | "before" | "isToldElsewhere">
  > &
    Pick<SchedulerOptions, "answerOf" | "before" | "isToldElsewhere">;
  readonly #notify: (notice: Notice) => void;
  readonly #messages: Messages;
  readonly #plans: PlanKeeper;
  readonly #unreadable: UnreadableWatch;
  readonly #active = new Map<string, Active>();
  readonly #held = new Map<string, Held>();
  /** Jobs whose start or take-over got no clear answer: perhaps the kernel has begun them, and nobody follows them. */
  readonly #unsure = new Set<string>();
  /** One tick at a time. */
  #ticking: Promise<Standing> | undefined;
  #hasLock = false;
  #lastLook = Number.NEGATIVE_INFINITY;
  #awakeSince = 0;
  #timer: NodeJS.Timeout | undefined;
  #isRunning = false;
  /** Aborted when this scheduler writes nothing more. */
  readonly #over = new AbortController();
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
    const { call, clock } = options;
    this.#messages = new Messages(call, clock);
    this.#plans = new PlanKeeper({
      call,
      clock,
      messages: this.#messages,
      guarded: (job, act) => this.#guarded(job, act),
      onMoved: (job, { from, to }) => {
        this.#held.delete(job.job_id);
        this.#notify({ kind: "planned_again", job, from, to });
      },
    });
    this.#unreadable = new UnreadableWatch({
      clock,
      messages: this.#messages,
      guarded: (act) => this.#guarded(null, act),
      onFound: (job) => this.#notify({ kind: "unreadable", job }),
    });
  }

  /** Looks at the clock now and then, until `stop`. */
  start(): void {
    if (this.#isRunning) return;
    this.#isRunning = true;
    void this.#loop();
  }

  async #loop(): Promise<void> {
    while (this.#isRunning) {
      await this.#options.before?.();
      if (!this.#isRunning) return;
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
    this.#over.abort();
    for (const { activity } of this.#active.values()) activity.letGo();
    if (this.#hasLock) {
      this.#hasLock = false;
      // intentionally ignored: the lock ends with the connection anyway
      await this.#options.call("guards.release_lock", OWN_LOCK).catch(() => undefined);
    }
  }

  /** As if this program had died: nothing more is written. For tests. */
  abandon(): void {
    this.#isRunning = false;
    this.#over.abort();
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

  /** A look that begins now. One that goes on may have begun before a sleep, and then it knows nothing of it. */
  async lookNow(): Promise<Standing> {
    await this.#ticking;
    return this.tick();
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
      const { jobs, unreadable } = await readJobs(call);
      const open = this.#hasLock ? jobs.filter(({ job_id }) => this.#unsure.has(job_id)) : jobs;
      this.#hasLock = true;
      for (const job of open) await this.#guarded(job, () => this.#takeOver(job));
      // Perhaps one of these runs. It is followed as soon as it can be read again.
      for (const { job_id } of unreadable) this.#unsure.add(job_id);
      await this.#unreadable.check(unreadable);
      await this.#settleAll(await this.#plans.check(jobs));
      return "working";
    } catch (error) {
      return this.#offline(error);
    }
  }

  #offline(error: unknown): Standing {
    this.#notify({ kind: "problem", job: null, code: codeOf(error) });
    return "offline";
  }

  /** The trouble of one job is no trouble of the others. */
  async #guarded(job: Job | null, act: () => Promise<void>): Promise<void> {
    try {
      await act();
    } catch (error) {
      const code = codeOf(error);
      // Somebody else decided the moment or changed the plan since the list was read.
      if (code === "ERR_COMMAND_CONFLICT" || code === "ERR_STALE_BASE") return;
      this.#notify({ kind: "problem", job, code });
    }
  }

  async #settleAll(jobs: readonly Job[]): Promise<void> {
    const skipped: Told<SkippedJob>[] = [];
    let room: Promise<readonly string[]> | undefined;
    const askRoom = () => {
      room ??= this.#options.room();
      return room;
    };
    const place = (job: Job): number => {
      const times = [planOf(job), askedOf(job)].filter((time) => time !== null);
      return this.#held.get(job.job_id)?.since ?? Math.min(...times);
    };
    // Who waits longest comes first. The names make the order the same each time.
    const due = jobs
      .filter((job) => job.enabled && (planOf(job) !== null || askedOf(job) !== null))
      .sort((a, b) => place(a) - place(b) || a.name.localeCompare(b.name));
    this.#nextPlanned = Number.POSITIVE_INFINITY;
    for (const job of due) {
      if (this.#active.has(job.job_id)) continue;
      await this.#guarded(job, async () => {
        const next = await this.#settle(job, askRoom, (execution, following) => {
          const { missed = 0 } = execution.summary as MissedSummary;
          if (execution.status === "skipped_missed" || execution.status === "skipped_pressure") {
            const note = { name: job.name, missed: Math.max(missed, 1), next: following };
            skipped.push({ job, key: execution.exec_id, note });
          }
        });
        if (next !== null) this.#nextPlanned = Math.min(this.#nextPlanned, next);
      });
    }
    for (const { jobs, send } of this.#messages.skipped(skipped)) {
      const channel = jobs[0].delivery_channel;
      if (channel != null && this.#options.isToldElsewhere?.(channel) === true) continue;
      await this.#guarded(jobs[0], send);
    }
  }

  #planOf(job: Job, planned: number): PlannedJob {
    return {
      trigger: job.trigger,
      zone: zoneOf(job.timezone),
      quiet: job.quiet_hours ?? null,
      policy: job.missed_run_policy,
      planned,
    };
  }

  /**
   * Decides every moment of a job that has come. A person who asked gets the run of such a moment, and when none is due a run beside the
   * plan. The answer is when to look again.
   */
  async #settle(
    job: Job,
    askRoom: () => Promise<readonly string[]>,
    onSkipped: (execution: Execution, following: string | null) => void,
  ): Promise<number | null> {
    const { clock, catchUp } = this.#options;
    const asked = askedOf(job);
    let planned = planOf(job);
    const skip = async (
      status: Skipped,
      moment: number,
      next: number | null,
      summary: object,
    ): Promise<void> => {
      const execution = await this.#decideMoment(job, status, moment, next, summary);
      this.#held.delete(job.job_id);
      this.#notify({ kind: "skipped", job, execution });
      onSkipped(execution, next === null ? null : localText(next, zoneOf(job.timezone)));
      planned = next;
    };
    while (planned !== null) {
      const now = clock.now().getTime();
      const plan = this.#planOf(job, planned);
      const held = this.#held.get(job.job_id);
      const isPatient = asked !== null || held?.moment !== planned;
      if (held !== undefined && !isPatient && this.#isTooLate(plan, held)) {
        const waitsFor = await this.#roomFor(job, askRoom);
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
        isAsked: asked !== null,
      });
      if (decision.act === "wait") {
        planned = decision.until;
        break;
      }
      const { moment, next, summary } = decision;
      if (decision.act === "skip") {
        await skip(decision.status, moment, next, summary);
        continue;
      }
      const isBegun = await this.#begin(job, moment, askRoom, () =>
        this.#decideMoment(job, "running", moment, next, summary),
      );
      return isBegun ? next : null;
    }
    const { asked_utc } = job;
    if (asked !== null && asked_utc !== undefined) {
      await this.#begin(job, asked, askRoom, () => this.#answer(job, asked_utc));
    }
    return planned;
  }

  /**
   * Why a job has to wait now. A reminder starts no program and no model, so what is short on the machine does not hold it back: the person would
   * hear of it too late, or never. What the person has closed while away stays closed for it too.
   */
  async #roomFor(job: Job, askRoom: () => Promise<readonly string[]>): Promise<readonly string[]> {
    const waitsFor = await askRoom();
    if (waitsFor.length === 0 || !(await this.#isReminder(job))) return waitsFor;
    return waitsFor.filter((why) => why === WHILE_AWAY);
  }

  /** A text that is only sent. */
  async #isReminder(job: Job): Promise<boolean> {
    try {
      const { kind } = await readBlueprint(this.#options.call, job.blueprint_sha256);
      return kind === "remind";
    } catch {
      // intentionally ignored: it waits like every other job, and its run says what is wrong with it
      return false;
    }
  }

  /** Begins a run when it has a place and the machine has room. Without them it waits, and `moment` says what waits. */
  async #begin(
    job: Job,
    moment: number,
    askRoom: () => Promise<readonly string[]>,
    decideIt: () => Promise<Execution>,
  ): Promise<boolean> {
    const { atOnce, clock } = this.#options;
    const isFull = this.#active.size >= atOnce && !(await this.#isReminder(job));
    const waitsFor = isFull ? ["slot"] : await this.#roomFor(job, askRoom);
    if (waitsFor.length > 0) {
      const held = this.#held.get(job.job_id);
      const why = waitsFor[0] === "slot" ? "slot" : "room";
      if (held?.moment !== moment || held.why !== why) {
        const now = clock.now().getTime();
        const from = held?.why === why ? held.from : now;
        this.#held.set(job.job_id, { moment, since: held?.since ?? now, why, from });
        this.#notify({ kind: "held", job, waitsFor });
      }
      return false;
    }
    this.#unsure.add(job.job_id);
    const execution = await decideIt();
    this.#unsure.delete(job.job_id);
    this.#held.delete(job.job_id);
    this.#notify({ kind: "started", job, execution });
    this.#follow(job, execution, false);
    return true;
  }

  /** A moment waits for room on the machine for half an hour, or until the next one comes. A timer has no next one, so it waits on. */
  #isTooLate(plan: PlannedJob, held: Held): boolean {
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

  /** The run that a person asked for, beside the plan. */
  #answer(job: Job, asked_utc: string): Promise<Execution> {
    const now = this.#options.clock.now().toISOString();
    return this.#options.call("cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: now,
      at_utc: now,
      status: "running",
      answers_utc: asked_utc,
      summary: { asked_utc },
    });
  }

  /** An execution that still runs in the list, although no scheduler is there that began it. */
  async #takeOver(job: Job): Promise<void> {
    const { call, clock } = this.#options;
    if (this.#active.has(job.job_id)) return;
    // Until there is an answer. Without one the next look asks again, because nobody else follows this run.
    this.#unsure.add(job.job_id);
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
    const activity = new Activity(this.#options, job, execution, isTakenOver, this.#over.signal);
    const recorded = activity.done.then((outcome) => this.#record(job, execution, outcome));
    this.#active.set(job.job_id, { activity, recorded });
  }

  /**
   * Writes the end down, however long the kernel is away. An end that the kernel refuses would be refused for ever, and the job would keep its
   * place and never run again. So it is then written as a failure that says this, without the words that came from the job.
   */
  async #record(job: Job, execution: Execution, outcome: Outcome): Promise<void> {
    let end = outcome;
    let refusals = 0;
    for (let pause = 100; !this.#over.signal.aborted; pause = Math.min(pause * 2, 5_000)) {
      try {
        await this.#end(job, execution, end);
        break;
      } catch (error) {
        const code = codeOf(error);
        this.#notify({ kind: "problem", job, code });
        // Another scheduler has it now, or it was over before.
        if (["ERR_STALE_LEASE", "ERR_INVALID_TRANSITION"].includes(code)) break;
        if (!mayPass(error)) refusals += 1;
        // Also without its words. The next program that starts finds the run and says how it went.
        if (refusals >= 2 * REFUSALS) break;
        if (refusals === REFUSALS)
          end = { status: "failed", reason: "record", tokens: outcome.tokens };
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    this.#active.delete(job.job_id);
    this.wake();
  }

  async #end(job: Job, execution: Execution, outcome: Outcome): Promise<void> {
    const { call, clock } = this.#options;
    const { changes, reason, answer, unanswered } = outcome;
    const note: ResultNote = {
      name: job.name,
      status: outcome.status,
      missed: execution.summary as MissedSummary,
      ...(reason === undefined ? {} : { reason }),
      ...(answer === undefined ? {} : { answer }),
      ...(unanswered === undefined ? {} : { unanswered }),
      ...(changes !== undefined && "files" in changes ? { files: changes.files } : {}),
    };
    const text = resultText(note, languageOf(`${job.name} ${answer ?? ""}`));
    const isQueued = await this.#messages.result(job, execution, outcome.status, text);
    const ended = await call("cron.record_execution", {
      job_id: job.job_id,
      scheduled_utc: execution.scheduled_utc,
      at_utc: clock.now().toISOString(),
      status: outcome.status,
      lease_epoch: execution.lease_epoch,
      tokens_used: outcome.tokens,
      delivery_status: isQueued ? "queued" : "not_requested",
      summary: {
        text: cutTo(text, 2000),
        ...(reason === undefined ? {} : { reason }),
        ...(changes === undefined ? {} : { changes: { ...changes } }),
      },
    });
    this.#notify({ kind: "ended", job, execution: ended });
    if (ended.status === "failed") await this.#tellPause(job, ended);
  }

  async #tellPause(job: Job, ended: Execution): Promise<void> {
    const { jobs } = await readJobs(this.#options.call);
    const now = jobs.find((each) => each.job_id === job.job_id);
    if (now === undefined || now.enabled || now.consecutive_failures < FAILURES_BEFORE_PAUSE)
      return;
    this.#notify({ kind: "paused", job: now });
    await this.#messages.paused(now, ended);
  }
}
