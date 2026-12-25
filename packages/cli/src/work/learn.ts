/**
 * Learning from the words of the person (plan §9.2): what the learner needs from this program, and nothing more. When a task is over
 * it looks at the newest message of its conversation, before a new run it asks what the person has taken back, and `learn`
 * answers for the person. The learner decides what counts. What it proposes waits for the yes of the person (`learn yes`).
 */
import { readProject } from "@harness/importers";
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  type Learned,
  type LearnedCode,
  Learner,
  type LearnerDeps,
  learningIsOn,
  type SkillDesk,
} from "@harness/runtime";
import { byForm } from "@harness/tools";
import { codeOf } from "../cause.ts";
import type { Language } from "../history/language.ts";
import type { LearnWords } from "../history/learn-words.ts";
import { wordsIn } from "../history/words.ts";
import type { Output } from "../output.ts";
import { memoryProgram } from "../parts/skill.ts";
import { hung, type Look } from "../show/look.ts";
import { storedFlags } from "./flags.ts";
import { roomFor, TRIAL_CAPS, type Trial } from "./room.ts";

type FeatureFlag = Awaited<ReturnType<typeof storedFlags>>[number];

/** The project and the model that a lesson is about, and the surface that a trial of it talks through. */
export interface LearnPlace {
  readonly appHome: string;
  readonly project: { readonly project_id: string; readonly root: string };
  readonly model: { readonly model_id: string; readonly provider_id: string };
  readonly trial: Trial;
}

/** A line of the learner is only good to know. What belongs to the line above it stands below its words, so that it can be copied. */
export const quietly =
  (output: Output, look: Look): Trial["note"] =>
  (text) =>
    output.note(look.quiet(text.startsWith("  ") ? text : `· ${text}`));

/** True when one of the two flags of learning is on for this model. Nothing is looked at while both are off. */
export function learningWanted(rows: readonly FeatureFlag[], modelId: string): boolean {
  return learningIsOn("corrections", modelId, rows) || learningIsOn("experience", modelId, rows);
}

/** A learner for this place, with the memory program that opens skills. The program ends with the use of the learner. `onTry` hears the lesson that is tried. */
export async function withLearner<T>(
  system: KernelClient,
  place: LearnPlace,
  use: (learner: Learner) => Promise<T>,
  onTry: (line: string) => void = () => undefined,
): Promise<T> {
  const skills = memoryProgram(place.appHome);
  try {
    return await use(await learnerFor(system, place, skills, onTry));
  } finally {
    await skills?.close();
  }
}

/** The learner of this program for one project and one model. It reads the flags as they are at this moment. */
async function learnerFor(
  system: KernelClient,
  place: LearnPlace,
  skills: SkillDesk | null,
  onTry: (line: string) => void,
): Promise<Learner> {
  const { appHome, project, model, trial } = place;
  const deps: LearnerDeps = {
    ...{ system, appHome, project, model, skills },
    originOf: (runId) => originOf(system, runId),
    redact: byForm,
    replay: roomFor({ appHome, system, project, model, trial }),
    beforeTries: ({ line, language }) => {
      onTry(line);
      for (const text of beforeLines(line, language, model)) trial.note(text);
    },
    ownFiles: async () =>
      (await readProject(project.root)).instructions.map(({ path, text }) => ({ path, text })),
    flags: await storedFlags(system),
  };
  return new Learner(deps);
}

/** Two tries, each with all its limits. */
const TRIES = 2;
const MINUTE = 60_000;

/** What a person hears before anything is tried: the lesson, how long it takes at most and what it costs, and how to end it. */
function beforeLines(line: string, language: Language, model: LearnPlace["model"]): string[] {
  const words = wordsIn(language).learn;
  const tokens = (TRIES * TRIAL_CAPS.max_tokens).toLocaleString(
    language === "el" ? "el-GR" : "en-US",
  );
  const minutes = (TRIES * TRIAL_CAPS.max_wall_ms) / MINUTE;
  const name = `${model.provider_id}/${model.model_id}`;
  return [words.heard, `  ${line}`, words.tries, words.costs(minutes, tokens, name), words.isFree];
}

/** A task that has its result, and what the person took back before it began. */
export interface TaskOver {
  readonly session_id: string;
  /** The words of the person. What is said about them is in their language. */
  readonly goal: string;
  readonly undone?: readonly string[] | undefined;
}

/**
 * When a task is over and told: the learner looks at its newest message. The task has its result, so whatever goes wrong here is one line
 * for the person and never an error of the task. `signal` ends only this.
 */
export async function learnAfter(
  kernel: { system(): Promise<KernelClient> },
  place: LearnPlace,
  { session_id, goal, undone }: TaskOver,
  signal: AbortSignal,
): Promise<void> {
  const { note, look } = place.trial;
  const language = languageIn(goal);
  let isWanted = false;
  let tried: string | null = null;
  try {
    const system = await kernel.system();
    isWanted = learningWanted(await storedFlags(system), place.model.model_id);
    if (!isWanted) return;
    const runs = await runsOf(system, session_id);
    const conversation = { runs, ...(undone === undefined ? {} : { undone }) };
    const watch = (learner: Learner) => learner.watch(conversation, signal);
    const learned = await withLearner(system, place, watch, (line) => {
      tried = line;
    });
    if (isWorthALine(learned)) for (const line of learnedLines(learned, look)) note(line);
  } catch (error) {
    const words = wordsIn(language).learn;
    if (signal.aborted) {
      note(words.stopped);
      if (tried !== null) for (const line of laterLines(tried, words)) note(line);
      return;
    }
    // intentionally ignored: whether learning is on could not be read, and the task that is over does not need it
    if (!isWanted) return;
    for (const line of brokeLines(words.broke, error, language)) note(line);
  }
}

/** Before a new run: what the person has taken back since the run that came before. A run begins also when nobody can say it. */
export async function takenBack(
  system: KernelClient,
  place: LearnPlace,
  { runId, goal }: { readonly runId: string; readonly goal: string },
): Promise<string[]> {
  if (!learningWanted(await storedFlags(system), place.model.model_id)) return [];
  try {
    return await withLearner(system, place, (learner) => learner.undoneBefore(runId));
  } catch (error) {
    const language = languageIn(goal);
    const lines = brokeLines(wordsIn(language).learn.brokeBefore, error, language);
    for (const line of lines) place.trial.note(line);
    return [];
  }
}

/** The words of the lesson, so that `learn` can take them again. A shell runs what stands between backticks, so they are not in it. */
const laterLines = (line: string, words: LearnWords): string[] => [
  words.tryLater,
  `  ${BRAND.command} learn '${line.replace(/[`'"]/g, "")}'`,
];

const languageIn = (text: string): Language => (/\p{Script=Greek}/u.test(text) ? "el" : "en");

const brokeLines = (what: string, error: unknown, language: Language): string[] => [
  what,
  wordsIn(language).learn.forReport(codeOf(error)),
];

/** The runs of one conversation, oldest first. The learner takes the newest ones from the end. */
export async function runsOf(system: KernelClient, session_id: string): Promise<string[]> {
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  // The kernel has them in their order, also those of the same moment.
  return runs.map((run) => run.run_id).reverse();
}

/** The origin of a run, as the list of its conversation has it. A run that is not in that list has none that is known. */
async function originOf(system: KernelClient, runId: string): Promise<string | null> {
  const { session_id } = await system.call("run.get", { run_id: runId });
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  return runs.find((run) => run.run_id === runId)?.origin_id ?? null;
}

/** An error that nobody expects has its code for a report. The other codes have a sentence that says it better. */
const WITH_CODE: ReadonlySet<LearnedCode> = new Set<LearnedCode>(["learning_failed", "proposed"]);

/** What came of a lesson, in the language of the person: the sentence, the text of the rule, and how to say yes to exactly that text. */
export function learnedLines(learned: Learned, { width }: Pick<Look, "width">): string[] {
  const { code, explanation, language, where, error, proposal } = learned;
  const words = wordsIn(language).learn;
  const lines = hung(explanation, width - 4).split("\n");
  if (where !== null && proposal === null) lines.push(words.isAt(where));
  if (error !== null && WITH_CODE.has(code)) lines.push(words.forReport(error));
  if (proposal === null) return lines;
  const { artifact_id, sha256, line, is_new, instead_of, kind } = proposal;
  const isSkill = kind === "skill";
  const title = is_new
    ? [words.newRule, words.newSkill][Number(isSkill)]
    : [words.changedRule, words.changedSkill][Number(isSkill)];
  lines.push(title ?? "", ...line.split("\n").map((one) => `  ${one}`));
  if (instead_of.length > 0) lines.push(words.insteadOf, ...instead_of.map((one) => `  ${one}`));
  lines.push(words.sayYes, `  ${BRAND.command} learn yes ${artifact_id} ${sha256}`);
  return lines;
}

/** Codes that are not worth a line after each run: nothing was asked, or nothing was there to look at. */
const QUIET: ReadonlySet<LearnedCode> = new Set([
  "learning_is_off",
  "not_of_a_person",
  "no_correction",
]);

/** Whether the answer after a run is worth a line. A run without a correction says nothing. */
export const isWorthALine = ({ code }: Learned): boolean => !QUIET.has(code);

/** Codes that say nothing was tried, so the command ends with a failed check. */
export const NOT_TRIED: ReadonlySet<LearnedCode> = new Set<LearnedCode>([
  "learning_failed",
  "no_room",
  "computer_busy",
  "budget_is_out",
]);
