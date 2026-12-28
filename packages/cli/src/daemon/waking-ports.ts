/**
 * What the recovery after a sleep reads from the kernel and what it writes there (see `waking.ts`): the moments of jobs that were missed, the questions
 * that wait for the person, and the message to the channel that is on. Everything is read from the record of the kernel, so a program that starts in
 * the middle of a recovery finds the same as the one before it.
 */
import { createHash } from "node:crypto";
import { type Call, CronError, localText, zoneOf } from "@harness/cron";
import { isOn } from "@harness/gateways";
import { type ContractTypes, KernelError, type MethodResults } from "@harness/protocol";
import { WHATSAPP } from "../work/flags.ts";
import { ALERTS } from "../work/job-wish.ts";
import type { MissedJob, OpenAsk } from "./waking.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

const PAGE = 100;
/** The rows of one job that are looked at. After a sleep it has one row for all skipped moments, and one for each run that catches up. */
const ROWS = 50;
/** A moment that was skipped, and a run that began. A run with a count of missed moments stands for them. */
const SKIPPED: ReadonlySet<string> = new Set(["skipped_missed", "skipped_pressure"]);
const BEGAN: ReadonlySet<string> = new Set(["running", "succeeded", "failed", "cancelled"]);

/** Every job, and how many there are that nobody can read. */
export async function everyJob(call: Call): Promise<{ items: Job[]; unreadable: number }> {
  const items: Job[] = [];
  let unreadable = 0;
  let cursor: string | null = null;
  do {
    const page: MethodResults["cron.list"] = await call("cron.list", { limit: PAGE, cursor });
    items.push(...page.items);
    unreadable += page.unreadable.length;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { items, unreadable };
}

/**
 * The jobs of which moments were decided as missed at `since` or later, without the rows of `told`. A moment in the quiet hours of its job was not
 * missed: it would not have run. A job that is in its quiet hours now is not named either: it decides when they end, and says it itself.
 */
export async function missedSince(
  call: Call,
  since: string,
  told: ReadonlySet<string>,
): Promise<MissedJob[]> {
  const found: MissedJob[] = [];
  for (const job of (await everyJob(call)).items) {
    const rows = await call("cron.history", { job_id: job.job_id, limit: ROWS });
    const fresh = rows.filter(
      ({ exec_id, started_utc }) =>
        !told.has(exec_id) && Date.parse(started_utc) >= Date.parse(since),
    );
    const about = { name: job.name, next: nextOf(job) };
    for (const combined of [false, true]) {
      const these = fresh.filter(({ status }) => (combined ? BEGAN : SKIPPED).has(status));
      const missed = countOf(these);
      if (missed > 0)
        found.push({ ...about, missed, combined, rows: these.map(({ exec_id }) => exec_id) });
    }
  }
  return found;
}

const countOf = (rows: readonly Execution[]): number =>
  rows.reduce((sum, { summary, status }) => {
    const { missed } = summary as { missed?: unknown };
    return sum + (typeof missed === "number" ? missed : SKIPPED.has(status) ? 1 : 0);
  }, 0);

/** The next moment on the clock of the job. */
function nextOf(job: Job): string | null {
  try {
    if (job.next_run_utc === null) return null;
    return localText(Date.parse(job.next_run_utc), zoneOf(job.timezone));
  } catch (error) {
    // Its zone is not known on this computer. What was missed is told all the same.
    if (!(error instanceof CronError)) throw error;
    return null;
  }
}

/** The questions of the runs that wait for the person now. The kernel leaves out those whose time is over. */
export async function openAsks(call: Call): Promise<OpenAsk[]> {
  const { questions } = await call("trust.approval_list", {});
  return questions.map(({ approval }) => ({
    approval_id: approval.approval_id,
    run_id: approval.run_id ?? null,
    summary: approval.summary,
    expires_at_utc: approval.expires_at_utc,
  }));
}

/**
 * Those of these questions that expired. One that is still open has not, and one that was answered after the last look before the sleep has not:
 * its run knows the answer. A question of no run is believed to have expired, because nothing says anything else.
 */
export async function expiredOf(call: Call, asks: readonly OpenAsk[]): Promise<OpenAsk[]> {
  const settled = new Set((await openAsks(call)).map(({ approval_id }) => approval_id));
  for (const run_id of new Set(asks.map((ask) => ask.run_id))) {
    if (run_id === null) continue;
    const { approvals } = await call("run.review", { run_id });
    for (const { approval_id, status } of approvals.answers)
      if (status !== "expired") settled.add(approval_id);
  }
  return asks.filter(({ approval_id }) => !settled.has(approval_id));
}

/**
 * Leaves a message of the lasting program for the person with the channel that is on. False when none is. The same words about the same thing go once.
 * `for_owner`: it names questions of the person, so the channel gives it to the chat of the owner and to no other number that gets the alerts.
 */
export async function tellPerson(
  call: Call,
  message: {
    readonly kind: "wake_summary" | "away_ended" | "night_summary";
    readonly about: string;
    readonly text: string;
    /** Nobody is woken up for it: it goes out at this time or later. */
    readonly at?: Date;
  },
): Promise<boolean> {
  if (!(await isOn({ call }, WHATSAPP))) return false;
  const { kind, about, text, at = new Date() } = message;
  const digest = createHash("sha256").update(`${kind}\n${about}\n${text}`).digest("hex");
  try {
    await call("ledger.outbox_enqueue", {
      target: ALERTS,
      key: `${kind}-${digest.slice(0, 32)}`,
      payload: { kind, text, for_owner: true },
      next_retry_utc: at.toISOString(),
    });
  } catch (error) {
    // The same message is there, with another time.
    if (!(error instanceof KernelError && error.code === "ERR_COMMAND_CONFLICT")) throw error;
  }
  return true;
}
