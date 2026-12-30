/** Works on a run that has begun, and shows it: at the terminal of a person, for a program, or for nobody but the record. */
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Brought } from "@harness/acp";
import { CONTEXT_FLAGS } from "@harness/context";
import { readOwn, readProject } from "@harness/importers";
import { Cancelled, type TaskContract } from "@harness/runtime";
import { Person } from "../ask.ts";
import type { Invocation } from "../command.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { inRun } from "../kernel-start.ts";
import { readModels } from "../models/settings.ts";
import type { GoalAround } from "../review/goal.ts";
import { shortId } from "../runs.ts";
import { askedText, choiceOf } from "../show/asked.ts";
import { filesText, hasMore } from "../show/asked-files.ts";
import { EventLines } from "../show/events.ts";
import { rowsText } from "../show/question.ts";
import { receiptText } from "../show/receipt.ts";
import { secondLookText } from "../show/team.ts";
import { describedIn } from "../team/described.ts";
import type { Around } from "../team/hands.ts";
import { Helpers } from "../team/helpers.ts";
import { lead } from "../team/lead.ts";
import { type LookOptions, oneLook } from "../team/one-look.ts";
import { type SecondLook, secondLook } from "../team/second-look.ts";
import { inTurn } from "../team/sitting.ts";
import { historyOf, pause } from "./again.ts";
import { draftRule, keepDraft } from "./always.ts";
import { alwaysWordsOf } from "./always-words.ts";
import { digestsOf, readsAnew } from "./anew.ts";
import { writeAnswer } from "./answer-file.ts";
import { PersonsWord, type Sitting } from "./approver.ts";
import { type WorkOptions, type WorkResult, work } from "./assemble.ts";
import { pipedText } from "./attach.ts";
import type { AnswerFile, Job } from "./begin.ts";
import { flagsFor, isOn } from "./flags.ts";
import { askFolder, type FolderWord, folderWord, homeOf } from "./folder-gate.ts";
import { folderWordsOf } from "./folder-words.ts";
import { hookFoldersLive } from "./hook-places.ts";
import { type LearnPlace, learnAfter } from "./learn.ts";
import { quietly } from "./learn-lines.ts";
import { leaveCopyOf } from "./leave-copy.ts";
import { LimitWaits } from "./limit-wait.ts";
import { rulesMustCount } from "./own-rules.ts";
import { personaFileFor } from "./persona.ts";
import { chooseModel, type KnownModel, meet } from "./provider.ts";
import { tellOfRise } from "./rise.ts";
import { styleFor } from "./style.ts";
import { goesOverAtLimit, takeoverAfter } from "./takeover.ts";
import { TaskServers } from "./task-servers.ts";
import { useOfTask } from "./task-use.ts";

/** The signs with which a line says by itself what it is. */
const MARKED = /^[?!✗✓→] /u;

type Lines = Pick<EventLines, "show" | "endText">;

/** A surface that draws, such as the terminal interface. It shows the events itself and has its own way to ask. */
export interface Stage extends Lines {
  /** The run is there, and nothing of it has happened yet. */
  begins(job: Job): Promise<void>;
  /** The run has ended, and another model goes on with the task. */
  goesOver(notice: string): Promise<void>;
  /** The servers of the task, for a person who wants to see or to switch one while it works. */
  hasServers?(servers: TaskServers): void;
  /** The task has its result, and this is what the harness still does of its own. Whatever the person does next ends it. */
  afterwards(work: Afterwards): void;
  readonly sitting: Sitting;
  /** The run whose words stand in the line of the person again. */
  readonly takenBack?: string | null;
  /** What the editor of the person has sent along with their words. */
  readonly brought?: readonly Brought[];
}

/** What the surface of a task says about the one before it. The command line says nothing: its words were never in a line of ours. */
export const takenBackIn = (on: object): string | null =>
  (on as { readonly stage?: Stage }).stage?.takenBack ?? null;

export type Afterwards = (signal: AbortSignal) => Promise<void>;

/** `run` and `resume` hand on what they were called with, so a stage reaches this place through them. */
type Surface = Pick<Invocation, "io" | "output" | "kernel" | "look" | "assigned"> & {
  readonly stage?: Stage;
  /** What a program gets beside the receipt. */
  readonly more?: object;
};

/**
 * Works until the task has its end. When another model takes it over, that is said, and its run follows at once: `follows` hears which one it is.
 */
export async function attend(
  surface: Surface,
  first: Job,
  follows: (run: Job["grant"]["run"]) => void = () => undefined,
): Promise<ExitCode> {
  const { io, output, kernel, look, stage } = surface;
  const system = await kernel.system();
  // What the task may wait is counted once, whoever goes on with it.
  const { waits = new LimitWaits(first.waitForLimitMs) } = surface.assigned ?? {};
  const task = { ...ofTask(first), waits };
  stage?.hasServers?.(task.servers);
  for (let job = first; ; ) {
    const { result, model } = await oneRun(surface, job, task);
    await tellOfRise(system, job, output, look);
    // Each agent of a task has asked every other model that could go on with its work.
    const next =
      job.team === undefined
        ? await takeoverAfter(system, job, result.receipt, io.interrupted)
        : null;
    if (next === null || "why" in next || io.interrupted.aborted) {
      if (next !== null && "why" in next)
        output.note(look.quiet(`· nobody takes over: ${next.why}`));
      const { receipt } = result;
      // Whoever only looks at the work has no check, so nothing of the folder starts there.
      const around = await aroundOf(surface, job, task, null);
      const seen = await secondLook({
        ...{ around, env: io.env, system, job, model, receipt, signal: io.interrupted },
      });
      const exit = await tell(surface, job.grant.run.run_id, result, seen, {
        timeoutMs: job.timeoutMs,
        answerTo: first.answerTo,
        advice: adviceOf(job.grant.run.contract.mode, task.word),
      });
      // The task has its result and its exit code now, and nothing that follows changes them.
      if (!io.interrupted.aborted && first.allOff !== true) await learnFrom(surface, first, model);
      // On a screen the conversation goes on in its copy.
      if (stage === undefined && (await leaveOwnCopy(surface, first.grant.run)))
        output.note(look.quiet("· nothing was changed, so its copy is gone again"));
      return exit;
    }
    // The receipt of a run that is not the last one is no result of the command, and its record keeps it.
    if (stage !== undefined) await stage.goesOver(next.notice);
    else {
      if (output.form === "human")
        output.text(receiptText(result.receipt, look, result.nearLimits));
      output.note(look.warn(`→ ${next.notice}`));
    }
    await pause(next.waitMs, io.interrupted);
    job = next.job;
    follows(job.grant.run);
  }
}

/** Takes away the copy that was made for this task when nothing was changed in it. True: it is gone. */
async function leaveOwnCopy(
  { kernel, io }: Surface,
  { run_id, session_id, contract }: Job["grant"]["run"],
): Promise<boolean> {
  const { root: folder } = contract.project;
  // A copy that an earlier task of the conversation has left has something in it.
  if (basename(folder) !== shortId({ run_id })) return false;
  const around = { appHome: kernel.appHome, env: io.env };
  return leaveCopyOf(await kernel.system(), { session_id, folder }, around);
}

/** The words with which the task began are looked at once, when it is over: another model that took it over brought none of the person. */
async function learnFrom(surface: Surface, first: Job, model: KnownModel): Promise<void> {
  const { io, output, kernel, look, stage } = surface;
  const { session_id, project, goal } = first.grant.run.contract;
  const place: LearnPlace = {
    appHome: kernel.appHome,
    project: { project_id: project.project_id, root: project.root },
    model: { model_id: model.info.id, provider_id: model.provider.id },
    trial: { env: io.env, look, note: quietly(output, look) },
  };
  const task = { session_id, goal, undone: first.undone };
  const learn: Afterwards = (signal) => learnAfter(kernel, place, task, signal);
  if (stage === undefined) await learn(io.interrupted);
  else stage.afterwards(learn);
}

/** What all runs of a task have together, whoever does them. */
export interface OfTask {
  readonly word: PersonsWord;
  readonly waits: LimitWaits;
  readonly servers: TaskServers;
}

export const ofTask = (job: Job): OfTask => ({
  word: new PersonsWord(),
  waits: new LimitWaits(job.waitForLimitMs),
  servers: new TaskServers(job.withoutServers),
});

/** What a run and every agent below it get from this surface. */
async function aroundOf(
  surface: Surface,
  job: Job,
  { word, waits, servers }: OfTask,
  folder: FolderWord | null,
  lines?: Lines,
): Promise<Around> {
  const { io, output, kernel, look, stage } = surface;
  const { appHome } = kernel;
  const { preference, effort, patienceMs, reviewer, parts, allOff, webNow, staysHome, origin } =
    job;
  const { setOnce } = job;
  const shown = lines ?? stage ?? new EventLines(output, look, false);
  const sitting = sittingIn(surface, shown);
  return {
    ...{
      appHome,
      own: await readOwn(appHome),
      hookFolders: await hookFoldersLive(kernel, appHome),
    },
    asking: {
      ...{ owner: () => kernel.owner(), sitting, look, patienceMs, word },
      always: {
        draft: (shell, signal) =>
          draftRule(
            {
              ...{ appHome, env: io.env, folder: job.grant.run.contract.project.root },
              ...{ language: look.language, signal },
            },
            shell,
          ),
        keep: (draft) => keepDraft({ appHome, language: look.language }, draft),
      },
    },
    // A note that begins with a mark of its own, such as a question, gets no second one.
    note: (text) =>
      output.note(MARKED.test(stripVTControlCharacters(text)) ? text : look.quiet(`· ${text}`)),
    ...{ waits, servers },
    ...(folder === null ? {} : { folder }),
    ...(preference === undefined ? {} : { preference }),
    ...(effort === undefined ? {} : { effort }),
    ...(setOnce === undefined ? {} : { setOnce }),
    ...(reviewer === undefined ? {} : { reviewer }),
    ...(parts === undefined ? {} : { parts }),
    ...(allOff === undefined ? {} : { allOff }),
    ...(webNow === undefined ? {} : { webNow }),
    ...(staysHome === undefined ? {} : { staysHome }),
    ...(origin === undefined ? {} : { origin }),
  };
}

/** Somebody who has not done the work says whether the rest of an end condition is met. */
function goalOf(
  { around, env, system, job }: Pick<LookOptions, "around" | "env" | "system"> & { job: Job },
  worker: string,
): GoalAround {
  const { grant, reviewer: planner = worker, testsBefore: before } = job;
  return {
    ...(before === undefined ? {} : { before }),
    async ask(step, signal) {
      const at = { around, env, system, lead: grant.run, worker, planner };
      const { outcome, why, answer } = await oneLook(at, step, signal);
      if (outcome === "done") return { model: planner, text: answer };
      return { problem: (why ?? "it did not come to its end").replaceAll("_", " ") };
    },
  };
}

/** One run from here to its end, without what a task has around it: no other model takes it over, and nobody looks at it a second time. */
export async function oneRun(
  surface: Surface,
  job: Job,
  task: OfTask,
): Promise<{ readonly result: WorkResult; readonly model: KnownModel }> {
  const { io, output, kernel, look, stage } = surface;
  const { run } = job.grant;
  const { run_id, contract } = run;
  const { appHome } = kernel;
  const system = await kernel.system();
  await stage?.begins(job);

  // The run is there already. Whoever stops now waits for a moment, and then the run is cancelled and has its record.
  const lines = stage ?? new EventLines(output, look, false);
  const { language } = look;
  const root = await homeOf(system, contract);
  // A task that begins on the command line has asked already. The next one on a screen, and one that goes on, begin here.
  const here = sittingIn(surface, lines);
  if (here?.decide !== undefined) {
    const { mode, acceptance_checks: checks } = contract;
    const { interrupted: signal } = io;
    await askFolder({
      ...{ appHome, root, mode, checks, sitting: here, language, signal },
      note: () => undefined,
    });
  }
  const folder = await folderWord({ appHome, root, contract, language });
  const setup = folder.allowed(await readProject(contract.project.root));
  const plain = await aroundOf(surface, job, task, folder, lines);
  // The run and its helpers can ask at the same time, and one person sits here.
  const asking = { ...plain.asking, sitting: inTurn(plain.asking.sitting) };
  // Another model that may go on is no reason to wait, unless the person has said that this one waits.
  const { waits: mayWait, ...rest } = { ...plain, asking };
  const isLeft = job.waitForLimitMs === undefined && goesOverAtLimit(job);
  const around: Around = isLeft || mayWait === undefined ? rest : { ...rest, waits: mayWait };
  const { note } = around;
  const asked = new AbortController().signal;
  const model = await meet(chooseModel(await readModels(appHome), job.model), asked);
  if (model.hint !== null && job.after === null) note(model.hint);
  for (const text of model.notes) note(text);
  const { own } = around;
  if (folder.isOff) note(folderWordsOf(language).isOff);
  // A trial and a baseline measure the harness, and not the helpers of the person.
  const described =
    job.allOff === true || job.parts !== undefined
      ? []
      : await describedIn({ appHome, project: contract.project, file: await readModels(appHome) });
  for (const { path, text } of [...setup.notes, ...own.notes]) note(`${path}: ${text}`);
  const switches = await flagsFor(system, job);
  const staysShort = isOn(CONTEXT_FLAGS.kept_summary.flag_id, model.info.id, switches);
  const shortFor = staysShort ? { shortFor: job.model } : {};
  const history = await historyOf(system, job.grant.run, { ...job, ...shortFor });
  const costs = await readsAnew(system, job, digestsOf(own, setup), language);
  // A price is said only of a run that can begin.
  if (costs.length > 0) await rulesMustCount(system, { appHome, run_id, language });
  for (const text of costs) note(text);

  const stop = new AbortController();
  const cancel = () => stop.abort(new Cancelled("user_cancelled"));
  if (io.interrupted.aborted) cancel();
  io.interrupted.addEventListener("abort", cancel, { once: true });

  const shown = new AbortController();
  const following = (async () => {
    for await (const event of system.follow(run_id, run.last_seq, { signal: shown.signal }))
      lines.show(event);
  })();
  // The record is what counts. Whoever cannot see it any more is told, and the work goes on.
  const watching = following.catch((error: unknown) => {
    if (!shown.signal.aborted) note(`the run cannot be shown any more: ${String(error)}`);
  });
  let result: WorkResult;
  try {
    const options: WorkOptions = {
      ...{ ...around, grant: job.grant, model, signal: stop.signal },
      // Only the run that speaks with the person has it. It is not a part of `around`, which each agent below the run gets too.
      persona: await personaFileFor(appHome, io.env),
      style: await styleFor(appHome, io.env, run.session_id, note),
      env: io.env,
      setup: job.hasServers ? setup : { ...setup, servers: [] },
      own: job.hasServers ? own : { ...own, servers: [] },
      snapshots: job.snapshots !== false,
      attachments: job.attachments !== false,
      brought: [
        ...(stage?.brought ?? []),
        ...(job.piped === undefined ? [] : [pipedText(job.piped)]),
      ],
      helpers: (own) =>
        new Helpers(own, {
          ...{ around, env: io.env, worker: model.name, described },
          advisor: job.advisor,
        }),
      ...(job.advisor === undefined ? {} : { advisor: job.advisor }),
      ...(job.asHelper === undefined ? {} : { asHelper: job.asHelper }),
      ...(job.asksAway === undefined ? {} : { asksAway: job.asksAway }),
      goal: goalOf({ around, env: io.env, system, job }, model.name),
      ...(job.answerSchema === undefined ? {} : { answerSchema: job.answerSchema }),
      ...(history === null ? {} : { history }),
      ...(job.goalMessage === undefined ? {} : { goalMessage: job.goalMessage }),
      ...(job.asksNobody === undefined ? {} : { asksNobody: job.asksNobody }),
      ...(job.route?.from === undefined ? {} : { from: job.route.from }),
    };
    const { team: given, route, planner = model.name } = job;
    result =
      given === undefined
        ? await work(options)
        : await lead({
            ...{ work: options, env: io.env, given, planner },
            ...(route === undefined ? {} : { route }),
          });
    await watching;
  } catch (error) {
    throw inRun(error, shortId({ run_id }));
  } finally {
    shown.abort();
    io.interrupted.removeEventListener("abort", cancel);
  }
  lines.endText();
  return { result, model };
}

/** Whoever sits at this surface, or null. `lines` are what a question comes between. */
export function sittingIn(
  surface: Pick<Surface, "io" | "output" | "look" | "stage">,
  lines: Pick<Lines, "endText">,
): Sitting | null {
  return surface.stage?.sitting ?? (hasPerson(surface.io) ? sittingAt(surface, lines) : null);
}

const allLines = {
  en: "l shows every line, and then you are asked again",
  el: "το l δείχνει όλες τις γραμμές, και μετά ρωτάει ξανά",
} as const;

const onceOf = (count: number): string =>
  count === 1 ? "Allow this once?" : `Allow these ${count} once?`;

/** One question after the other at this terminal. Between them the keyboard belongs to the terminal, so Ctrl-C stops the run. */
function sittingAt(
  { io, output, look }: Pick<Surface, "io" | "output" | "look">,
  lines: Pick<Lines, "endText">,
): Sitting {
  const words = alwaysWordsOf(look.language);
  return {
    async ask(text, signal, { always, files, others }) {
      const person = new Person(io);
      const once = onceOf(1 + others.length);
      try {
        lines.endText();
        output.note(text);
        while (files !== null && hasMore(files)) {
          output.note(look.quiet(allLines[look.language ?? "en"]));
          const said = await person.yesOrAll(once, signal);
          if (said !== "all") return said;
          output.note(filesText(files, look));
        }
        if (always === undefined) return await person.yesToThis(once, signal);
        output.note(rowsText([[words.always, words.offer(always)]], look));
        return await person.yesOrAlways(once, signal);
      } finally {
        person.close();
      }
    },
    async decide({ title, rows }, signal) {
      const person = new Person(io);
      try {
        lines.endText();
        output.note(rowsText(rows, look));
        return await person.yesToThis(title, signal);
      } finally {
        person.close();
      }
    },
    async words(asked, signal) {
      const person = new Person(io);
      try {
        lines.endText();
        output.note(askedText(asked, look));
        const typed = await person.line("Your answer, or Enter for none: ", signal);
        return typed === null ? null : choiceOf(asked, typed);
      } finally {
        person.close();
      }
    },
  };
}

const RULES = "config/rules.toml";

/** What would have spared the question that nobody has answered. What does not hold for it is not said: no rule allows a push, and none counts in the mode `ask`. */
function adviceOf(mode: TaskContract["mode"], { spared }: PersonsWord): string {
  const { command, file } = spared;
  const isAsk = mode === "ask" && (command || file);
  return [
    ...(isAsk
      ? [
          `With --mode accept-edits the files of the project need no question${command ? `, and a rule in ${RULES} allows a command from now on. In the mode ask no rule does` : ""}`,
        ]
      : []),
    ...(command && !isAsk ? [`A rule in ${RULES} allows such a command from now on`] : []),
    "With --wait-minutes N a run waits for your answer from another terminal",
  ].join(". ");
}

async function tell(
  { output, kernel, look, io, more }: Surface,
  run_id: string,
  result: WorkResult,
  seen: SecondLook | null,
  {
    timeoutMs,
    answerTo,
    advice,
  }: {
    readonly timeoutMs: number | undefined;
    readonly answerTo: AnswerFile | undefined;
    readonly advice: string;
  },
): Promise<ExitCode> {
  const { receipt, unanswered, refused, answer, nearLimits } = result;
  const system = await kernel.system();
  const run = await system.call("run.get", { run_id });
  if (output.form !== "jsonl") {
    // For a program the answer is in the same value. A person has read it while it came.
    const second_look = seen === null ? {} : { second_look: seen };
    const task = output.form === "json" ? { task: await useOfTask(system, run_id) } : {};
    const near = { near_limits: nearLimits };
    output.result({ ...receipt, answer, ...near, ...task, ...more, ...second_look }, () =>
      receiptText(receipt, look, nearLimits),
    );
  }
  const isKept = answerTo === undefined || (await writeAnswer(answerTo, answer, { output, look }));
  if (seen !== null) output.note(secondLookText(seen, look));
  if (refused !== null) output.note(look.warn(`a hook refused this: ${refused}`));
  if (io.interrupted.aborted) return EXIT.interrupted;
  const exit = exitOfRun(run);
  if (timeoutMs !== undefined && exit === EXIT.budgetExhausted && run.state_reason === "time_limit")
    output.note(look.quiet(`· the time of --timeout is over (${timeoutMs / 60_000} min)`));
  if (unanswered > 0 && exit !== EXIT.reconcile) {
    output.note(
      look.warn(
        `? ${unanswered === 1 ? "one question" : `${unanswered} questions`} of this run had no answer, so it did less than it wanted. ${advice}`,
      ),
    );
    // A run that has left its work undone for this has the same number, and says so in its record (`undoneBy`).
    if (exit !== EXIT.success) return EXIT.personNeeded;
  }
  // A program would read a file that is not the answer, or none.
  return exit === EXIT.success && !isKept ? EXIT.unavailable : exit;
}
