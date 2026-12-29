/** What the commands of the message line do beside the ones of the command line. */
import { randomUUID } from "node:crypto";
import { type ChangeKind, changeNotice } from "@harness/context";
import { askedChange } from "@harness/protocol";
import type { Preference } from "@harness/router";
import { effortFor, MOST_WISH_LETTERS, SessionTrees, ShortenWishes } from "@harness/runtime";
import { type Given, readArguments } from "../arguments.ts";
import type { Command } from "../command.ts";
import { context } from "../commands/context.ts";
import { fork } from "../commands/fork.ts";
import { models } from "../commands/models.ts";
import { resume } from "../commands/resume.ts";
import { run } from "../commands/run.ts";
import { sessionsExport } from "../commands/sessions-export.ts";
import { UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import { readNames } from "../names.ts";
import { isGoal } from "../review/goal.ts";
import { oneMoreIn, statesText } from "../review/until.ts";
import { shortId } from "../runs.ts";
import { contractText } from "../show/contract.ts";
import { familyLines, familyOf } from "../show/family.ts";
import { proposedJob } from "../show/proposed-job.ts";
import { answersOf, talkOf } from "../show/talk.ts";
import { placeLines, placesOf } from "../show/tree.ts";
import { effortIn, effortNote } from "../work/effort.ts";
import { taskWordsOf } from "../work/job-words.ts";
import type { ChosenModel } from "../work/provider.ts";
import * as decide from "./decide.ts";
import type { Desk } from "./desk.ts";
import { capsText, moneyCounts } from "./first.ts";
import { DETAILS, type Details, rememberTerminal } from "./settings.ts";
import { statusOf } from "./status.ts";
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

const ROOM = {
  en: {
    none: "this conversation has sent no request yet",
    nothing: "there is nothing to shorten yet",
    asked:
      "before the next request a summary takes the place of the oldest messages. All of them stay in the record",
    kept: "your words go into the summary as what you want kept",
    tooLong: `/compact keeps at most ${MOST_WISH_LETTERS} letters of what you want kept`,
  },
  el: {
    none: "αυτή η συνομιλία δεν έχει στείλει ακόμη αίτημα",
    nothing: "δεν υπάρχει τίποτα να συντομευτεί ακόμη",
    asked:
      "πριν από το επόμενο αίτημα μια περίληψη παίρνει τη θέση των παλιότερων μηνυμάτων. Όλα μένουν στο αρχείο",
    kept: "τα λόγια σου μπαίνουν στην περίληψη ως αυτό που θέλεις να μείνει",
    tooLong: `Το /compact κρατά το πολύ ${MOST_WISH_LETTERS} γράμματα για όσα θέλεις να μείνουν`,
  },
} as const;

/** About the conversation on the screen, and never about the last run of another one. */
export function contextOfTalk(desk: Desk): Promise<void> | void {
  const run = desk.task?.known?.runId ?? desk.view.runId;
  if (run === null || run === undefined) return desk.say(ROOM[languageOf(desk.env)].none);
  return page(desk, context, [run]);
}

const DETAILS_WORDS = {
  en: {
    takes: "/details takes more or less: /details more",
    now: (level: string) =>
      `details: ${level}. /details more shows the whole of each tool call and the hour before each message; /details less shows less`,
    set: (level: string) => `details: ${level}, and the program remembers it in terminal.json`,
  },
  el: {
    takes: "Το /details παίρνει more ή less: /details more",
    now: (level: string) =>
      `λεπτομέρειες: ${level}. Το /details more δείχνει όλη την κλήση κάθε εργαλείου και την ώρα πριν από κάθε μήνυμα· το /details less δείχνει λιγότερα`,
    set: (level: string) => `λεπτομέρειες: ${level}, και το πρόγραμμα το θυμάται στο terminal.json`,
  },
} as const;

/** `/details`: how much the lines tell. It is remembered in terminal.json; `/details` alone says what it is now. */
export async function details(desk: Desk, [typed]: Words): Promise<void> {
  const words = DETAILS_WORDS[languageOf(desk.env)];
  if (typed === undefined) return desk.view.note(words.now(desk.view.details));
  if (!(DETAILS as readonly string[]).includes(typed)) throw new UsageError(words.takes);
  const level = typed as Details;
  await desk.inTurnOfFile(() => rememberTerminal(desk.kernel.appHome, "details", level));
  desk.view.details = level;
  desk.view.note(words.set(level));
}

const VIM_WORDS = {
  en: {
    takes: "/vim takes on or off, or nothing for the other one",
    on: "the keys of vim are on: Esc goes to the commands, i back to writing. Ctrl-C stops the task. The program remembers it in terminal.json",
    off: "the keys of vim are off, and the program remembers it in terminal.json",
  },
  el: {
    takes: "Το /vim παίρνει on ή off, ή τίποτα για το άλλο από τα δύο",
    on: "τα πλήκτρα του vim άνοιξαν: το Esc πάει στις εντολές, το i πίσω στο γράψιμο. Το Ctrl-C σταματά την εργασία. Το πρόγραμμα το θυμάται στο terminal.json",
    off: "τα πλήκτρα του vim έκλεισαν, και το πρόγραμμα το θυμάται στο terminal.json",
  },
} as const;

/** `/vim`: the keys of vim in the line for words. It is remembered in terminal.json. */
export async function vim(desk: Desk, [typed, ...more]: Words): Promise<void> {
  const words = VIM_WORDS[languageOf(desk.env)];
  if (more.length > 0 || !["on", "off", undefined].includes(typed))
    throw new UsageError(words.takes);
  const isOn = typed === undefined ? !desk.view.vim : typed === "on";
  await desk.inTurnOfFile(() => rememberTerminal(desk.kernel.appHome, "vim", isOn));
  desk.view.vim = isOn;
  desk.view.note(isOn ? words.on : words.off);
}

/**
 * The same wish as the button of the page. The task that works now or the next one takes it before its next request. What
 * is typed after the name is what the person wants kept: it goes into the summary as their wish, and is bounded in length.
 */
export async function compact(desk: Desk, typed = ""): Promise<void> {
  const words = ROOM[languageOf(desk.env)];
  const wish = typed.trim();
  if ([...wish].length > MOST_WISH_LETTERS) throw new UsageError(words.tooLong);
  const { sessionId } = desk;
  if (sessionId === null || (desk.task === null && desk.view.runId === null))
    return desk.say(words.nothing);
  await new ShortenWishes(await desk.kernel.system(), sessionId).ask(randomUUID(), wish);
  desk.view.note(wish === "" ? words.asked : `${words.asked}. ${words.kept}`);
}

/** Words of the record and not of the screen, which cuts what is long. */
export async function copy(desk: Desk, [typed = "1"]: Words): Promise<void> {
  const words = COPY[languageOf(desk.env)];
  const back = /^[1-9]\d{0,3}$/u.test(typed) ? Number(typed) : null;
  if (back === null) throw new UsageError(words.takes);
  const { sessionId } = desk;
  if (sessionId === null) return desk.say(words.none);
  const answers = answersOf(await talkOf(await desk.kernel.system(), sessionId));
  const answer = answers[back - 1];
  if (answer === undefined)
    return desk.say(answers.length === 0 ? words.none : words.only(answers.length));
  const how = await desk.copy(answer);
  desk.view.note(words[how], how === "program" || how === "terminal" ? "quiet" : "warn");
}

const COPY = {
  en: {
    takes: "/copy takes the number of an answer, counted from the last one: /copy 2",
    none: "there is no answer yet",
    only: (count: number) =>
      `this conversation has only ${count === 1 ? "one answer" : `${count} answers`}`,
    program: "the answer is in the clipboard",
    terminal:
      "the terminal has the answer for its clipboard. If nothing comes when you paste, it does not allow that: /export FILE",
    too_long: "the answer is too long for the clipboard of a terminal: /export FILE",
    nowhere: "no clipboard can be reached from here: /export FILE",
  },
  el: {
    takes: "το /copy παίρνει τον αριθμό μιας απάντησης, από την τελευταία προς τα πίσω: /copy 2",
    none: "δεν υπάρχει απάντηση ακόμη",
    only: (count: number) =>
      `αυτή η συνομιλία έχει μόνο ${count === 1 ? "μία απάντηση" : `${count} απαντήσεις`}`,
    program: "η απάντηση είναι στο πρόχειρο",
    terminal:
      "το τερματικό πήρε την απάντηση για το πρόχειρό του. Αν δεν βγαίνει στην επικόλληση, δεν το επιτρέπει: /export FILE",
    too_long: "η απάντηση είναι πολύ μεγάλη για το πρόχειρο ενός τερματικού: /export FILE",
    nowhere: "κανένα πρόχειρο δεν είναι προσβάσιμο από εδώ: /export FILE",
  },
} as const;

/** The conversation on the screen. A name with spaces needs no quotes here. */
export function exportTalk(desk: Desk, file: string): Promise<void> | void {
  const { sessionId } = desk;
  if (sessionId === null) return desk.say(COPY[languageOf(desk.env)].none);
  return page(desk, sessionsExport, [sessionId, ...(file === "" ? [] : [file])], "export");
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
  const chosen = desk.facts?.model;
  if (chosen != null)
    return desk.view.note(
      `${NEXT[languageOf(desk.env)].model(name)}${effortThere(desk, chosen)}${costOf(desk, "model", chosen)}`,
    );
  const why = desk.facts?.modelProblem ?? "it cannot be used";
  desk.choices.model = before;
  await desk.look();
  desk.say(why);
}

/** The effort that somebody has chosen for another model before. For one that takes none it ends, or each task would be refused. */
function effortThere({ choices, env }: Desk, { info }: ChosenModel): string {
  const wanted = choices.effort;
  if (wanted === undefined) return "";
  const taken = effortFor(info.efforts, wanted);
  if (taken === wanted) return "";
  const words = NEXT[languageOf(env)];
  if (taken !== undefined) return words.lower(taken, wanted);
  choices.setEffort(undefined);
  return words.ends(wanted);
}

/** The way from here to another model or effort is a part of its price: whatever the server has read already, it reads again (plan §7.3). */
function costOf(desk: Desk, kind: ChangeKind, { info, isLocal }: ChosenModel): string {
  // Nothing was asked in this conversation yet.
  if (desk.view.runId === null) return "";
  const language = languageOf(desk.env);
  const { used } = desk.view.context;
  if (used === null) return NEXT[language].again;
  return `. ${changeNotice([kind], used, info, isLocal)[language]}`;
}

const NEXT = {
  en: {
    model: (name: string) => `the next tasks here are for ${name}. For good: /models use ${name}`,
    lower: (taken: string, wanted: string) =>
      `. It works with the effort ${taken}, because it does not take ${wanted}`,
    ends: (wanted: string) => `. It is told no effort: nobody has said that it takes ${wanted}`,
    again: ". The server reads the whole conversation again.",
    none: "no model is chosen yet",
    unknown: (name: string) => `nobody has said that ${name} takes an effort`,
    takes: (name: string, levels: string) => `${name} takes ${levels}`,
    now: (level: string) => `now ${level}`,
    byKind: "its profile decides by the kind of task",
    auto: "the next tasks here are done with the effort that the profile of the model says for the kind of task",
    effort: (level: string) => `the next tasks here are done with the effort ${level}`,
    already: (level: string) =>
      `Nothing changes: the next tasks here are already done with the effort ${level}`,
    because: (name: string, wanted: string) => `, because ${name} does not take ${wanted}`,
  },
  el: {
    model: (name: string) =>
      `οι επόμενες εργασίες εδώ είναι για το ${name}. Για πάντα: /models use ${name}`,
    lower: (taken: string, wanted: string) =>
      `. Δουλεύει με προσπάθεια ${taken}, γιατί δεν παίρνει ${wanted}`,
    ends: (wanted: string) =>
      `. Δεν του λέγεται καμία προσπάθεια: κανείς δεν έχει πει ότι παίρνει ${wanted}`,
    again: ". Ο server διαβάζει ξανά όλη τη συνομιλία.",
    none: "δεν έχει επιλεγεί μοντέλο ακόμη",
    unknown: (name: string) => `κανείς δεν έχει πει ότι το ${name} παίρνει προσπάθεια`,
    takes: (name: string, levels: string) => `το ${name} παίρνει ${levels}`,
    now: (level: string) => `τώρα ${level}`,
    byKind: "αποφασίζει το προφίλ του από το είδος της εργασίας",
    auto: "οι επόμενες εργασίες εδώ γίνονται με την προσπάθεια που λέει το προφίλ του μοντέλου για το είδος της εργασίας",
    effort: (level: string) => `οι επόμενες εργασίες εδώ γίνονται με προσπάθεια ${level}`,
    already: (level: string) =>
      `Τίποτα δεν αλλάζει: οι επόμενες εργασίες εδώ γίνονται ήδη με προσπάθεια ${level}`,
    because: (name: string, wanted: string) => `, γιατί το ${name} δεν παίρνει ${wanted}`,
  },
} as const;

export async function effort(desk: Desk, [word]: Words): Promise<void> {
  const words = NEXT[languageOf(desk.env)];
  const model = desk.facts?.model;
  if (model == null) return desk.say(desk.facts?.modelProblem ?? words.none);
  const { efforts } = model.info;
  if (word === undefined) {
    const { effort: said } = desk.choices;
    if (efforts === undefined) return desk.say(words.unknown(model.name));
    const now = said === undefined ? words.byKind : words.now(said);
    return desk.view.note(`${words.takes(model.name, efforts.join(", "))}: ${now}`);
  }
  const wanted =
    word === "auto" ? undefined : effortIn(readArguments(run, ["--effort", word, "x"]));
  // Refuses the wish for a model that takes none.
  if (wanted !== undefined) effortNote(model, wanted);
  // The same level said again changes nothing, so no cost is told for it.
  const unchanged = wanted !== undefined && wanted === desk.choices.effort;
  desk.choices.setEffort(wanted);
  const taken = wanted === undefined ? undefined : effortFor(efforts, wanted);
  if (unchanged) return desk.view.note(words.already(taken ?? wanted));
  const how =
    wanted === undefined || taken === undefined
      ? words.auto
      : `${words.effort(taken)}${taken === wanted ? "" : words.because(model.name, wanted)}`;
  desk.view.note(`${how}${costOf(desk, "effort", model)}`);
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

/** About the next task that begins with words from this line. Without words it shows how each condition of the task on the screen stands. */
export function until(desk: Desk, rest: string): void {
  const words = rest.trim();
  const { until: before } = desk.choices;
  const more = before === null ? null : oneMoreIn(words);
  if (words === "off") desk.choices.until = null;
  else if (more !== null) desk.choices.setUntil(`${before}\n${more}`);
  else if (words !== "") desk.choices.setUntil(words);
  else {
    const contract = desk.task?.known?.contract ?? desk.choices.last?.contract;
    if (contract !== undefined && isGoal(contract))
      desk.view.page(
        "the task on the screen is done when",
        statesText(contract.acceptance_checks, desk.view.checked),
      );
  }
  const { until: condition } = desk.choices;
  desk.view.note(
    condition === null
      ? "the next task has no condition of its own. /until CONDITION says when it is done, and /until and CONDITION adds one"
      : `the next task that you begin here is done when: ${condition.replaceAll("\n", "; and ")}`,
  );
}

export async function budget(desk: Desk, words: Words): Promise<void> {
  if (words.length > 0) {
    desk.choices.setBudget(words);
    await desk.look();
  }
  const model = desk.facts?.model ?? null;
  const hasPrice = model === null || moneyCounts(model);
  desk.view.note(`each next task may use ${capsText(desk.choices.caps, hasPrice)}`);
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

export async function status(desk: Desk): Promise<void> {
  desk.view.page("status", await statusOf(desk));
}

/** `/tree`: the places where this conversation forked or went back, one line each, with the way on from each. Nothing is changed. */
export async function tree(desk: Desk): Promise<void> {
  const session_id = desk.sessionId;
  if (session_id === null)
    throw new UsageError("there is no conversation here yet. Give a task first");
  const system = await desk.kernel.system();
  const places = placesOf(await new SessionTrees(system).read(session_id));
  const family = await familyOf(system, session_id);
  const about = { here: session_id, names: await readNames(desk.kernel.appHome) };
  for (const line of familyLines(family, about)) desk.say(line);
  for (const line of placeLines(places, family.kin.length > 0)) desk.say(line);
}

export async function goTo(desk: Desk, typed: string): Promise<void> {
  if (typed === "") throw new UsageError("which one? /sessions shows them with their names");
  mustBeFree(desk);
  await desk.goTo(typed);
}

export async function name(desk: Desk, typed: string): Promise<void> {
  if (typed !== "") await desk.setName(typed === "--remove" ? null : typed);
  const now = desk.place?.name ?? null;
  desk.view.note(
    now === null ? "this conversation has no name" : `this conversation is called ${now}`,
  );
}

/** `/warnings`: the warnings that this screen has shown, once more. A conversation that is left or gone has none of them. */
export function warnings(desk: Desk): void {
  const texts = desk.view.blocks.flatMap((block) =>
    block.kind === "note" && block.tone === "warn" ? [block.text] : [],
  );
  if (texts.length === 0) desk.view.note("no warning in this conversation");
  else desk.view.page("warnings", texts.join("\n"));
}

export async function newConversation(desk: Desk): Promise<void> {
  mustBeFree(desk);
  await desk.leaveConversation();
}
