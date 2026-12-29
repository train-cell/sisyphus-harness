/**
 * `cron command`: a job that runs one command of the person and asks no model (plan §13, H9). The command runs as one that the person types with
 * `!`: the same sandbox and the same rules. It is shown whole before the yes, and only somebody at a terminal says that yes: no model proposes
 * such a job, and no option stands for the answer.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BLUEPRINT_FORMAT,
  type CommandBlueprint,
  momentsText,
  type Proposal,
  rightsText,
} from "@harness/cron";
import { written } from "@harness/tools/text";
import { numberOf, textOf, textsOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { calendarOf } from "../gateway/calendar.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { hung, wrapped } from "../show/look.ts";
import { everySignInALine } from "../show/signs.ts";
import { chooseProject } from "../work/choose.ts";
import { type CommandWords, commandWordsOf } from "../work/job-command-words.ts";
import { PATIENCE_MINUTES } from "../work/job-worker.ts";
import { RULES_FILE } from "../work/own-rules.ts";
import type { FoundProject } from "../work/project.ts";
import { askRules, type Verdict } from "../work/rule-room.ts";
import { nameFor, proposed } from "./cron-task.ts";

const DEADLINE_MINUTES = 30;
const MOST_MINUTES = 24 * 60;

export const cronCommand: Command = {
  name: "cron command",
  places: ["WHEN", "COMMAND..."],
  options: {
    project: { type: "string", short: "C" },
    mode: { type: "string" },
    scope: { type: "string", multiple: true },
    deadline: { type: "string" },
    name: { type: "string" },
    tz: { type: "string" },
    channel: { type: "string" },
  },
  summary: "make a job that runs one command and asks no model, after a yes",
  help: `WHEN is the schedule in words, in Greek or in English. COMMAND stands after --. One word in quotes is a whole line for the shell, and
several words are one program with its arguments.
  cron command "κάθε μέρα στις 7" -- git status --short
  cron command "every hour" -- "git log --oneline | head -5"
  -C, --project DIR   the project (the folder you are in)
  --mode MODE         plan      it only reads (this is what you get without --mode)
                      worktree  it works in a copy of the last commit, and its changes wait for you as a patch
  --scope PATH        only this file or folder may change. Can be given more than once
  --deadline MINUTES  it is stopped after so long (${DEADLINE_MINUTES})
  --name NAME         the name of the job, one line; it is the command when left out
  --tz ZONE           the time zone of the schedule (this computer's, when left out)
  --channel ID        the channel that gets its end and what it printed
It runs in the sandbox and under your rules, as a command that you type with !. It is shown whole, and only you can say yes, at a terminal.`,
  run: make,
};

async function make(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, look, kernel } = invocation;
  const words = commandWordsOf(languageOf(io.env));
  const [when = "", ...typed] = given.places;
  const command = lineOf(typed, words);
  const project = await chooseProject(invocation, textOf(given, "project"), "");
  const does = blueprintFor(invocation, command, project, words);
  const verdict = await judged(invocation, project, does);
  if (verdict.verdict === "deny") throw new NotAvailable(words.refused(verdict.reason, does.mode));
  const calendar = await calendarOf(await kernel.system(), kernel.appHome);
  const proposal = proposed(() =>
    calendar.propose({
      name: textOf(given, "name") ?? nameFor(command),
      text: when,
      timezone: textOf(given, "tz") ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      does,
      delivery_channel: textOf(given, "channel") ?? null,
    }),
  );
  const rows = rowsOf(proposal, does, words);
  io.stderr.write(`${rows.map((row) => whole(row, look.width)).join("\n")}\n`);
  if (verdict.verdict === "ask") {
    const asks = words.asks(Math.min(PATIENCE_MINUTES, does.deadline_minutes));
    io.stderr.write(`${look.warn(hung(`! ${asks}`, look.width))}\n`);
  }
  if (!hasPerson(io)) throw new PersonNeeded(words.needsTerminal);
  if (!(await askYes(io, words.question, words.unchanged))) {
    output.result({ saved: false, job: null }, () => words.unchanged);
    return EXIT.success;
  }
  const job = await calendar.save(proposal, `cron-command-${randomUUID()}`);
  output.result(
    job,
    () =>
      `${words.saved(job.name)}, ${words.next}: ${momentsText(proposal.job.trigger, proposal.next.slice(0, 1), words.language)}`,
  );
  return EXIT.success;
}

/** One word is a line for the shell, as after `!`. Of more words the command gets exactly those that the person's own shell has read. */
function lineOf(typed: readonly string[], words: CommandWords): string {
  const line = (typed.length === 1 ? (typed[0] ?? "") : typed.map(shellWord).join(" ")).trim();
  if (line === "") throw new UsageError(words.needsCommand);
  // The yes is for what the person sees, so there is nothing in it that a screen does not show.
  if (written(line, () => "") !== line) throw new UsageError(words.hiddenSign);
  return line;
}

const PLAIN = /^[\p{L}\p{N}_@%+=:,./-]+$/u;
const shellWord = (word: string): string =>
  PLAIN.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;

function blueprintFor(
  { given }: Invocation,
  command: string,
  project: FoundProject,
  words: CommandWords,
): CommandBlueprint {
  const mode = textOf(given, "mode") ?? "plan";
  if (mode !== "plan" && mode !== "worktree")
    throw new UsageError(`--mode of a job is plan or worktree, not "${mode}"`);
  const scope = textsOf(given, "scope").filter((path) => path.trim() !== "");
  if (mode === "plan" && scope.length > 0)
    throw new UsageError("a plan changes nothing, so it cannot keep the places of --scope");
  if (mode === "worktree" && project.base === null) throw new UsageError(words.noGit);
  const deadline = numberOf(given, "deadline") ?? DEADLINE_MINUTES;
  if (deadline < 1 || deadline > MOST_MINUTES)
    throw new UsageError(`--deadline is 1 to ${MOST_MINUTES} minutes`);
  return {
    ...{ format: BLUEPRINT_FORMAT, kind: "person_command", command, mode },
    project: project.ref,
    editable_scope: mode === "plan" ? [] : scope.length === 0 ? ["."] : [...scope],
    deadline_minutes: deadline,
  };
}

/** What the rules of now say about it. At night nobody is there who could be surprised by a refusal, so it is said here. */
async function judged(
  { io, kernel }: Invocation,
  project: FoundProject,
  { command, mode }: CommandBlueprint,
): Promise<Verdict> {
  const file = join(kernel.appHome, RULES_FILE);
  const isThere = await readFile(file).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== "ENOENT",
  );
  const { problem, verdicts } = await askRules({
    ...{ file: isThere ? file : null, project, mode, commands: [command] },
    ...{ env: io.env, signal: io.interrupted },
  });
  const [verdict] = verdicts;
  if (problem !== null || verdict === undefined)
    throw new NotAvailable(`${RULES_FILE}: ${problem ?? "the kernel gave no answer"}`);
  return verdict;
}

/** A row to its last sign, with each space in it: the yes is for all of it, so nothing is cut or drawn together, and what is hidden is written out. */
const whole = (row: string, width: number): string =>
  wrapped(everySignInALine(row), width - 2).replaceAll("\n", "\n  ");

function rowsOf(
  { job, schedule, next, notes }: Proposal,
  does: CommandBlueprint,
  words: CommandWords,
): string[] {
  return [
    `${words.command}: ${does.command}`,
    `${words.project}: ${does.project.root}`,
    `${words.does}: ${words.mode[does.mode]}`,
    `${words.rights}: ${rightsText(job.permissions, words.language)}`,
    `${words.limits}: ${words.minutes(does.deadline_minutes)}`,
    `${words.schedule}: ${schedule}`,
    `${words.zone}: ${job.timezone}`,
    `${words.next}: ${momentsText(job.trigger, next, words.language)}`,
    `${words.channel}: ${job.delivery_channel ?? words.noChannel}`,
    ...notes,
  ];
}
