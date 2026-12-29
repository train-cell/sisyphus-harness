/**
 * Learning from the words of the person (plan §9.2): what the learner needs from this program, and nothing more. When a task is over
 * it looks at the newest message of its conversation, before a new run it asks what the person has taken back, and `learn`
 * answers for the person. The learner decides what counts. What it proposes waits for the yes of the person (`learn yes`).
 */
import type { ContractTypes, KernelClient } from "@harness/protocol";
import {
  Learner,
  type LearnerDeps,
  learningIsOn,
  lessonLock,
  locked,
  type SkillDesk,
} from "@harness/runtime";
import { byForm } from "@harness/tools";
import { wordsIn } from "../history/words.ts";
import { memoryProgram, SKILLS_FLAG } from "../parts/skill.ts";
import { isOn, storedFlags } from "./flags.ts";
import { handOverFirst } from "./hand-over.ts";
import {
  beforeLines,
  brokeLines,
  isWorthALine,
  languageIn,
  laterLines,
  learnedLines,
} from "./learn-lines.ts";
import { ownFiles } from "./own-files.ts";
import { groundOf, roomFor, type Trial } from "./room.ts";
import { sweepTrials } from "./trial-copy.ts";

type FeatureFlag = Awaited<ReturnType<typeof storedFlags>>[number];

/** The project, the model that worked last, whose flags count, and the surface that a trial talks through. */
export interface LearnPlace {
  readonly appHome: string;
  readonly project: { readonly project_id: string; readonly root: string };
  readonly model: { readonly model_id: string; readonly provider_id: string };
  readonly trial: Trial;
}

/** True when one of the two flags of learning is on for this model. Nothing is looked at while both are off. */
export function learningWanted(rows: readonly FeatureFlag[], modelId: string): boolean {
  return learningIsOn("corrections", modelId, rows) || learningIsOn("experience", modelId, rows);
}

/**
 * A learner for this place, with the memory program that opens skills. The program ends with the use of the learner. `onTry` hears the
 * lesson when it is tried.
 */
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
  const room = { appHome, system, project, trial };
  const flags = await storedFlags(system);
  const deps: LearnerDeps = {
    ...{ system, appHome, project, model, skills, flags },
    readsSkills: isOn(SKILLS_FLAG.flag_id, model.model_id, flags),
    originOf: (runId) => originOf(system, runId),
    redact: byForm,
    replay: roomFor(room),
    beforeTries: async (lesson) => {
      const ground = await groundOf(room, lesson.about);
      onTry(lesson.line);
      for (const text of beforeLines(lesson, ground)) trial.note(text);
    },
    ownFiles: () => ownFiles(appHome, project.root),
  };
  return new Learner(deps);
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
    await sweep(system, place, signal);
    const runs = await runsOf(system, session_id);
    const conversation = { runs, ...(undone === undefined ? {} : { undone }) };
    const watch = (learner: Learner) => learner.watch(conversation, signal);
    const learned = await withLearner(system, place, watch, (line) => {
      tried = line;
    });
    if (isWorthALine(learned)) for (const line of learnedLines(learned, look)) note(line);
    // The words of the proposal stand on the screen, and from now on the lesson is found without them too.
    const io = { env: place.trial.env, interrupted: signal };
    await handOverFirst(system, place.appHome, learned, io);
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

/** What a try has left whose program was killed goes with the next task, also when that one teaches nothing. */
async function sweep(
  system: KernelClient,
  { project }: LearnPlace,
  signal: AbortSignal,
): Promise<void> {
  const name = lessonLock(project.project_id);
  // intentionally ignored: another try is at work now, or what is left cannot be taken away yet, and the next task looks again
  await locked(system, name, signal, () => sweepTrials(system, project), 0).catch(() => undefined);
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

/** The runs of one conversation, oldest first. The learner takes the newest ones from the end. */
export async function runsOf(system: KernelClient, session_id: string): Promise<string[]> {
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  // The kernel has them in their order, also those of the same moment.
  return runs.map((run) => run.run_id).reverse();
}

/** The origin of a run, as the list of its conversation has it. A run that is not in that list has none that is known. */
export async function originOf(
  system: Pick<KernelClient, "call">,
  runId: string,
): Promise<ContractTypes["OriginId"] | null> {
  const { session_id } = await system.call("run.get", { run_id: runId });
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  return runs.find((run) => run.run_id === runId)?.origin_id ?? null;
}
