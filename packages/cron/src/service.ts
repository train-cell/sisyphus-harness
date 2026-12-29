/**
 * Jobs as people deal with them: a proposal that shows its next moments, a yes, a pause, a run now, and the history. The kernel keeps
 * the jobs and decides who may change them; the scheduler starts them.
 */
import { createHash } from "node:crypto";
import { type ApprovalQuestion, BRAND, type ContractTypes } from "@harness/protocol";
import {
  blueprintText,
  type JobBlueprint,
  type OfferedTask,
  parseJobBlueprint,
  type TaskBlueprint,
} from "./blueprint.ts";
import type { Clock } from "./clock.ts";
import { CronError } from "./errors.ts";
import { CRON_PROJECT, readBlueprint } from "./execution.ts";
import type { Call } from "./kernel.ts";
import { type IsOwnPart, isOfferedTask, type Offer, readOffers } from "./offers.ts";
import { noteText } from "./propose/explain.ts";
import { readWhen } from "./propose/read.ts";
import { scheduleText } from "./propose/schedule-text.ts";
import { rightsOf } from "./rights.ts";
import { type Language, languageOf, offerNotes, offerText, stateText, statusText } from "./say.ts";
import { parseExpression } from "./schedule/expression.ts";
import { momentsAfter, nextMoment, type Trigger } from "./schedule/moments.ts";
import { checkQuietHours, type QuietHours, quietUntil } from "./schedule/quiet.ts";
import { localText, type Zone, zoneOf } from "./schedule/zone.ts";
import { isOver, restOf } from "./standing.ts";
import { readJobs } from "./unreadable.ts";

type Job = ContractTypes["CronJob"];

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 40);

/** What a worker of a job has in its environment (`cleanEnvironment`). */
const JOB_ORIGIN = "cron_run";
const SHOWN = 3;
const LONGEST_NAME = 64;
const YEAR_MS = 366 * 86_400_000;
/** So many moments hold every time of a day at least once. */
const ENOUGH_MOMENTS = 1_500;

export interface JobWish {
  readonly name: string;
  /** When, in words. Either this or `trigger`. */
  readonly text?: string;
  readonly trigger?: Trigger;
  readonly timezone: string;
  readonly does: JobBlueprint;
  readonly quiet_hours?: QuietHours | null;
  readonly missed_run_policy?: ContractTypes["MissedRunPolicy"];
  readonly delivery_channel?: string | null;
  /** What its runs may do at most. Without them: what `does` needs (`rightsOf`). */
  readonly permissions?: Job["permissions"];
}

/** Everything that a person sees before the yes. Nothing is saved yet. */
export interface Proposal {
  readonly job: {
    readonly name: string;
    readonly trigger: Trigger;
    readonly timezone: string;
    readonly does: JobBlueprint;
    readonly quiet_hours: QuietHours | null;
    readonly missed_run_policy: ContractTypes["MissedRunPolicy"];
    readonly delivery_channel: string | null;
    readonly permissions: Job["permissions"];
  };
  /** The schedule as a sentence. */
  readonly schedule: string;
  /** The next moments at which it runs, on the clock of its time zone. */
  readonly next: readonly string[];
  readonly next_utc: readonly string[];
  /** What was guessed or left out. */
  readonly notes: readonly string[];
}

export interface JobLine {
  readonly job_id: string;
  readonly name: string;
  /** null: the stored job cannot be read, and `problem` names the place. A person can pause it. */
  readonly job: Job | null;
  readonly schedule: string | null;
  readonly state: string;
  readonly next: string | null;
  /** A one-time job whose moment has passed, with no run at work: nothing starts it by itself, and it cannot be resumed. */
  readonly is_over: boolean;
  /** What a person should know about it, for example what an offer is. */
  readonly notes: readonly string[];
  readonly problem: string | null;
}

export interface HistoryLine {
  readonly execution: ContractTypes["CronExecution"];
  readonly at: string;
  readonly status: string;
  readonly text: string | null;
}

export interface ServiceOptions {
  readonly call: Call;
  readonly clock: Clock;
  /** Where this program was started from. A job never makes, changes or starts jobs. */
  readonly origin?: string;
  /** After every change, for example to wake the scheduler. */
  readonly onChange?: () => void;
  /** The version folders where the cron blueprints that the store has live are copied (offers.ts). list() offers them, and registers none. */
  readonly offersFolders?: readonly string[];
  /** Whether this harness has made a part itself. Without it nobody knows, and no offer counts that says what its person asks for again and again. */
  readonly isOwnPart?: IsOwnPart;
}

/** An offer is named `offer:<part>`. It is a blueprint that the store has live, and it is not a job: nothing can pause, resume or run it. */
function refuseOffer(jobId: string): void {
  if (!jobId.startsWith("offer:")) return;
  throw new CronError(
    "ERR_CRON_OFFER",
    "this is an offer of a blueprint, not a job: it has no schedule of its own. Make a job of it with a schedule of your own first",
    "/job_id",
  );
}

export class CronService {
  readonly #call: Call;
  readonly #clock: Clock;
  readonly #isJob: boolean;
  readonly #onChange: () => void;
  readonly #offersFolders: readonly string[];
  readonly #isOwnPart: IsOwnPart;

  constructor(options: ServiceOptions) {
    this.#call = options.call;
    this.#clock = options.clock;
    this.#isJob = (options.origin ?? process.env.HARNESS_ORIGIN) === JOB_ORIGIN;
    this.#onChange = options.onChange ?? (() => undefined);
    this.#offersFolders = options.offersFolders ?? [];
    this.#isOwnPart = options.isOwnPart ?? (async () => false);
  }

  propose(wish: JobWish): Proposal {
    return proposalOf(wish, this.#clock.now().getTime());
  }

  /**
   * The yes of a person to what `propose` showed. When its first moment is not the next one any more, it has to be shown again.
   * `commandId` makes a second save of the same yes give back the job of the first one: the kernel repeats a command that has its ID.
   * `origin` says whether the person has thought of the job or has taken an offer of the harness.
   */
  async save(
    proposal: Proposal,
    commandId?: string,
    origin: ContractTypes["CronOriginKind"] = "human",
  ): Promise<Job> {
    this.#refuseJobs();
    let again: Proposal | undefined;
    try {
      again = this.propose(proposal.job);
    } catch (error) {
      // A timer whose moment has gone by since the person saw it.
      if (!(error instanceof CronError && error.code === "ERR_CRON_NEVER")) throw error;
    }
    if (again === undefined || again.next_utc.join() !== proposal.next_utc.join()) {
      throw new CronError(
        "ERR_CRON_PROPOSAL_OLD",
        "the next moments of this job are not those that were shown; look at them again",
        "/next_utc",
      );
    }
    const job = await this.#call("cron.register", {
      ...(await this.#stored(again, commandId)),
      origin_kind: origin,
      ...(commandId === undefined ? {} : { command_id: commandId }),
    });
    this.#onChange();
    return job;
  }

  /**
   * A run wants this job. The kernel asks the person and registers nothing, and it refuses a job that may do more than the run. The answer is
   * the question, which stays open when the run has ended.
   */
  async ask(
    proposal: Proposal,
    run: { readonly run_id: string; readonly lease_epoch: number },
  ): Promise<ApprovalQuestion> {
    this.#refuseJobs();
    if (proposal.job.does.kind === "person_command")
      throw new CronError(
        "ERR_CRON_COMMAND",
        "only a person at the terminal makes a job that runs a command by itself",
        "/does/kind",
      );
    const { run_id, lease_epoch } = run;
    const job = await this.#stored(proposal);
    return this.#call("cron.propose", { run_id, lease_epoch, job });
  }

  /**
   * Every job, by name. One that cannot be read is in the list too. `spoken` is the language of whoever reads it. Without it each job speaks
   * the language of its own name.
   */
  async list(spoken?: Language): Promise<JobLine[]> {
    const { jobs, unreadable } = await readJobs(this.#call);
    const now = this.#clock.now().getTime();
    const lines: JobLine[] = [];
    for (const job of jobs) {
      const zone = zoneOf(job.timezone);
      const language = spoken ?? languageOf(job.name);
      const isPlanned = job.enabled && job.next_run_utc !== null;
      const is_over = await isOver(this.#call, job, now);
      const { paused, over } = restOf(job, is_over, zone, language);
      lines.push({
        job_id: job.job_id,
        name: job.name,
        job,
        schedule: scheduleText(job.trigger, zone, language),
        state: stateText(job.enabled, true, language, is_over),
        next: isPlanned ? localText(Date.parse(job.next_run_utc ?? ""), zone) : null,
        is_over,
        notes: [paused, over].filter((note) => note !== null),
        problem: null,
      });
    }
    const others = unreadable.map(({ job_id, name, enabled, problem }): JobLine => {
      const state = stateText(enabled, false, spoken ?? languageOf(name));
      const none = { job: null, schedule: null, next: null, is_over: false, notes: [] };
      return { job_id, name, state, ...none, problem };
    });
    // An offer is named by its part, and its job_id says that it is not a job yet: it can be neither paused nor run.
    const taken = await this.#taken(jobs);
    const offered = (await this.#offers())
      .filter(({ blueprint }) => blueprint?.kind !== "task" || !taken.has(workOf(blueprint)))
      .map((offer) => lineOf(offer, spoken));
    return [...lines, ...others, ...offered].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The work of the jobs that came of an offer. Such an offer has had its answer, so it is not listed a second time. */
  async #taken(jobs: readonly Job[]): Promise<ReadonlySet<string>> {
    const grown = jobs.filter(({ origin_kind }) => origin_kind === "grown_blueprint");
    const found = await Promise.all(
      // intentionally ignored: a job that cannot be read hides no offer, and the list says of the job what is wrong
      grown.map((job) => readBlueprint(this.#call, job.blueprint_sha256).catch(() => null)),
    );
    return new Set(found.flatMap((does) => (does?.kind === "task" ? [workOf(does)] : [])));
  }

  #offers(): Promise<Offer[]> {
    return readOffers(this.#offersFolders, this.#isOwnPart);
  }

  /** The offers that bring their own schedule, by the names of their parts. */
  async offeredTasks(): Promise<ReadonlyMap<string, OfferedTask>> {
    return new Map(
      (await this.#offers()).flatMap(({ artifact_id, blueprint }) =>
        blueprint !== null && isOfferedTask(blueprint) ? [[artifact_id, blueprint] as const] : [],
      ),
    );
  }

  /** The answer is null for a job that is paused now and cannot be read. */
  async pause(jobId: string): Promise<Job | null> {
    this.#refuseJobs();
    refuseOffer(jobId);
    const job = await this.#call("cron.pause", { job_id: jobId });
    this.#onChange();
    return job;
  }

  /** Goes on from now. What came during the pause was not missed, because the person did not want it. */
  async resume(jobId: string): Promise<Job> {
    this.#refuseJobs();
    refuseOffer(jobId);
    const job = await this.#job(jobId);
    const next = this.#nextOf(job.trigger, job.timezone);
    // A run that somebody asked for still waits in such a timer, and it begins with the resume.
    if (next === null && job.trigger.kind === "once" && job.asked_utc === undefined) {
      throw new CronError(
        "ERR_CRON_NEVER",
        "the time of this timer has passed; make a new one",
        "/trigger/at_utc",
      );
    }
    const resumed = await this.#call("cron.resume", {
      job_id: jobId,
      ...(next === null ? {} : { next_run_utc: next }),
    });
    this.#onChange();
    return resumed;
  }

  /**
   * One run as soon as the job is free and there is room, in quiet hours too. The schedule stays as it is. The kernel keeps the request
   * until a run begins, and asking again before that is the same request.
   */
  async runNow(jobId: string): Promise<Job> {
    refuseOffer(jobId);
    this.#refuseJobs();
    // The kernel does not know every reason why a job could never run, and its yes would then be empty.
    await this.#job(jobId);
    const job = await this.#call("cron.trigger_now", { job_id: jobId });
    this.#onChange();
    return job;
  }

  /**
   * Something happened, for example a project was opened. Every active job that waits for it runs once. With `key`, the name of this one
   * happening, telling it again starts nothing again, also when a run of the first time is over already.
   */
  async emit(event: string, key?: string): Promise<string[]> {
    this.#refuseJobs();
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(event) || event.endsWith("\n")) {
      throw new CronError(
        "ERR_CRON_EVENT",
        "the name of an event has small letters, digits and _, such as project_opened",
      );
    }
    const waiting = await this.startedBy(event);
    for (const { job_id } of waiting) {
      const once = key === undefined ? {} : { command_id: `event-${digest(`${key} ${job_id}`)}` };
      await this.#call("cron.trigger_now", { job_id, event, ...once });
    }
    if (waiting.length > 0) this.#onChange();
    return waiting.map((job) => job.job_id);
  }

  /** The active jobs that wait for this event. */
  async startedBy(event: string): Promise<Job[]> {
    const { jobs } = await readJobs(this.#call);
    return jobs.filter(
      ({ enabled, trigger }) => enabled && trigger.kind === "event" && trigger.event === event,
    );
  }

  /** Newest first. The times of a job that cannot be read are in UTC. */
  async history(jobId: string, limit = 50): Promise<HistoryLine[]> {
    const { job, name } = await this.#find(jobId);
    const zone = zoneOf(job?.timezone ?? "UTC");
    const language = languageOf(name);
    const rows = await this.#call("cron.history", { job_id: jobId, limit });
    return rows.map((execution) => {
      const { text } = execution.summary as { text?: unknown };
      return {
        execution,
        at: localText(Date.parse(execution.scheduled_utc), zone),
        status: statusText(execution.status, language),
        text: typeof text === "string" ? text : null,
      };
    });
  }

  /** The job as the kernel takes it. What it does is kept first, because the row names it by its digest. */
  async #stored({ job }: Proposal, commandId?: string) {
    const { does, trigger, timezone, ...rest } = job;
    const blueprint = await this.#call("store.put_blob", {
      project_id: CRON_PROJECT,
      retention_class: "permanent",
      data_hex: Buffer.from(blueprintText(does)).toString("hex"),
      ...(commandId === undefined ? {} : { command_id: `${commandId}-blueprint` }),
    });
    const next_run_utc = this.#nextOf(trigger, timezone);
    return { ...rest, trigger, timezone, blueprint_sha256: blueprint.sha256, next_run_utc };
  }

  #refuseJobs(): void {
    if (!this.#isJob) return;
    throw new CronError("ERR_CRON_FROM_JOB", "a job never makes, changes or starts other jobs");
  }

  #nextOf(trigger: Trigger, timezone: string): string | null {
    const next = nextMoment(trigger, zoneOf(timezone), this.#clock.now().getTime());
    return next === null ? null : new Date(next).toISOString();
  }

  async #find(jobId: string): Promise<{ job: Job | null; name: string; problem: string }> {
    const { jobs, unreadable } = await readJobs(this.#call);
    const job = jobs.find(({ job_id }) => job_id === jobId);
    if (job !== undefined) return { job, name: job.name, problem: "" };
    const broken = unreadable.find(({ job_id }) => job_id === jobId);
    if (broken === undefined) throw new CronError("ERR_NOT_FOUND", "there is no such job");
    return { job: null, name: broken.name, problem: broken.problem };
  }

  async #job(jobId: string): Promise<Job> {
    const { job, name, problem } = await this.#find(jobId);
    if (job !== null) return job;
    throw new CronError(
      "ERR_CRON_UNREADABLE",
      `the stored job "${name}" cannot be read (${problem}); pause it and make a new one with another name`,
      "/job_id",
    );
  }
}

/** The same words in the same project. */
const workOf = (does: TaskBlueprint | OfferedTask): string =>
  JSON.stringify(["project" in does ? does.project.project_id : does.project_id, does.goal]);

function lineOf({ artifact_id, blueprint, problem }: Offer, spoken?: Language): JobLine {
  const says = blueprint?.kind === "remind" ? blueprint.text : (blueprint?.goal ?? "");
  const language = spoken ?? languageOf(says === "" ? artifact_id : says);
  const when = blueprint !== null && isOfferedTask(blueprint) ? blueprint.when : null;
  return {
    job_id: `offer:${artifact_id}`,
    name: artifact_id,
    job: null,
    // It has no next moment: nothing counts the time for an offer.
    schedule:
      when === null
        ? null
        : scheduleText(
            { kind: "cron_expression", expression: when.expression },
            zoneOf(when.timezone),
            language,
          ),
    state: offerText(language),
    next: null,
    is_over: false,
    notes: blueprint === null ? [] : offerNotes(blueprint, language, artifact_id),
    problem,
  };
}

/** What a person sees of a wish at `now`, in milliseconds. A surface that shows a job which somebody else proposes asks here too. */
export function proposalOf(wish: JobWish, now: number): Proposal {
  const zone = zoneOf(wish.timezone);
  const language = languageOf(`${wish.text ?? ""} ${wish.name}`);
  const { trigger, notes } = readTrigger(wish, now, zone, language);
  const quiet = wish.quiet_hours ?? null;
  if (quiet !== null) checkQuietHours(quiet);
  const { moments, note } = shownMoments(trigger, zone, quiet, now, language);
  const does = parseJobBlueprint(wish.does);
  if (note !== null) notes.push(note);
  return {
    job: {
      name: checkName(wish.name),
      trigger,
      timezone: zone.name,
      does,
      quiet_hours: quiet,
      missed_run_policy: wish.missed_run_policy ?? "run_once",
      delivery_channel: wish.delivery_channel ?? null,
      permissions: wish.permissions ?? rightsOf(does),
    },
    schedule: scheduleText(trigger, zone, language),
    next: moments.map((moment) => localText(moment, zone)),
    next_utc: moments.map((moment) => new Date(moment).toISOString()),
    notes,
  };
}

/** Control characters, and those that end a line, turn it around or show nothing. The two that join others are none of them. */
const HIDDEN =
  /[\p{Cc}\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;

/**
 * The kernel decides what a name is and when two are the same (`name_of` in the ledger). This says the same before anything is saved, in
 * words for a person, and leaves the letters as they are.
 */
function checkName(typed: string): string {
  const name = typed.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");
  const length = [...name.normalize("NFC")].length;
  if (length === 0 || length > LONGEST_NAME || HIDDEN.test(typed)) {
    throw new CronError(
      "ERR_CRON_NAME",
      `the name of a job is one line of 1 to ${LONGEST_NAME} characters, none of them invisible`,
      "/name",
    );
  }
  return name;
}

function readTrigger(
  wish: JobWish,
  now: number,
  zone: Zone,
  language: Language,
): { trigger: Trigger; notes: string[] } {
  const { text, trigger } = wish;
  if ((text === undefined) === (trigger === undefined)) {
    throw new CronError(
      "ERR_CRON_PHRASE",
      "a job has one schedule: in words or as fields",
      "/text",
    );
  }
  if (trigger === undefined) {
    const read = readWhen(text ?? "", { now, zone });
    return { trigger: read.trigger, notes: read.notes.map((note) => noteText(note, language)) };
  }
  if (trigger.kind !== "cron_expression") return { trigger, notes: [] };
  const expression = parseExpression(trigger.expression).text;
  return { trigger: { kind: "cron_expression", expression }, notes: [] };
}

/** The first moments that really run. A job that has none is refused before a person waits for it. */
function shownMoments(
  trigger: Trigger,
  zone: Zone,
  quiet: QuietHours | null,
  now: number,
  language: Language,
): { moments: number[]; note: string | null } {
  const isGreek = language === "el";
  if (trigger.kind === "event") {
    const command = `${BRAND.command} gateway hook NAME --event ${trigger.event}`;
    return {
      moments: [],
      note: isGreek
        ? `Το συμβάν το φέρνει ένα webhook. Αν δεν το στέλνει κανείς ακόμη: ${command}`
        : `A webhook brings this event. When nobody sends it yet: ${command}`,
    };
  }
  if (trigger.kind === "once") {
    const at = nextMoment(trigger, zone, now);
    if (at === null) {
      throw new CronError("ERR_CRON_NEVER", "this time has passed", "/trigger/at_utc");
    }
    const end = quietUntil(quiet, zone, at);
    if (end === null) return { moments: [at], note: null };
    const time = localText(end, zone).slice(11);
    const note = isGreek
      ? `Πέφτει σε ώρες ησυχίας, οπότε περιμένει ως τις ${time}.`
      : `It falls into quiet hours, so it waits until ${time}.`;
    return { moments: [end], note };
  }
  const moments: number[] = [];
  let seen = 0;
  let isHeld = false;
  let first = 0;
  for (const moment of momentsAfter(trigger, zone, now)) {
    first ||= moment;
    seen += 1;
    const isQuiet = quietUntil(quiet, zone, moment) !== null;
    if (isQuiet) isHeld = true;
    else moments.push(moment);
    if (moments.length === SHOWN) break;
    if (moments.length === 0 && (seen > ENOUGH_MOMENTS || moment > first + YEAR_MS)) break;
  }
  if (moments.length === 0) {
    throw new CronError(
      "ERR_CRON_QUIET_HOURS",
      isGreek
        ? "Όλες οι ώρες αυτής της εργασίας πέφτουν στις ώρες ησυχίας, οπότε δεν θα έτρεχε ποτέ. Άλλαξε το ένα από τα δύο."
        : "Every time of this job falls into its quiet hours, so it would never run. Change one of the two.",
      "/quiet_hours",
    );
  }
  if (!isHeld || quiet === null) return { moments, note: null };
  const { start_local, end_local } = quiet;
  const note = isGreek
    ? `Στις ώρες ησυχίας, ${start_local} έως ${end_local}, δεν τρέχει.`
    : `It does not run in quiet hours, ${start_local} to ${end_local}.`;
  return { moments, note };
}
