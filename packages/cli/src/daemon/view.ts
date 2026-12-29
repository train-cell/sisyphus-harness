/**
 * What `daemon status` and the page `/settings/away` say of the lasting program (plan §13, point 5): whether it runs and since when, which job ran
 * last and how it ended, which comes next, the channels, the nightly work, and what waits for the person. Everything comes from the records of the
 * kernel and from the state that the program has written, so it is there while no program runs too. Nothing is taken or changed by reading it.
 */
import { join } from "node:path";
import type { SiteDaemon, SiteDaemonJob } from "@harness/bff";
import { standingOf } from "@harness/bff/wire";
import {
  type Call,
  CronError,
  type Language as CronLanguage,
  isOver,
  reasonsFor,
  reasonsToWait,
  statusText,
  type Zone,
  zoneOf,
} from "@harness/cron";
import { isOn, openQuestions } from "@harness/gateways";
import { askedChange, type ContractTypes, type KernelClient } from "@harness/protocol";
import { idOf } from "../history/about.ts";
import { allChanges } from "../history/changes.ts";
import type { Language } from "../history/language.ts";
import { waitsForMemory } from "../team/in-memory.ts";
import { WHATSAPP } from "../work/flags.ts";
import { lastOf, momentOf, nextOf, runPathOf } from "../work/jobs.ts";
import { HOME_LOCK, holderOf } from "./lock.ts";
import { nightStatus } from "./night.ts";
import { readNights } from "./night-record.ts";
import { type DaemonState, readState } from "./state.ts";
import { everyJob } from "./waking-ports.ts";
import { wakingText } from "./waking-words.ts";

type Job = ContractTypes["CronJob"];
type Execution = ContractTypes["CronExecution"];

/** The rows of one job that are looked at for its last run. When none of them had a run, the kernel is asked for the last one that had. */
const ROWS = 10;
/** So long the words of a reminder without a channel are shown, and so many of them. */
const SAID_MS = 86_400_000;
const SAID_SHOWN = 5;
/** So many nights are shown with their steps. */
const NIGHTS_SHOWN = 7;
/** So many questions are named by their code. The count has them all. */
const MOST_NAMED = 20;

export interface ViewSources {
  readonly owner: KernelClient;
  readonly system: KernelClient;
  readonly appHome: string;
}

export async function daemonViewOf(
  { owner, system, appHome }: ViewSources,
  language: Language,
  now: Date = new Date(),
): Promise<SiteDaemon> {
  const [holder, isWhatsAppOn, night, { next, stuck, ...jobs }, reasons, waits] = await Promise.all(
    [
      holderOf(system, HOME_LOCK),
      isOn(system, WHATSAPP),
      nightStatus(system, now),
      jobsOf(owner.call.bind(owner), now.getTime(), language),
      reasonsToWait(system.call.bind(system)),
      waitingOf(owner, system),
    ],
  );
  const running = holder !== null;
  const state = readState(appHome);
  const channel = state?.channels?.whatsapp ?? null;
  // A program that was killed has written nothing since: what it kept does not run any more.
  const isChannelAtWork = running && channel?.running === true;
  return {
    running,
    pid: running ? (state?.pid ?? null) : null,
    since: holder?.since_utc ?? null,
    last_look_at: state?.last_look_at ?? null,
    last_away: state?.last_away ?? null,
    last_error: state?.last_error ?? null,
    scheduler: {
      ...{ on: running, ...jobs },
      // Without the program no job begins at all, and that is said already.
      next:
        next === null
          ? null
          : {
              ...next.job,
              waits_for:
                running && next.moment <= now.getTime()
                  ? await reasonsFor(owner.call.bind(owner), next.whole, reasons, (profile) =>
                      waitsForMemory(appHome, profile),
                    )
                  : [],
            },
    },
    channels: [
      {
        name: "whatsapp",
        on: isWhatsAppOn,
        paired: isWhatsAppOn ? await hasPhone(appHome) : null,
        running: isChannelAtWork,
        pid: isChannelAtWork ? (channel?.pid ?? null) : null,
        last_end: channel?.last_end ?? null,
        next: isChannelAtWork || !running ? null : (channel?.next_at ?? null),
      },
    ],
    nightly: {
      on: night.on,
      last_end: night.last_end,
      next: night.on ? night.next : null,
      failed: night.failed,
      unfinished: night.unfinished,
      hour: night.hour,
      minutes: night.minutes,
      nights: readNights(appHome, NIGHTS_SHOWN),
    },
    waiting: { ...waits, count: waits.count + stuck.length, jobs: stuck },
    woken: wokenOf(state, language),
  };
}

/** What the first screen says of the lasting program: whether it works, the jobs and the next of them, and the channel. */
export interface Lasting {
  readonly isRunning: boolean;
  readonly jobs: number;
  /** The jobs that still begin by themselves: neither paused, nor a one-time job whose moment has passed. */
  readonly on: number;
  readonly next: { readonly name: string; readonly at: string } | null;
  readonly channel: {
    readonly isOn: boolean;
    /** Null: the channel is off, or its plugin is not here. */
    readonly hasPhone: boolean | null;
    readonly isRunning: boolean;
  };
}

/** The short form of the view: few questions to the kernel, and none about the past of a job. */
export async function lastingOf(
  { owner, system, appHome }: ViewSources,
  now: Date = new Date(),
): Promise<Lasting> {
  const [holder, isOnNow, { items }] = await Promise.all([
    holderOf(system, HOME_LOCK),
    isOn(system, WHATSAPP),
    everyJob(owner.call.bind(owner)),
  ]);
  const isRunning = holder !== null;
  const call = owner.call.bind(owner);
  const next = nextAmong(items, now.getTime());
  let on = 0;
  for (const job of items) if (job.enabled && !(await isOver(call, job, now.getTime()))) on += 1;
  return {
    isRunning,
    jobs: items.length,
    on,
    next:
      next === null
        ? null
        : { name: next.job.name, at: momentOf(next.moment, zoneOfJob(next.job)).local },
    channel: {
      isOn: isOnNow,
      hasPhone: isOnNow ? await hasPhone(appHome) : null,
      // A program that was killed has written nothing since, so its file alone says nothing.
      isRunning: isRunning && readState(appHome)?.channels?.whatsapp?.running === true,
    },
  };
}

/** A channel without a phone runs and brings nobody anything, so "on, running" alone would say too much. */
async function hasPhone(appHome: string): Promise<boolean | null> {
  try {
    const { pairedSessionAt, pluginFolder } = await import("@harness/gateways/whatsapp");
    return pairedSessionAt(join(pluginFolder(appHome), "session"));
  } catch {
    // intentionally ignored: the folder of the plugin can be removed, and then there is no channel that could have a phone
    return null;
  }
}

function wokenOf(state: DaemonState | null, language: Language): SiteDaemon["woken"] {
  const woken = state?.woken ?? null;
  if (woken === null) return null;
  const { at, from, is_done, is_sent } = woken;
  return { at, from, is_done, is_sent, text: wakingText(woken, language) };
}

/** Times without a zone are read by nobody, so a job whose zone is not known here has its moments in UTC. */
function zoneOfJob(job: Job): Zone {
  try {
    return zoneOf(job.timezone);
  } catch (error) {
    if (!(error instanceof CronError)) throw error;
    return zoneOf("UTC");
  }
}

interface Next {
  readonly job: SiteDaemonJob;
  readonly whole: Job;
  readonly moment: number;
}

interface Jobs extends Omit<SiteDaemon["scheduler"], "on" | "next"> {
  readonly next: Next | null;
  /** Paused by their failures, and nobody but the person lets them run again. */
  readonly stuck: SiteDaemon["waiting"]["jobs"];
}

async function jobsOf(call: Call, now: number, language: CronLanguage): Promise<Jobs> {
  const { items, unreadable } = await everyJob(call);
  const at_work: SiteDaemonJob[] = [];
  let last: { readonly job: Job; readonly execution: Execution } | null = null;
  const said: SiteDaemon["scheduler"]["said"][number][] = [];
  for (const job of items) {
    const rows = await call("cron.history", { job_id: job.job_id, limit: ROWS });
    if ((job.delivery_channel ?? null) === null) said.push(...(await saidOf(call, job, rows, now)));
    const working = rows.find(({ status }) => status === "running");
    if (working !== undefined) at_work.push(about(job, Date.parse(working.started_utc)));
    const ended = await lastOf(
      call,
      job,
      rows.filter(({ status }) => status !== "running"),
    );
    if (ended !== null && endOf(ended) > (last === null ? "" : endOf(last.execution)))
      last = { job, execution: ended };
  }
  const next = nextAmong(items, now);
  const stuck: Jobs["stuck"][number][] = [];
  for (const job of items)
    if (job.paused?.by === "failures" && !(await isOver(call, job, now)))
      stuck.push({ job_id: job.job_id, name: job.name });
  return {
    jobs: items.length,
    unreadable,
    stuck,
    at_work,
    last: last === null ? null : await lastJob(call, last.job, last.execution, language),
    next:
      next === null
        ? null
        : { job: about(next.job, next.moment), whole: next.job, moment: next.moment },
    said: said.sort((a, b) => b.at.utc.localeCompare(a.at.utc)).slice(0, SAID_SHOWN),
  };
}

/** The words of the reminders of the last day. What a run has answered stands on the page of the run. */
async function saidOf(call: Call, job: Job, rows: readonly Execution[], now: number) {
  const said: SiteDaemon["scheduler"]["said"][number][] = [];
  for (const row of rows) {
    const { text } = row.summary as { text?: unknown };
    const ended = Date.parse(endOf(row));
    if (row.status !== "succeeded" || typeof text !== "string" || now - ended > SAID_MS) continue;
    if ((await runPathOf(call, row)) === null) said.push({ ...about(job, ended), text });
  }
  return said;
}

const endOf = ({ finished_utc, started_utc }: Execution): string => finished_utc ?? started_utc;

const about = (job: Job, moment: number): SiteDaemonJob => ({
  job_id: job.job_id,
  name: job.name,
  at: momentOf(moment, zoneOfJob(job)),
});

const lastJob = async (call: Call, job: Job, execution: Execution, language: CronLanguage) => ({
  ...about(job, Date.parse(endOf(execution))),
  status: execution.status,
  status_text: statusText(execution.status, language),
  ended_utc: execution.finished_utc ?? null,
  run_path: await runPathOf(call, execution),
});

/** The job that begins first, and when. */
function nextAmong(
  items: readonly Job[],
  now: number,
): { readonly job: Job; readonly moment: number } | null {
  let next: { readonly job: Job; readonly moment: number } | null = null;
  for (const job of items) {
    const moment = job.enabled ? momentAfter(job, now) : null;
    if (moment !== null && moment < (next?.moment ?? Number.POSITIVE_INFINITY))
      next = { job, moment };
  }
  return next;
}

/** When the job begins next: now, when a run was asked for or a moment is due; else the first moment that is not in its quiet hours. */
function momentAfter(job: Job, now: number): number | null {
  const due = job.next_run_utc === null ? null : Date.parse(job.next_run_utc);
  if (job.asked_utc !== null && job.asked_utc !== undefined) return now;
  if (due !== null && due <= now) return due;
  try {
    return nextOf(job, zoneOf(job.timezone), now)[0] ?? null;
  } catch (error) {
    // Its schedule cannot be read on this computer, so it does not begin here.
    if (!(error instanceof CronError)) throw error;
    return null;
  }
}

/** A change of the harness has a question of its own too, once a channel has asked it. It is counted once, as a change. */
async function waitingOf(
  owner: KernelClient,
  system: KernelClient,
): Promise<Omit<SiteDaemon["waiting"], "jobs">> {
  const [{ questions }, unsure] = await Promise.all([
    owner.call("trust.approval_list", {}),
    openQuestions(system),
  ]);
  const changes = new Set<string>();
  for await (const one of allChanges(owner))
    if (standingOf(one) === "awaiting_approval") changes.add(idOf(one));
  const mine = questions.filter(({ approval }) => {
    const change = askedChange(approval);
    return change === null || !changes.has(change);
  });
  return {
    count: mine.length + changes.size + unsure.length,
    questions: mine.slice(0, MOST_NAMED).map(({ approval, short_code }) => ({
      code: short_code,
      summary: approval.summary,
      expires_at_utc: approval.expires_at_utc,
      run_id: approval.run_id ?? null,
    })),
    changes: [...changes],
    deliveries: unsure.length,
  };
}
