/**
 * Jobs that cannot be read (guide, "When a job cannot be read"). A damaged file or another version can leave such a row. It is trouble of
 * that job only: the others go on, and it is named in every list until somebody pauses or repairs it.
 */
import type { ContractTypes, MethodResults } from "@harness/protocol";
import type { Clock } from "./clock.ts";
import { CronError } from "./errors.ts";
import type { Call } from "./kernel.ts";
import { parseExpression } from "./schedule/expression.ts";
import { zoneOf } from "./schedule/zone.ts";
import type { Messages } from "./tell.ts";

type Job = ContractTypes["CronJob"];
type Page = MethodResults["cron.list"];
export type UnreadableJob = Page["unreadable"][number];

const PAGE = 200;

/** What this program cannot use of a job that the kernel can read: no clock has its zone, or none ever shows its time. */
function problemOf({ timezone, trigger }: Job): string | null {
  try {
    zoneOf(timezone);
    if (trigger.kind === "cron_expression") parseExpression(trigger.expression);
    return null;
  } catch (error) {
    if (!(error instanceof CronError)) throw error;
    return `${error.path}: ${error.message}`;
  }
}

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);

/** Every job of the kernel, in one of two lists, by name. */
export async function readJobs(call: Call): Promise<{ jobs: Job[]; unreadable: UnreadableJob[] }> {
  const jobs: Job[] = [];
  const unreadable: UnreadableJob[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await call("cron.list", { limit: PAGE, cursor });
    unreadable.push(...page.unreadable);
    for (const job of page.items) {
      const problem = problemOf(job);
      if (problem === null) jobs.push(job);
      else {
        const { job_id, name, enabled, delivery_channel = null } = job;
        unreadable.push({ job_id, name, enabled, delivery_channel, problem });
      }
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { jobs: jobs.sort(byName), unreadable: unreadable.sort(byName) };
}

export interface UnreadableWatchOptions {
  readonly clock: Clock;
  readonly messages: Messages;
  readonly guarded: (act: () => Promise<void>) => Promise<void>;
  readonly onFound: (job: UnreadableJob) => void;
}

/** Says once about each job that it cannot be read, and tells whoever gets its results: once a day at most, however often this starts. */
export class UnreadableWatch {
  readonly #options: UnreadableWatchOptions;
  readonly #found = new Map<string, string>();
  readonly #told = new Set<string>();

  constructor(options: UnreadableWatchOptions) {
    this.#options = options;
  }

  async check(unreadable: readonly UnreadableJob[]): Promise<void> {
    const { clock, guarded, messages, onFound } = this.#options;
    const now = new Set(unreadable.map(({ job_id }) => job_id));
    for (const id of this.#found.keys()) {
      if (now.has(id)) continue;
      this.#found.delete(id);
      this.#told.delete(id);
    }
    for (const job of unreadable) {
      if (this.#found.get(job.job_id) === job.problem) continue;
      this.#found.set(job.job_id, job.problem);
      onFound(job);
    }
    // A paused job is one that somebody has seen.
    const untold = unreadable.filter(({ enabled, job_id }) => enabled && !this.#told.has(job_id));
    const day = clock.now().toISOString().slice(0, 10);
    for (const { jobs, send } of messages.unreadable(untold, day)) {
      await guarded(async () => {
        await send();
        for (const { job_id } of jobs) this.#told.add(job_id);
      });
    }
  }
}
