/** Takes what webhooks have left and asks the calendar for the jobs that wait for it, one look after the other. */
import { CronService, SystemClock } from "@harness/cron";
import { type Trouble, takeWebhooks } from "@harness/gateways";
import type { KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import type { Hooks } from "./hooks-file.ts";

/** What a stop or a kernel that was away has left is found without a new message. */
const LOOK_EVERY_MS = 30_000;

export interface HookTaker {
  /** Something has arrived. */
  wake(): void;
  /** Ends after the look that is running. */
  stop(): Promise<void>;
}

export function startTaker(
  kernel: KernelClient,
  hooks: () => Promise<Hooks>,
  note: (trouble: Trouble) => void,
): HookTaker {
  const calendar = new CronService({ call: kernel.call.bind(kernel), clock: new SystemClock() });
  let isStopped = false;
  let isWanted = false;
  let work: Promise<void> | null = null;
  const look = async () => {
    while (isWanted && !isStopped) {
      isWanted = false;
      try {
        await takeWebhooks({
          kernel,
          calendar,
          clock: new SystemClock(),
          hooks: await hooks(),
          note,
        });
      } catch (error) {
        // The rows stay where they are, and the next look finds them.
        note({ what: "event_failed", code: "ERR_WEBHOOK_LOOK", detail: messageOf(error) });
      }
    }
    work = null;
  };
  const wake = () => {
    isWanted = true;
    work ??= look();
  };
  const timer = setInterval(wake, LOOK_EVERY_MS).unref();
  wake();
  return {
    wake,
    stop: async () => {
      isStopped = true;
      clearInterval(timer);
      await work;
    },
  };
}
