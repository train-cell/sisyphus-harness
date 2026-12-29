/**
 * `cron task`: a job that works on a project (plan §13, H9). `cron add` makes one that only says its text. Everything that decides about the
 * run is fixed here and is in the yes of the person: the project, the model, what may change, the checks and the limits. When the moment
 * comes, nobody is there to choose.
 */
import { randomUUID } from "node:crypto";
import {
  BLUEPRINT_FORMAT,
  CronError,
  type JobWish,
  momentsText,
  type OfferedTask,
  type Proposal,
  rightsText,
  type TaskBlueprint,
} from "@harness/cron";
import { numberOf, textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { cronWordsOf } from "../cron/words.ts";
import { Interrupted, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { calendarOf } from "../gateway/calendar.ts";
import { type Language, languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { hung } from "../show/look.ts";
import { sittingIn } from "../work/attend.ts";
import { BUDGET_HELP, BUDGET_OPTIONS, capsOf } from "../work/budget.ts";
import { checksFor, forGoal } from "../work/checks.ts";
import { chooseProject } from "../work/choose.ts";
import { classesFor, goalIn, kindsOf, TOOLS_HELP } from "../work/contract.ts";
import { askFolder, testsFor } from "../work/folder-gate.ts";
import { folderWordsOf } from "../work/folder-words.ts";
import { profileOf } from "../work/job-model.ts";
import { type TaskWords, taskWordsOf } from "../work/job-words.ts";
import { folderOf, lowerOf, mustFit, offeredJob } from "../work/offered-job.ts";
import { chooseModel, type KnownModel, meet, mustBeUsable } from "../work/provider.ts";
import { type ReadyJob, readyJob } from "../work/ready-jobs.ts";

/** Long enough for a question that waits an hour for its answer. */
const DEADLINE_MINUTES = 120;
const MOST_MINUTES = 24 * 60;
/** The name of a job is one short line. */
const NAME_LETTERS = 60;

export const cronTask: Command = {
  name: "cron task",
  places: ["WHEN?", "GOAL?"],
  options: {
    project: { type: "string", short: "C" },
    mode: { type: "string" },
    model: { type: "string" },
    scope: { type: "string", multiple: true },
    check: { type: "string", multiple: true },
    tools: { type: "string" },
    deadline: { type: "string" },
    name: { type: "string" },
    ready: { type: "string" },
    offer: { type: "string" },
    tz: { type: "string" },
    channel: { type: "string" },
    yes: { type: "boolean" },
    ...BUDGET_OPTIONS,
  },
  summary: 'make a job that works on a project, such as "every day at 8", after a yes',
  help: `WHEN is the schedule in words, in Greek or in English, and GOAL is what you want, in your own words.
  cron task "κάθε μέρα στις 8" "Πες μου τι άλλαξε χθες"
  --ready NAME        a job that comes with the program and only reads: what-changed, left-open or old-texts. It brings its
                      WHEN and its GOAL. With a WHEN of yours, that one counts
  --offer NAME        a job that is offered because you ask for it again and again (cron shows the names). It brings its WHEN,
                      its GOAL, its project and what it may do, and nothing here gives it more. With a WHEN of yours, that one counts
  -C, --project DIR   the project (the folder you are in)
  --mode MODE         plan      it reads the project and answers (this is what you get without --mode)
                      worktree  it works in a copy of the last commit, and its changes wait for you as a patch
  --model NAME        PROVIDER/MODEL. The job keeps it, whatever you choose later. Without it: the one that you use now
  --check COMMAND     has to pass at the end. Can be given more than once. Without it the tests of the project are used
  --scope PATH        only this file or folder may change. Can be given more than once
${TOOLS_HELP}
${BUDGET_HELP}
  --deadline MINUTES  from its start to its end, with every question that waits for you (${DEADLINE_MINUTES})
  --name NAME         the name of the job, one line; it is the goal when left out
  --tz ZONE           the time zone of the schedule (this computer's, when left out)
  --channel ID        the channel that gets the answer
  --yes               save without asking: the yes is given already
The servers of the project do not start in a job. A question of the run comes to your phone or your page.`,
  run: make,
};

async function make(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel } = invocation;
  const language = languageOf(io.env);
  const words = taskWordsOf(language);
  const calendar = await calendarOf(await kernel.system(), kernel.appHome);
  const offer = await offeredJob(calendar, given, words);
  const { when, goal, name } =
    offer === null ? await wishIn(invocation, language) : wishOf(offer, given.places[0]);
  const file = await readModels(kernel.appHome);
  const model = await meet(chooseModel(file, textOf(given, "model")), io.interrupted);
  mustBeUsable(model);
  if (offer !== null) mustFit(offer, model, words);
  const does = await blueprintFor(invocation, { goal, model, offer }, words);
  const proposal = proposed(() =>
    calendar.propose({
      name: textOf(given, "name") ?? name,
      ...when,
      timezone:
        textOf(given, "tz") ??
        (when.text === undefined ? offer?.when.timezone : undefined) ??
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      does,
      delivery_channel: textOf(given, "channel") ?? null,
    }),
  );
  if (given.options.yes !== true) {
    io.stderr.write(`${proposalText(proposal, does, model, language)}\n`);
    if (!hasPerson(io)) throw new PersonNeeded(cronWordsOf(language).nobody);
    if (!(await askYes(io, words.question, words.unchanged))) {
      output.result({ saved: false, job: null }, () => words.unchanged);
      return EXIT.success;
    }
  }
  const origin = offer === null ? "human" : "grown_blueprint";
  const job = await calendar.save(proposal, `cron-task-${randomUUID()}`, origin);
  output.result(
    job,
    () =>
      `${words.saved(job.name)}, ${words.next}: ${momentsText(proposal.job.trigger, proposal.next.slice(0, 1), language)}`,
  );
  return EXIT.success;
}

/** What `cron task` makes a job of. A schedule is in words, or it is the one that an offer brings. */
interface Wish extends Pick<ReadyJob, "goal" | "name"> {
  readonly when: Pick<JobWish, "text" | "trigger">;
}

function wishOf({ goal, when: { expression } }: OfferedTask, when: string | undefined): Wish {
  const own =
    when === undefined
      ? { trigger: { kind: "cron_expression", expression } as const }
      : { text: when };
  return { when: own, goal, name: nameFor(goal) };
}

/** The words of the person, or those of a ready job. */
async function wishIn({ given }: Invocation, language: Language): Promise<Wish> {
  const [when, typed] = given.places;
  const wanted = textOf(given, "ready");
  if (wanted === undefined) {
    if (when === undefined || typed === undefined)
      throw new UsageError(
        `cron task needs ${when === undefined ? "WHEN" : "GOAL"}. See: cron task --help`,
      );
    const goal = goalIn(typed);
    return { when: { text: when }, goal, name: nameFor(goal) };
  }
  if (typed !== undefined)
    throw new UsageError("--ready brings a GOAL of its own. Leave out the one or the other");
  const ready = await readyJob(wanted, language);
  return { ...ready, when: { text: when ?? ready.when } };
}

async function blueprintFor(
  invocation: Invocation,
  { goal, model, offer }: { goal: string; model: KnownModel; offer: OfferedTask | null },
  words: TaskWords,
): Promise<TaskBlueprint> {
  const { given } = invocation;
  const mode = offer?.mode ?? textOf(given, "mode") ?? "plan";
  if (mode !== "plan" && mode !== "worktree")
    throw new UsageError(`--mode of a job is plan or worktree, not "${mode}"`);
  const scope = wordsOf(given.options.scope);
  if (mode === "plan" && scope.length > 0)
    throw new UsageError("a plan changes nothing, so it cannot keep the places of --scope");
  const found = await chooseProject(
    invocation,
    textOf(given, "project") ?? (await placeOf(invocation, offer)),
    goal,
  );
  if (offer !== null && found.ref.project_id !== offer.project_id)
    throw new UsageError(words.otherProject(found.ref.root));
  if (mode === "worktree" && found.base === null) throw new UsageError(words.noGit);
  const deadline = numberOf(given, "deadline") ?? DEADLINE_MINUTES;
  if (deadline < 1 || deadline > MOST_MINUTES)
    throw new UsageError(`--deadline is 1 to ${MOST_MINUTES} minutes`);
  const { appHome } = invocation.kernel;
  const { root } = found.ref;
  const checksNow = async () =>
    forGoal(
      checksFor(mode, wordsOf(given.options.check), await testsFor(appHome, root)),
      mode,
      goal,
    );
  const { io, look, output } = invocation;
  const asked = await askFolder({
    ...{ appHome, root, mode, checks: await checksNow() },
    ...{
      sitting:
        given.options.yes === true ? null : sittingIn(invocation, { endText: () => undefined }),
    },
    ...{ language: look.language, signal: io.interrupted },
    note: (text) => output.note(look.warn(hung(`! ${text}`, look.width))),
  });
  if (asked === "left") throw new Interrupted(folderWordsOf(look.language).nothingBegun);
  const checks = await checksNow();
  return {
    format: BLUEPRINT_FORMAT,
    kind: "task",
    goal,
    project: found.ref,
    mode,
    model_profile: profileOf(model.name),
    editable_scope:
      offer?.editable_scope ?? (mode === "plan" ? [] : scope.length === 0 ? ["."] : [...scope]),
    // A server of a project can be a program, and nobody is there who could allow it.
    tool_classes: classesFor(mode, { hasServers: false, kinds: kindsOf(given) }).filter(
      (one) => offer === null || offer.tool_classes.includes(one),
    ),
    privacy: model.privacy,
    caps: offer === null ? capsOf(given) : lowerOf(offer.caps, capsOf(given)),
    acceptance_checks: checks,
    deadline_minutes: offer?.deadline_minutes ?? deadline,
  };
}

/** The folder that an offer is about. Without one that is known, the one of the person counts, when it is the same project. */
async function placeOf(
  { kernel, io }: Invocation,
  offer: OfferedTask | null,
): Promise<string | undefined> {
  if (offer === null) return undefined;
  return (await folderOf(await kernel.system(), offer, io.env)) ?? undefined;
}

const wordsOf = (value: string | boolean | readonly string[] | undefined): readonly string[] =>
  Array.isArray(value)
    ? value.map((word: string) => word.trim()).filter((word) => word !== "")
    : [];

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function nameFor(goal: string): string {
  const [first = ""] = goal.split("\n");
  let name = "";
  for (const { segment } of letters.segment(first.trim())) {
    if ([...`${name}${segment}`].length > NAME_LETTERS) return name.trimEnd();
    name += segment;
  }
  return name;
}

/** The calendar refuses a wish that cannot be kept with a reason of its own: that reason is what a person needs. */
export function proposed(make: () => Proposal): Proposal {
  try {
    return make();
  } catch (error) {
    if (error instanceof CronError) throw new UsageError(error.message);
    throw error;
  }
}

function proposalText(
  { job, schedule, next, notes }: Proposal,
  does: TaskBlueprint,
  model: KnownModel,
  language: Language,
): string {
  const words = taskWordsOf(language);
  const { caps, deadline_minutes } = does;
  const most = [
    `${(caps.max_tokens ?? 0).toLocaleString("en-US")} tokens`,
    `$${(caps.max_cost_usd ?? 0).toFixed(2)}`,
    words.minutes(deadline_minutes),
  ];
  return [
    `${words.goal}: ${does.goal}`,
    `${words.project}: ${does.project.root}`,
    `${words.does}: ${words.mode[does.mode]}`,
    `${words.rights}: ${rightsText(job.permissions, language)}`,
    `${words.model}: ${model.name}`,
    `${words.limits}: ${most.join(", ")}`,
    `${words.schedule}: ${schedule}`,
    `${words.zone}: ${job.timezone}`,
    `${words.next}: ${momentsText(job.trigger, next, language)}`,
    `${words.channel}: ${job.delivery_channel ?? words.noChannel}`,
    ...(model.isLocal ? [] : [words.leaves]),
    ...notes,
  ].join("\n");
}
