/** What the commands of the message line do beside the ones of the command line. */
import { askedChange } from "@harness/protocol";
import type { Preference } from "@harness/router";
import { type Given, readArguments } from "../arguments.ts";
import type { Command } from "../command.ts";
import { fork } from "../commands/fork.ts";
import { models } from "../commands/models.ts";
import { resume } from "../commands/resume.ts";
import { UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { shortId } from "../runs.ts";
import { contractText } from "../show/contract.ts";
import { proposedJob } from "../show/proposed-job.ts";
import { taskWordsOf } from "../work/job-words.ts";
import * as decide from "./decide.ts";
import type { Desk } from "./desk.ts";
import { capsText } from "./first.ts";
import { MODE_NAMES } from "./strip.ts";
import { answer } from "./task.ts";

type Words = readonly string[];

/** What a command of the command line says, as a page. */
export async function page(
  desk: Desk,
  command: Command,
  words: Words,
  title = command.name,
): Promise<void> {
  const given: Given = readArguments(command, words);
  await desk.command(async (stop) => {
    const paper = desk.paper("human", stop);
    try {
      await command.run(paper.invocation(given));
    } finally {
      if (paper.text.trim() !== "") desk.view.page(title, paper.text);
    }
  });
}

/** Without a run it is about the one on the screen. */
export const pageOfRun = (desk: Desk, command: Command, words: Words): Promise<void> =>
  page(desk, command, isRunNamed(words) ? words : [desk.runInSight, ...words]);

const isRunNamed = ([first]: Words): boolean => first !== undefined && !first.startsWith("-");

export async function mode(desk: Desk, [word]: Words): Promise<void> {
  if (word !== undefined) {
    desk.choices.setMode(word);
    await desk.look();
  }
  desk.view.note(`the mode of the next task is ${MODE_NAMES[desk.choices.mode]}`);
}

export async function model(desk: Desk, [name]: Words): Promise<void> {
  if (name === undefined) return page(desk, models, []);
  const before = desk.choices.named;
  desk.choices.model = name;
  await desk.look();
  if (desk.facts?.model != null)
    return desk.view.note(`the next tasks here are for ${name}. For good: /models use ${name}`);
  const why = desk.facts?.modelProblem ?? "it cannot be used";
  desk.choices.model = before;
  await desk.look();
  desk.say(why);
}

export async function prefer(desk: Desk, [word]: Words): Promise<void> {
  if (word !== undefined) {
    desk.choices.setPreference(word);
    await desk.look();
  }
  desk.view.note(`the next tasks are done ${WAYS[desk.choices.preference]}`);
}

const WAYS: Readonly<Record<Preference, string>> = {
  economy: "as cheaply as possible",
  balanced: "as soon as possible",
  thorough: "with more checks",
};

/** About the next task that begins with words from this line. */
export function until(desk: Desk, rest: string): void {
  const words = rest.trim();
  if (words === "off") desk.choices.until = null;
  else if (words !== "") desk.choices.setUntil(words);
  const { until: condition } = desk.choices;
  desk.view.note(
    condition === null
      ? "the next task has no condition of its own. /until CONDITION says when it is done"
      : `the next task that you begin here is done when: ${condition}`,
  );
}

export async function budget(desk: Desk, words: Words): Promise<void> {
  if (words.length > 0) {
    desk.choices.setBudget(words);
    await desk.look();
  }
  const isLocal = desk.facts?.model?.isLocal ?? false;
  desk.view.note(`each next task may use ${capsText(desk.choices.caps, isLocal)}`);
}

export async function background(desk: Desk, [word]: Words): Promise<void> {
  desk.choices.setBackground(word ?? "on");
  await desk.look();
  desk.view.note(
    desk.choices.isBackground
      ? "the next tasks work in the background: they go on when this screen is closed"
      : "the next tasks work here: they stop when this screen is closed",
  );
}

export function plan(desk: Desk): void {
  const contract = desk.task?.known?.contract ?? desk.choices.last?.contract;
  if (contract === undefined) desk.say("there is no task yet");
  else desk.view.page("what the task may do", contractText(contract, desk.front.look()));
}

export function diff(desk: Desk, path: string): void {
  const names = desk.view.files.map((file) => file.path);
  if (names.length === 0) desk.say("no task has changed a file here");
  else if (path === "" || names.includes(path)) desk.front.toggleChanges(path === "" ? null : path);
  else desk.say(`there is no change with this name. There are: ${names.join(", ")}`);
}

/** A conversation belongs to its project, so another project begins another one. */
export async function project(desk: Desk, folder: string): Promise<void> {
  const here = desk.facts?.project?.ref;
  if (folder === "") {
    if (here === undefined) return desk.say("no project yet. /project FOLDER names one");
    return desk.view.note(`the project is ${here.display_name}, in ${here.root}`);
  }
  mustBeFree(desk);
  const { display_name, root } = await desk.moveTo(folder);
  desk.view.note(`the next tasks are for ${display_name}, in ${root}`);
}

/** One conversation at a time is on the screen. */
function mustBeFree(desk: Desk): void {
  if (desk.task !== null) throw new UsageError("a task works here. /stop ends it");
}

export async function goOnWith(desk: Desk, words: Words): Promise<void> {
  mustBeFree(desk);
  const id = await desk.runNamed(isRunNamed(words) ? words[0] : undefined);
  const more = isRunNamed(words) ? words.slice(1) : words;
  const detach = desk.choices.isBackground ? ["--detach"] : [];
  const given = readArguments(resume, [id, ...more, ...detach]);
  await desk.works(null, (on) => resume.run({ ...on, given }));
}

export async function watch(desk: Desk, [word]: Words): Promise<void> {
  mustBeFree(desk);
  await desk.follow(await desk.runNamed(word));
}

/** A question of any run, also of one that works in another terminal. A change of the harness is shown whole, and stands behind the runs. */
export async function approve(desk: Desk, [code]: Words): Promise<void> {
  const owner = await desk.kernel.owner();
  const { questions } = await owner.call("trust.approval_list", {});
  const wanted = code?.toUpperCase();
  const kept =
    wanted === undefined
      ? (questions.find(({ approval }) => askedChange(approval) === null) ?? questions[0])
      : questions.find(({ short_code }) => short_code === wanted);
  if (kept === undefined)
    return desk.say(`no question${wanted === undefined ? "" : ` ${wanted}`} waits`);
  const change = askedChange(kept.approval);
  if (change !== null) return decide.approve(desk, [change]);
  const language = languageOf(desk.env);
  const yes = await answer(desk.kernel, kept, desk.ask, language);
  const job = proposedJob(kept);
  if (yes === "over") desk.say("this question needs no answer any more");
  else if (yes === null) desk.say("nothing was decided. The question still waits");
  else if (yes && job !== null) desk.view.note(taskWordsOf(language).saved(job), "good");
  else desk.view.note(yes ? "allowed once" : "refused", yes ? "good" : "bad");
}

export async function forkOf(desk: Desk, words: Words): Promise<void> {
  mustBeFree(desk);
  const given = readArguments(fork, isRunNamed(words) ? words : [desk.runInSight, ...words]);
  const paper = desk.paper("json", new AbortController().signal);
  await fork.run(paper.invocation(given));
  const made = JSON.parse(paper.text) as {
    readonly session_id: string;
    readonly parent: { readonly turn: number; readonly run_id: string };
    readonly gaps: readonly string[];
  };
  await desk.goTo(made.session_id);
  const { turn } = made.parent;
  const from = `turn ${turn} of ${shortId(made.parent)}`;
  desk.view.note(`a conversation of its own, from ${from}. No approval came along`, "good");
  for (const gap of made.gaps) desk.say(gap);
}

export async function newConversation(desk: Desk): Promise<void> {
  mustBeFree(desk);
  await desk.leaveConversation();
}
