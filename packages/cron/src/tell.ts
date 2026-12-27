/**
 * What the scheduler tells people about jobs. Every message goes into the durable outbox of the kernel, once for its key, so a scheduler
 * that starts again sends nothing twice. The quiet hours of a job hold its messages back until they end.
 */
import { createHash } from "node:crypto";
import type { ContractTypes } from "@harness/protocol";
import type { Clock } from "./clock.ts";
import { type Call, codeOf } from "./kernel.ts";
import {
  languageOf,
  type MovedJob,
  pausedText,
  plannedAgainText,
  type SkippedJob,
  skippedText,
  type UnreadableNote,
  unreadableText,
} from "./say.ts";
import { quietUntil } from "./schedule/quiet.ts";
import { zoneOf } from "./schedule/zone.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** The value of `held` in a message that the quiet hours hold. */
export const HELD_BY_QUIET_HOURS = "quiet_hours";

/**
 * A message that nothing holds back is due so long ago. The time that it has keeps the order, and a clock that was years ahead when the
 * message was written does not keep it for these years.
 */
const LONG_AGO_MS = 30 * 366 * 86_400_000;

/** Whoever gets the results of a job. Of a job that cannot be read, nobody knows the quiet hours. */
interface Addressee extends Partial<Pick<Job, "quiet_hours" | "timezone">> {
  readonly job_id: string;
  readonly name: string;
  readonly delivery_channel?: string | null | undefined;
}

/** What to tell about one job of a group. The keys of the whole group make it one message, however often it is sent. */
export interface Told<Note, To extends Addressee = Job> {
  readonly job: To;
  readonly key: string;
  readonly note: Note;
}

/** One message to one channel. Sending it is a step of its own, so that the trouble of a channel stays there. */
export interface Message<To> {
  /** The jobs that it is about, at least one. */
  readonly jobs: readonly [To, ...To[]];
  readonly send: () => Promise<void>;
}

export class Messages {
  readonly #call: Call;
  readonly #clock: Clock;

  constructor(call: Call, clock: Clock) {
    this.#call = call;
    this.#clock = clock;
  }

  /** The end of an execution. The answer says whether the message is on its way. */
  result(job: Job, execution: Execution, status: string, text: string): Promise<boolean> {
    return this.#send(job, `cron-${execution.exec_id}`, {
      kind: "cron_result",
      job_id: job.job_id,
      exec_id: execution.exec_id,
      status,
      text,
    });
  }

  /** A paused job is urgent: its message is not held by the quiet hours. */
  async paused(job: Job, ended: Execution): Promise<void> {
    await this.#send(
      job,
      `cron-paused-${ended.exec_id}`,
      {
        kind: "cron_paused",
        job_id: job.job_id,
        text: pausedText(job.name, job.consecutive_failures, languageOf(job.name)),
      },
      true,
    );
  }

  /** Messages for the jobs that were skipped together. */
  skipped(all: readonly Told<SkippedJob>[]): Message<Job>[] {
    return this.#byChannel(all, "cron_skipped", "cron-skipped", skippedText);
  }

  /** Messages for the jobs whose plan came back from a time that a wrong clock had left. */
  plannedAgain(all: readonly Told<MovedJob>[]): Message<Job>[] {
    return this.#byChannel(all, "cron_planned_again", "cron-planned-again", plannedAgainText);
  }

  /** Messages for the jobs that cannot be read. On one day the same jobs are told once. */
  unreadable<To extends Addressee & UnreadableNote>(
    jobs: readonly To[],
    day: string,
  ): Message<To>[] {
    const all = jobs.map((job) => ({ job, key: `${job.job_id}-${day}`, note: job }));
    return this.#byChannel(all, "cron_unreadable", "cron-unreadable", unreadableText);
  }

  /** One message for each channel, however many jobs it is about. */
  #byChannel<Note, To extends Addressee>(
    all: readonly Told<Note, To>[],
    kind: string,
    prefix: string,
    say: (notes: Note[], language: ReturnType<typeof languageOf>) => string,
  ): Message<To>[] {
    const groups = Map.groupBy(all, ({ job }) => job.delivery_channel ?? null);
    return [...groups].flatMap(([channel, group]) => {
      const [first, ...others] = group;
      if (channel === null || first === undefined) return [];
      const language = languageOf(group.map(({ job }) => job.name).join(" "));
      const notes = group.map(({ note }) => note);
      // With the key of one job only, a group that has another job today would count as the message that was sent before.
      const keys = createHash("sha256").update(group.map(({ key }) => key).join("\n"));
      const key = `${prefix}-${keys.digest("hex").slice(0, 32)}`;
      const send = async (): Promise<void> => {
        await this.#send(first.job, key, {
          kind,
          job_ids: group.map(({ job }) => job.job_id),
          text: say(notes, language),
        });
      };
      return [{ jobs: [first.job, ...others.map(({ job }) => job)], send }];
    });
  }

  /**
   * `urgent` messages are sent at once. Any other message that the quiet hours hold is tagged `held`, so that the person's side can
   * tell it apart and put it in the morning briefing.
   */
  async #send(
    job: Addressee,
    key: string,
    payload: Record<string, string | string[]>,
    urgent = false,
  ): Promise<boolean> {
    if (job.delivery_channel == null) return false;
    const now = this.#clock.now().getTime();
    const { quiet_hours, timezone } = job;
    const quietEnd =
      timezone === undefined || urgent ? null : quietUntil(quiet_hours, zoneOf(timezone), now);
    try {
      await this.#call("ledger.outbox_enqueue", {
        target: job.delivery_channel,
        key,
        payload: quietEnd === null ? payload : { ...payload, held: HELD_BY_QUIET_HOURS },
        next_retry_utc: new Date(quietEnd ?? now - LONG_AGO_MS).toISOString(),
      });
    } catch (error) {
      // The scheduler before this one has sent it, perhaps in other words.
      if (codeOf(error) !== "ERR_COMMAND_CONFLICT") throw error;
    }
    return true;
  }
}
