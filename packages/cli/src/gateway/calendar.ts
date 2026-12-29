/** Takes what webhooks have left and asks the calendar for the jobs that wait for it, one look after the other. */
import { CronService, SystemClock } from "@harness/cron";
import { type Trouble, takeWebhooks } from "@harness/gateways";
import type { KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { isOwnPart, writeLiveBlueprints } from "../parts/live-blueprints.ts";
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
 * The calendar for whoever lists it: the jobs, and the offers of the cron blueprints that the store has live. The blueprints are copied at each
 * call, so an offer that the owner puts away or makes live is the right one at the next look.
 */
export const calendarOf = async (system: KernelClient, appHome: string): Promise<CronService> =>
  serviceOf(system, await writeLiveBlueprints(system, appHome));

const serviceOf = (kernel: KernelClient, offersFolders: string[]): CronService =>
  new CronService({
    ...{ call: kernel.call.bind(kernel), clock: new SystemClock(), offersFolders },
    isOwnPart: (artifact_id) => isOwnPart(kernel, artifact_id),
  });

export function startTaker(
  kernel: KernelClient,
  hooks: () => Promise<Hooks>,
  note: (trouble: Trouble) => void,
): HookTaker {
  // An event only makes jobs due. It needs no offer, so nothing of the store is copied for it.
  const calendar = serviceOf(kernel, []);
  let isStopped = false;
  let isWanted = false;
  let work: Promise<void> | null = null;
  const look = async () => {
    while (isWanted && !isStopped) {
      isWanted = false;
      try {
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
