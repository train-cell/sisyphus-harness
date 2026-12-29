/**
 * The commands of the message line, in one table (plan §7.7, §14). Most of them are the commands of the command line, called as they are.
 * One that needs a keyboard of its own, such as `key set`, is not here: it would take the keys away from the screen.
 */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { agents } from "../commands/agents.ts";
import { cancel } from "../commands/cancel.ts";
import { changelog } from "../commands/changelog.ts";
import { checkChanges } from "../commands/check-changes.ts";
import { config, configSet } from "../commands/config.ts";
import { context } from "../commands/context.ts";
import { doctor } from "../commands/doctor.ts";
import { flags } from "../commands/flags.ts";
import { goal } from "../commands/goal.ts";
import { history } from "../commands/history.ts";
import { hooks } from "../commands/hooks.ts";
import { init } from "../commands/init.ts";
import { explain, inspect } from "../commands/inspect.ts";
import { instructions } from "../commands/instructions.ts";
import { learn, learnOff, learnOn, learnYes } from "../commands/learn.ts";
import { learnShow } from "../commands/learn-show.ts";
import {
  memory,
  memoryConfirm,
  memoryFind,
  memoryForget,
  memoryRefuse,
  memoryShow,
} from "../commands/memory.ts";
import { models, modelsFind, modelsUse } from "../commands/models.ts";
import { modelsAdd } from "../commands/models-add.ts";
import { report } from "../commands/report.ts";
import { review } from "../commands/review.ts";
import { rules, rulesCheck } from "../commands/rules.ts";
import { sandbox } from "../commands/sandbox.ts";
import { sessions } from "../commands/sessions.ts";
import { sessionsFind } from "../commands/sessions-find.ts";
import {
  skills,
  skillsArchive,
  skillsLock,
  skillsRestore,
  skillsUnlock,
} from "../commands/skills.ts";
import { COMMANDS } from "../commands.ts";
import { grow } from "../grow/grow.ts";
import { evolve, evolveApprove, evolveReject, evolveShow, undo } from "../history/commands.ts";
import { cells, wrapped } from "../show/look.ts";
import * as acts from "./acts.ts";
import { aside, recap } from "./aside.ts";
import * as decide from "./decide.ts";
import type { Desk } from "./desk.ts";
import { sayGoal } from "./goal.ts";
import { guess } from "./guess.ts";
import { helpers } from "./helpers.ts";
import { mcp } from "./mcp.ts";
import { decideNote } from "./memory.ts";
import { retry, rewindHere } from "./once-again.ts";
import { paste } from "./paste.ts";
import { reload } from "./reload.ts";
import { reply } from "./reply.ts";
import { writeReport } from "./report.ts";
import { ACTS, type Act, DEFAULTS, keyName } from "./settings.ts";
import { style } from "./style.ts";
import { theme } from "./themes.ts";

export interface Slash {
  /** One word, or two. */
  readonly name: string;
  /** What may come after it, for people. */
  readonly takes: string;
  readonly summary: string;
  /** The command of the command line that does it. */
  readonly from?: Command;
  /** `rest` is what was typed after the name, letter by letter. */
  run(desk: Desk, words: readonly string[], rest: string): Promise<void> | void;
}

const RUN = "[RUN]";

const ACT_WORDS: Readonly<Record<Act, string>> = {
  cancel: "stops the task (once more leaves)",
  suspend: "back to the shell, when no task works here",
  changes: "opens or closes what was changed",
  leave: "leaves, when the line is empty",
  editor: "opens your words in your own editor (VISUAL or EDITOR)",
  earlier: "looks for the words of the line in what you have typed before",
  speak: "begins to listen to you, and ends it: the words land in the line",
};

function keysText(keys: Readonly<Record<Act, string>>): string {
  const rows = ACTS.map((act) => `${keyName(keys[act])}  ${ACT_WORDS[act]}`);
  return [
    ...rows,
    "Ctrl-C always stops the task, and once more leaves.",
    'They are set in config/terminal.json under keys, for example {"keys": {"cancel": "ctrl+x"}}.',
  ].join("\n");
}

/** A command of the command line, whose answer becomes a page. Without a word it is about the run on the screen. */
const page = (from: Command, name = from.name): Slash => ({
  name,
  takes: from.places.map((place) => `[${place.replace(/\?$/, "")}]`).join(" "),
  summary: from.summary,
  from,
  run: (desk, words) => acts.page(desk, from, words, name),
});
const pageOfLearning = (from: Command): Slash => ({
  ...page(from),
  run: (desk, words) => {
    desk.stopLearning();
    return acts.page(desk, from, words, from.name);
  },
});
const pageOfRun = (from: Command): Slash => ({
  ...page(from),
  takes: RUN,
  run: (desk, words) => acts.pageOfRun(desk, from, words),
});

export const SLASH: readonly Slash[] = [
  {
    name: "help",
    takes: "",
    summary: "the keys and the commands",
    run: (desk) => desk.view.page("help", helpText(desk.front.look().width, desk.keys)),
  },
  {
    name: "mode",
    takes: "[ask | plan | accept-edits | worktree]",
    summary: "what the next task may do without a question",
    run: (desk, words) => acts.mode(desk, words),
  },
  {
    name: "model",
    takes: "[PROVIDER/MODEL]",
    summary: "the model of the next tasks of this conversation",
    run: (desk, words) => acts.model(desk, words),
  },
  {
    name: "effort",
    takes: "[low | medium | high | xhigh | max | auto]",
    summary: "how much the model works on each answer of the next tasks",
    run: (desk, words) => acts.effort(desk, words),
  },
  {
    name: "mcp",
    takes: "[NAME | again NAME | off NAME | on NAME]",
    summary:
      "the MCP servers of this project and yours: what one offers, connect anew, switch it off or on",
    run: (desk, words) => mcp(desk, words),
  },
  {
    name: "prefer",
    takes: "[economy | balanced | thorough]",
    summary: "whether the next tasks cost least, end soonest or are checked more",
    run: (desk, words) => acts.prefer(desk, words),
  },
  {
    name: "until",
    takes: "[[and] CONDITION | off]",
    summary:
      "when the next task is done: files, commands and tests are measured, a model judges the rest. Alone: how each condition stands",
    run: (desk, _words, rest) => acts.until(desk, rest),
  },
  {
    ...{ name: goal.name, takes: "[WORDS | --done | --drop]", summary: goal.summary, from: goal },
    run: (desk, words, rest) => sayGoal(desk, words, rest),
  },
  {
    name: "keys",
    takes: "",
    summary: "the keys of this screen, and where they are set",
    run: (desk) => desk.view.page("keys", keysText(desk.keys)),
  },
  {
    name: "again",
    takes: "[EVERY WORDS | off]",
    summary: "the same words again after each pause, once a task has ended: 1m, 30m, 2h",
    run: (desk, _words, rest) => desk.setAgain(rest),
  },
  {
    name: "budget",
    takes: "[small | balanced | large | --max-turns N …]",
    summary: "how much each next task may use",
    run: (desk, words) => acts.budget(desk, words),
  },
  {
    name: "project",
    takes: "[FOLDER]",
    summary: "work in another project, with a new conversation",
    run: (desk, _words, rest) => acts.project(desk, rest),
  },
  {
    name: "background",
    takes: "[on | off]",
    summary: "let the next tasks work on when this screen is closed",
    run: (desk, words) => acts.background(desk, words),
  },
  {
    name: "plan",
    takes: "",
    summary: "goal, scope, limits and checks of the task on the screen",
    run: (desk) => acts.plan(desk),
  },
  {
    name: "diff",
    takes: "[FILE]",
    summary: "open or close what the task has changed",
    run: (desk, _words, rest) => acts.diff(desk, rest),
  },
  {
    name: "queue",
    takes: "WORDS",
    summary: "a task for after this one",
    run: (desk, _words, rest) => desk.queue(rest),
  },
  {
    name: "back",
    takes: "",
    summary: "take the last waiting message back into the line",
    run: (desk) => desk.takeBack(),
  },
  {
    name: "next",
    takes: "",
    summary: "begin the first waiting task now",
    run: (desk) => desk.next(),
  },
  {
    name: "stop",
    takes: "",
    summary: "stop the task on the screen",
    run: (desk) => {
      desk.stop();
    },
  },
  {
    name: "resume",
    takes: RUN,
    summary: "go on with a run that was cut off",
    run: (desk, words) => acts.goOnWith(desk, words),
  },
  {
    name: "watch",
    takes: RUN,
    summary: "follow a run that works elsewhere, or read again what it did",
    run: (desk, words) => acts.watch(desk, words),
  },
  {
    name: "helpers",
    takes: "[N | off]",
    summary: "who else works for this task, and the lines of helper N while the task goes on",
    run: helpers,
  },
  {
    name: "approve",
    takes: "[CODE]",
    summary: "look at a question that waits, and answer it",
    run: (desk, words) => acts.approve(desk, words),
  },
  {
    name: "fork",
    takes: "[RUN] [--turn N]",
    summary: "try another way from an earlier turn",
    run: (desk, words) => acts.forkOf(desk, words),
  },
  {
    name: "rewind",
    takes: "[RUN] [--turn N] [--yes]",
    summary: "the files as they were before the task on the screen, or before RUN",
    run: rewindHere,
  },
  {
    name: "init",
    takes: "[--yes]",
    summary: "an AGENTS.md out of what the files of the project say: shown first",
    run: (desk, words) => acts.page(desk, init, words),
  },
  {
    name: "instructions",
    takes: "",
    summary:
      "what AGENTS.md, CLAUDE.md and the skills cost in every request, and what helps little",
    run: (desk, words) => acts.page(desk, instructions, words),
  },
  {
    name: "aside",
    takes: "WORDS",
    summary: "ask something beside the task: no tool, and nothing of it stays in the conversation",
    run: (desk, _words, rest) => aside(desk, rest),
  },
  {
    name: "recap",
    takes: "",
    summary: "what has happened so far, in at most 10 lines, beside the task: nothing changes",
    run: (desk) => recap(desk),
  },
  page(sessionsFind, "find"),
  {
    name: "warnings",
    takes: "",
    summary: "the warnings of this conversation once more",
    run: (desk) => acts.warnings(desk),
  },
  {
    name: "retry",
    takes: "[--yes | --keep]",
    summary: "the same words once more, from before the task on the screen",
    run: retry,
  },
  {
    name: "status",
    takes: "",
    summary: "where you are, what the next task may do, what is left and what waits",
    run: acts.status,
  },
  {
    name: "tree",
    takes: "",
    summary: "where this conversation forked or went back, and how to go on from each",
    run: acts.tree,
  },
  {
    name: "session",
    takes: "NAME | ID",
    summary: "go on with another conversation: /sessions shows them",
    run: (desk, _words, rest) => acts.goTo(desk, rest),
  },
  {
    name: "name",
    takes: "[NAME | --remove]",
    summary: "what you call this conversation",
    run: (desk, _words, rest) => acts.name(desk, rest),
  },
  {
    name: "new",
    takes: "",
    summary: "begin another conversation",
    run: acts.newConversation,
  },
  page(history, "runs"),
  page(history),
  {
    name: "undo",
    takes: "CHANGE",
    summary: undo.summary,
    run: (desk, words) => decide.undo(desk, words),
  },
  page(evolve),
  { ...page(evolveShow), takes: "CHANGE" },
  {
    name: "evolve approve",
    takes: "CHANGE",
    summary: evolveApprove.summary,
    run: (desk, words) => decide.approve(desk, words),
  },
  {
    name: "evolve reject",
    takes: "CHANGE",
    summary: evolveReject.summary,
    run: (desk, words) => decide.reject(desk, words),
  },
  page(sessions),
  {
    name: "context",
    takes: "",
    summary: context.summary,
    from: context,
    run: (desk) => acts.contextOfTalk(desk),
  },
  {
    name: "reload",
    takes: "",
    summary: "reads the settings of the terminal, the keys, your commands and skills anew",
    run: (desk) => reload(desk),
  },
  {
    name: "details",
    takes: "[more | less]",
    summary: "more or less of the tool calls in the lines, and the hour before each message",
    run: (desk, words) => acts.details(desk, words),
  },
  {
    name: "guess",
    takes: "[on | off]",
    summary:
      "what you may want to say next, in grey in the empty line: one request more after each task",
    run: (desk, words) => guess(desk, words),
  },
  {
    name: "speak",
    takes: "",
    summary:
      "listens to you with the voice program of this computer. Once more ends it, and the words land in the line",
    run: (desk) => desk.speech.press(),
  },
  {
    name: "paste",
    takes: "[none]",
    summary:
      "the picture in the clipboard goes with the next message, for a model that sees. Deleting its mark takes it away",
    run: (desk, words) => paste(desk, words),
  },
  {
    name: "reply",
    takes: "[N|none]",
    summary:
      "the next message is about one answer of before: the last one, or the Nth from the end. The model gets its beginning and its number",
    run: (desk, words) => reply(desk, words),
  },
  {
    name: "style",
    takes: "[NAME] [--standard]",
    summary:
      "the form of the answers: short, explaining, teaching, none or your own. Alone: the list",
    run: (desk, words) => style(desk, words),
  },
  {
    name: "theme",
    takes: "[NAME]",
    summary: "the colors: dark, light, none or your own. Alone: the list of them",
    run: (desk, words) => theme(desk, words),
  },
  {
    name: "vim",
    takes: "[on | off]",
    summary: "the keys of vim in the line for words",
    run: (desk, words) => acts.vim(desk, words),
  },
  {
    name: "compact",
    takes: "[what to keep]",
    summary: "a summary in the place of the oldest messages, before the next request",
    run: (desk, _words, rest) => acts.compact(desk, rest),
  },
  {
    name: "copy",
    takes: "[N]",
    summary: "the last answer into the clipboard, or the one N answers back",
    run: (desk, words) => acts.copy(desk, words),
  },
  {
    name: "export",
    takes: "[FILE]",
    summary: "this conversation as a text to read, on a page or into a new file",
    run: (desk, _words, rest) => acts.exportTalk(desk, rest),
  },
  pageOfRun(review),
  page(checkChanges, "check"),
  pageOfRun(explain),
  pageOfRun(inspect),
  pageOfRun(cancel),
  page(models),
  page(modelsFind),
  page(modelsAdd),
  page(modelsUse),
  page(hooks),
  page(agents),
  page(flags),
  page(rules),
  { ...page(rulesCheck), takes: "[FILE] [--command TEXT]" },
  page(skills),
  { ...page(skillsLock), takes: "NAME" },
  { ...page(skillsUnlock), takes: "NAME" },
  { ...page(skillsArchive), takes: "NAME" },
  { ...page(skillsRestore), takes: "NAME" },
  { ...page(config), takes: "[WORDS]" },
  { ...page(configSet), takes: "KEY VALUE" },
  page(grow),
  pageOfLearning(learn),
  pageOfLearning(learnOn),
  pageOfLearning(learnOff),
  pageOfLearning(learnShow),
  {
    name: "learn yes",
    takes: "ARTIFACT DIGEST",
    summary: learnYes.summary,
    run: (desk, words) => {
      desk.stopLearning();
      return decide.approveLesson(desk, words);
    },
  },
  page(memory),
  { ...page(memoryShow), takes: "NOTE" },
  { ...page(memoryFind), takes: "WORDS" },
  ...(["confirm", "refuse", "forget"] as const).map((decision) => {
    const from = { confirm: memoryConfirm, refuse: memoryRefuse, forget: memoryForget }[decision];
    const { name, summary } = from;
    return {
      ...{ name, takes: "NOTE", summary, from },
      run: (desk: Desk, words: readonly string[]) => decideNote(desk, decision, words),
    };
  }),
  page(sandbox),
  page(doctor),
  {
    ...{ name: report.name, takes: RUN, summary: report.summary, from: report },
    run: (desk, words) => writeReport(desk, words),
  },
  page(changelog),
  { name: "quit", takes: "", summary: "leave", run: (desk) => desk.front.leave() },
];

export interface Called {
  readonly command: Slash;
  readonly words: readonly string[];
  readonly rest: string;
}

/** Null when the words are a goal: they call nothing of the table. */
export function slashIn(text: string): Called | null {
  const line = text.trim();
  if (!line.startsWith("/")) return null;
  const body = line.slice(1);
  const found = SLASH.filter(({ name }) => new RegExp(`^${name}(?:\\s|$)`).test(body));
  const command = found.sort((a, b) => b.name.length - a.name.length)[0];
  if (command === undefined) return null;
  const rest = body.slice(command.name.length).trim();
  return { command, words: wordsIn(rest), rest };
}

/** Words as in a shell: what stands between quotes is one. */
function wordsIn(text: string): string[] {
  const found = text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g);
  return [...found].map(([, double, single, bare]) => double ?? single ?? bare ?? "");
}

/** What the message line calls a command of the command line. */
const TYPED = new Map(SLASH.map(({ name, from }) => [from?.name ?? name, name]));

/** Advice of the command line in the words that work here. What has no such word stays, and is for the shell. */
export function asTyped(text: string): string {
  const called = new RegExp(`\\b${BRAND.command} ([a-z]+(?: [a-z]+)*)`, "g");
  return text
    .replace(called, (whole, said: string) => {
      const words = said.split(" ");
      const names = words.map((_, at) => words.slice(0, at + 1).join(" "));
      const name = names.findLast((one) => COMMANDS.some((command) => command.name === one));
      const typed = name === undefined ? undefined : TYPED.get(name);
      return typed === undefined ? whole : `/${typed}${said.slice(name?.length)}`;
    })
    .replace(/(?<!\S)--(project|mode|model|effort|prefer|until|budget)\b(?!-)/g, "/$1");
}

export interface OwnText {
  readonly name: string;
  readonly description: string;
  readonly home: "project" | "own";
}
export interface Completion {
  readonly name: string;
  readonly takes: string;
  readonly summary: string;
}

/** Everything that `/` can begin. A text whose name is taken gets the name of its home before it. */
export function completionsOf(texts: readonly OwnText[]): Completion[] {
  const taken = new Set(SLASH.map(({ name }) => name.split(" ")[0]));
  const own = texts.map(({ name, description, home }) => {
    const isTwice = texts.some((other) => other.name === name && other.home !== home);
    return {
      name: taken.has(name) || isTwice ? `${home}:${name}` : name,
      takes: "",
      summary: `${description} (${home === "own" ? "your own" : "of the project"})`,
    };
  });
  return [...SLASH.map(({ name, takes, summary }) => ({ name, takes, summary })), ...own];
}

const keysOf = (keys: Readonly<Record<Act, string>>): readonly (readonly [string, string])[] => [
  ["Enter", "send. While a task works, it reads the words after its current step"],
  ["Tab", "while a task works: keep the words for after it. Else: complete a name"],
  ["Shift-Enter", "a new line. Ctrl-J and \\ before Enter do the same"],
  [keyName(keys.cancel), "stop the task. Once more: leave. Ctrl-C does the same"],
  [keyName(keys.suspend), "back to the shell when no task works here. fg brings this back"],
  [keyName(keys.changes), "open or close what was changed"],
  ["PageUp, PageDown", "read back and forth"],
  ["Up, Down", "what you have sent before"],
  ["y  n  l", "at a question: yes, no, look closer. Or 1, 2, 3"],
];

export function helpText(
  width: number,
  keys: Readonly<Record<Act, string>> = DEFAULTS.keys,
): string {
  const rows = (all: readonly (readonly [string, string])[]) => {
    const names = Math.max(...all.map(([name]) => cells(name))) + 2;
    if (width - names < 28)
      return all.flatMap(([name, says]) => [name, wrapped(says, width, "    ")]);
    return all.map(([name, says]) => {
      const [first = "", ...more] = wrapped(says, width - names).split("\n");
      return [name.padEnd(names) + first, ...more.map((line) => " ".repeat(names) + line)].join(
        "\n",
      );
    });
  };
  const commands = SLASH.map(({ name, summary }) => [`/${name}`, summary] as const);
  return [
    "Keys",
    ...rows(keysOf(keys)),
    "",
    "Commands",
    ...rows(commands),
    "",
    wrapped("Commands and skills of the project and of your own are sent by /NAME too.", width),
  ].join("\n");
}
