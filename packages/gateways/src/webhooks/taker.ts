/**
 * What becomes of a webhook (plan H9, §13 "event triggers"): the jobs of the calendar that wait for the event of its hook run once. The job
 * is one that the owner has made, with the rights that the owner gave it. The words of the message start nothing, change nothing and are not
 * given to the job. They stay in the row, for a person who wants to know what came.
 */
import type { Clock, CronService } from "@harness/cron";
import type { KernelClient } from "@harness/protocol";
import type { Trouble } from "../core/listen.ts";
import { closeRow, dueRows } from "../core/outbox.ts";
import { type HookConfig, roomOf } from "./config.ts";

export interface TakerOptions {
  readonly kernel: KernelClient;
  readonly calendar: Pick<CronService, "emit">;
  /** The time of the rooms: a row whose time of next attempt has not come waits. */
  readonly clock: Clock;
  readonly hooks: ReadonlyMap<string, HookConfig>;
  readonly note: (trouble: Trouble) => void;
  /** A test passes a hook that may end the process at a named point. Production passes nothing. */
  readonly at?: (point: string) => void;
}

/** Takes what waits in the rooms of the hooks, also from before a stop. The number of jobs that were started is the answer. */
export async function takeWebhooks(options: TakerOptions): Promise<number> {
  const { kernel, calendar, hooks, note } = options;
  let started = 0;
  for (const hook of hooks.values()) {
    for (const row of await dueRows(kernel, roomOf(hook.name), options.clock)) {
      try {
        // The row names this one message, so after a stop here the same jobs are not started again.
        const jobs = await calendar.emit(hook.event, row.outbox_id);
        started += jobs.length;
        options.at?.("webhook.take.after-start");
        if (jobs.length === 0)
          note({
            what: "no_job",
            code: "ERR_WEBHOOK_NO_JOB",
            detail: `${hook.name}: no job of the calendar waits for ${hook.event}`,
          });
        await closeRow(kernel, row.outbox_id);
      } catch (error) {
        // The row stays and is taken up by the next look. The other hooks have nothing to do with it.
        const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_CRON";
        const detail = error instanceof Error ? error.message : String(error);
        note({ what: "event_failed", code, detail: `${hook.name}: ${detail}` });
        break;
      }
    }
  }
  return started;
}
