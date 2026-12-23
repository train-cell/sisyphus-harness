/**
 * What the scheduler tells people about jobs. Every message goes into the durable outbox of the kernel, once for its key, so a scheduler
 * that starts again sends nothing twice. The quiet hours of a job hold its messages back until they end.
 */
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
} from "./say.ts";
import { quietUntil } from "./schedule/quiet.ts";
import { zoneOf } from "./schedule/zone.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** A message about one job of a group that is told together. `key` makes it one message however often it is sent. */
export interface Told<Note> {
  readonly job: Job;
  readonly key: string;
  readonly note: Note;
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

  async paused(job: Job, ended: Execution): Promise<void> {
    await this.#send(job, `cron-paused-${ended.exec_id}`, {
      kind: "cron_paused",
      job_id: job.job_id,
      text: pausedText(job.name, job.consecutive_failures, languageOf(job.name)),
    });
  }

  /** Messages for the jobs that were skipped together. Each is one step, so that the trouble of a channel stays its own. */
  skipped(all: readonly Told<SkippedJob>[]): { job: Job; send: () => Promise<void> }[] {
    return this.#byChannel(all, "cron_skipped", "cron-skipped", skippedText);
  }

  /** Messages for the jobs whose plan came back from a time that a wrong clock had left. */
  plannedAgain(all: readonly Told<MovedJob>[]): { job: Job; send: () => Promise<void> }[] {
    return this.#byChannel(all, "cron_planned_again", "cron-planned-again", plannedAgainText);
  }

  /** One message for each channel, however many jobs it is about. */
  #byChannel<Note>(
    all: readonly Told<Note>[],
    kind: string,
    prefix: string,
    say: (notes: Note[], language: ReturnType<typeof languageOf>) => string,
  ): { job: Job; send: () => Promise<void> }[] {
    const groups = Map.groupBy(all, ({ job }) => job.delivery_channel ?? null);
    return [...groups].flatMap(([channel, group]) => {
      const [first] = group;
      if (channel === null || first === undefined) return [];
      const language = languageOf(group.map(({ job }) => job.name).join(" "));
      const notes = group.map(({ note }) => note);
      const send = async (): Promise<void> => {
        await this.#send(first.job, `${prefix}-${first.key}`, {
          kind,
          job_ids: group.map(({ job }) => job.job_id),
          text: say(notes, language),
        });
      };
      return [{ job: first.job, send }];
    });
  }

  async #send(job: Job, key: string, payload: Record<string, string | string[]>): Promise<boolean> {
    if (job.delivery_channel == null) return false;
    const now = this.#clock.now().getTime();
    const quietEnd = quietUntil(job.quiet_hours ?? null, zoneOf(job.timezone), now);
    try {
      await this.#call("ledger.outbox_enqueue", {
        target: job.delivery_channel,
        key,
        payload,
        next_retry_utc: new Date(quietEnd ?? now).toISOString(),
      });
    } catch (error) {
      // The scheduler before this one has sent it, perhaps in other words.
      if (codeOf(error) !== "ERR_COMMAND_CONFLICT") throw error;
    }
    return true;
  }
}
