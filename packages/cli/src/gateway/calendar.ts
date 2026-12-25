/** Takes what webhooks have left and asks the calendar for the jobs that wait for it, one look after the other. */
import { CronService, SystemClock } from "@harness/cron";
import { type Trouble, takeWebhooks } from "@harness/gateways";
import type { KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { writeLiveBlueprints } from "../parts/live-blueprints.ts";
import type { Hooks } from "./hooks-file.ts";

/** What a stop or a kernel that was away has left is found without a new message. */
const LOOK_EVERY_MS = 30_000;

export interface HookTaker {
  /** Something has arrived. */
  wake(): void;
  /** Ends after the look that is running. */
  stop(): Promise<void>;
}

/**
 * The calendar of the gateway: the cron service that takes the jobs that wait, with the offers of the cron blueprints that the store has live.
 * The blueprints are copied at each call, so an offer that the owner puts away or makes live is the right one at the next look.
 */
export async function calendarOf(system: KernelClient, appHome: string): Promise<CronService> {
  const offersFolders = await writeLiveBlueprints(system, appHome);
  return new CronService({
    call: system.call.bind(system),
    clock: new SystemClock(),
    offersFolders,
  });
}

export function startTaker(
  kernel: KernelClient,
  appHome: string,
  hooks: () => Promise<Hooks>,
  note: (trouble: Trouble) => void,
): HookTaker {
  let isStopped = false;
  let isWanted = false;
  let work: Promise<void> | null = null;
  const look = async () => {
    while (isWanted && !isStopped) {
      isWanted = false;
      try {
        const calendar = await calendarOf(kernel, appHome);
        await takeWebhooks({ kernel, calendar, hooks: await hooks(), note });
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
