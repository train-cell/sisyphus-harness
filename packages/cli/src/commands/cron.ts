/**
 * `cron`, `cron add`, `cron run`, `cron pause`, `cron resume` and `cron history`: the jobs that start by themselves, in the terminal
 * (plan H9, §13, docs/guides/CRON.md). The rules are those of `packages/cron`; this file asks, shows and passes on. A job is saved only
 * after a yes, and a run is only asked for: the scheduler starts it when the job is free and there is room.
 */
import { randomUUID } from "node:crypto";
import {
  BLUEPRINT_FORMAT,
  type Blueprint,
  CronError,
  type CronService,
  type JobLine,
  type Proposal,
} from "@harness/cron";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { type CronWords, cronWordsOf } from "../cron/words.ts";
import { HOME_LOCK, isHeld } from "../daemon/lock.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { calendarOf } from "../gateway/calendar.ts";
import { languageOf } from "../history/language.ts";
import type { KernelDoor } from "../kernel.ts";

const NAME_HELP = "  --name NAME     the name of the job, one line; it is the text when left out";

export const cron: Command = {
  name: "cron",
  places: [],
  options: {},
  summary: "the jobs that start by themselves, and the blueprints that wait for an owner",
  help: `Lists the jobs with their state, their schedule and their next moment. The offers are blueprints
that the store has live: they are no job until you make one with: cron add.
  cron add "κάθε Δευτέρα στις 9" --does "Πάρε τα χάπια"   shows the job, and saves it after a yes
  cron run JOB | cron pause JOB | cron resume JOB      one run now, a pause, and a going on
  cron history JOB                                      the runs of a job, newest first`,
  async run({ io, output, kernel }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const lines = await serviceOf(kernel).then((service) => service.list());
    output.result(lines, () =>
      lines.length === 0 ? words.none : lines.map((line) => lineText(line, words)).join("\n"),
    );
    return EXIT.success;
  },
};

export const cronAdd: Command = {
  name: "cron add",
  places: ["WHEN?"],
  options: {
    name: { type: "string" },
    does: { type: "string" },
    tz: { type: "string" },
    channel: { type: "string" },
    yes: { type: "boolean" },
  },
  summary: 'make a job from words such as "every Monday at 9", after a yes',
  help: `WHEN is the schedule in words, in Greek or in English, for example "κάθε Δευτέρα στις 9" or "every day at 8".
  --does TEXT     what the job says when it runs. It is sent as it is, and no model runs
${NAME_HELP}
  --tz ZONE       the time zone of the schedule (this computer's, when left out)
  --channel ID    the channel that gets the words of the job
  --yes           save without asking: the yes is given already`,
  async run({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const [when = ""] = given.places;
    if (when.trim() === "") throw new UsageError(words.needsWhen);
    const does = textOf(given, "does");
    if (does === undefined || does.trim() === "") throw new UsageError(words.needsDoes);
    const service = await serviceOf(kernel);
    const proposal = proposeOf(service, {
      name: textOf(given, "name") ?? does.trim(),
      text: when,
      timezone: textOf(given, "tz") ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      does: remind(does),
      delivery_channel: textOf(given, "channel") ?? null,
    });
    if (given.options.yes !== true) {
      io.stderr.write(`${proposalText(proposal, words)}\n`);
      if (!(await askYes(io, words.question, words.unchanged))) {
        output.result({ saved: false, job: null }, () => words.unchanged);
        return EXIT.success;
      }
    }
    const job = await service.save(proposal, `cron-add-${randomUUID()}`);
    output.result(
      job,
      () => `${words.saved(job.name)}, ${words.next}: ${proposal.next[0] ?? words.noNext}`,
    );
    return EXIT.success;
  },
};

export const cronRun: Command = {
  name: "cron run",
  places: ["JOB?"],
  options: {},
  summary: "ask for one run of a job now, when it is free",
  help: "JOB is the ID of a job, from: cron. The run starts when the scheduler is running and there is room.",
  async run({ given, output, kernel, io }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const job_id = jobIdOf(given.places, "run", words);
    const job = await (await serviceOf(kernel)).runNow(job_id);
    const running = await isHeld(await kernel.system(), HOME_LOCK);
    output.result(job, () =>
      running ? words.asked(job.name) : `${words.asked(job.name)}\n${words.waitsForDaemon}`,
    );
    return EXIT.success;
  },
};

export const cronPause: Command = {
  name: "cron pause",
  places: ["JOB?"],
  options: {},
  summary: "stop a job until it is resumed",
  help: "JOB is the ID of a job, from: cron. Nothing is lost: what came during the pause was not missed.",
  async run({ given, output, kernel, io }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const job_id = jobIdOf(given.places, "pause", words);
    const job = await (await serviceOf(kernel)).pause(job_id);
    output.result(job, () => words.paused(job?.name ?? job_id));
    return EXIT.success;
  },
};

export const cronResume: Command = {
  name: "cron resume",
  places: ["JOB?"],
  options: {},
  summary: "let a paused job run again from now on",
  help: "JOB is the ID of a job, from: cron.",
  async run({ given, output, kernel, io }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const job_id = jobIdOf(given.places, "resume", words);
    const job = await (await serviceOf(kernel)).resume(job_id);
    output.result(job, () => words.resumed(job.name));
    return EXIT.success;
  },
};

export const cronHistory: Command = {
  name: "cron history",
  places: ["JOB?"],
  options: {},
  summary: "the runs of a job, newest first",
  help: "JOB is the ID of a job, from: cron.",
  async run({ given, output, kernel, io }: Invocation): Promise<ExitCode> {
    const words = cronWordsOf(languageOf(io.env));
    const job_id = jobIdOf(given.places, "history", words);
    const rows = await (await serviceOf(kernel)).history(job_id);
    output.result(rows, () =>
      rows.length === 0
        ? words.noRuns
        : rows
            .map(({ at, status, text }) =>
              text === null ? `${at}  ${status}` : `${at}  ${status}  ${text}`,
            )
            .join("\n"),
    );
    return EXIT.success;
  },
};

/** The service of this terminal: the jobs of the kernel, and the offers of the store. */
const serviceOf = async (kernel: KernelDoor): Promise<CronService> =>
  calendarOf(await kernel.system(), kernel.appHome);

const jobIdOf = (places: readonly string[], command: string, words: CronWords): string => {
  const [job_id = ""] = places;
  if (job_id === "") throw new UsageError(words.needsJob(command));
  return job_id;
};

/** The service refuses a wish that cannot be kept with a reason of its own: that reason is what a person needs. */
function proposeOf(service: CronService, wish: Parameters<CronService["propose"]>[0]): Proposal {
  try {
    return service.propose(wish);
  } catch (error) {
    if (error instanceof CronError) throw new UsageError(error.message);
    throw error;
  }
}

const remind = (text: string): Blueprint => ({ format: BLUEPRINT_FORMAT, kind: "remind", text });

function proposalText(proposal: Proposal, words: CronWords): string {
  const { job } = proposal;
  const says = job.does.kind === "remind" ? job.does.text : "";
  return [
    `${words.schedule}: ${proposal.schedule}`,
    `${words.zone}: ${job.timezone}`,
    `${words.next}: ${proposal.next.join(" · ")}`,
    `${words.says}: ${says}`,
    `${words.rights}: ${job.permissions.length === 0 ? words.noRights : job.permissions.map(({ permission }) => permission).join(", ")}`,
    ...proposal.notes,
  ].join("\n");
}

function lineText(line: JobLine, words: CronWords): string {
  return [
    `${line.job_id}  ${line.state}  ${line.name}`,
    ...(line.schedule === null ? [] : [`   ${line.schedule}`]),
    ...(line.next === null ? [] : [`   ${words.next}: ${line.next}`]),
    ...line.notes.map((note) => `   ${note}`),
    ...(line.problem === null ? [] : [`   ${line.problem}`]),
  ].join("\n");
}
