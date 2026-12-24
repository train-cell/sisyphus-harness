/**
 * Learning from the words of the person (plan §9.2): what the learner needs from this program, and nothing more. After each run
 * it looks at the newest message of its conversation, before a new run it asks what the person has taken back, and `learn`
 * answers for the person. The learner decides what counts. What it proposes waits for the yes of the person (`learn yes`).
 */
import { readProject } from "@harness/importers";
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  type Conversation,
  type Learned,
  type LearnedCode,
  Learner,
  type LearnerDeps,
  learningIsOn,
  type ReplayPlace,
  type Room,
  RuntimeError,
  replayIn,
} from "@harness/runtime";
import { byForm } from "@harness/tools";
import { storedFlags } from "./flags.ts";

type FeatureFlag = Awaited<ReturnType<typeof storedFlags>>[number];

/** The project and the model that a lesson is about. */
export interface LearnPlace {
  readonly appHome: string;
  readonly project: { readonly project_id: string; readonly root: string };
  readonly model: { readonly model_id: string; readonly provider_id: string };
}

/** True when one of the two flags of learning is on for this model. Nothing is looked at while both are off. */
export function learningWanted(rows: readonly FeatureFlag[], modelId: string): boolean {
  return learningIsOn("corrections", modelId, rows) || learningIsOn("experience", modelId, rows);
}

/** The learner of this program for one project and one model. It reads the flags as they are at this moment. */
export async function learnerFor(system: KernelClient, place: LearnPlace): Promise<Learner> {
  const { project } = place;
  const deps: LearnerDeps = {
    system,
    appHome: place.appHome,
    project,
    model: place.model,
    originOf: (runId) => originOf(system, runId),
    redact: byForm,
    replay: replayIn(noRoom(project.root)),
    // The memory program that opens skills is not connected to this command line yet. Without it only rules are changed or made.
    skills: null,
    ownFiles: async () =>
      (await readProject(project.root)).instructions.map(({ path, text }) => ({ path, text })),
    flags: await storedFlags(system),
  };
  return new Learner(deps);
}

/** After a run: the learner looks at the newest message of its conversation. Nothing is looked at while no flag is on. */
export async function lookAfter(
  system: KernelClient,
  place: LearnPlace,
  conversation: Conversation,
  signal: AbortSignal,
): Promise<Learned | null> {
  if (!learningWanted(await storedFlags(system), place.model.model_id)) return null;
  return (await learnerFor(system, place)).watch(conversation, signal);
}

/** Before a new run: what the person has taken back since the run that came before. Nothing is looked at while no flag is on. */
export async function takenBack(
  system: KernelClient,
  place: LearnPlace,
  runId: string,
): Promise<string[]> {
  if (!learningWanted(await storedFlags(system), place.model.model_id)) return [];
  return (await learnerFor(system, place)).undoneBefore(runId);
}

/** The runs of one conversation, oldest first. The learner takes the newest ones from the end. */
export async function runsOf(system: KernelClient, session_id: string): Promise<string[]> {
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  return [...runs]
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((run) => run.run_id);
}

/** The origin of a run, as the list of its conversation has it. A run that is not in that list has none that is known. */
async function originOf(system: KernelClient, runId: string): Promise<string | null> {
  const { session_id } = await system.call("run.get", { run_id: runId });
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  return runs.find((run) => run.run_id === runId)?.origin_id ?? null;
}

/**
 * A replay runs a lesson in a copy of the project, inside the sandbox. This build has no such place yet, so a lesson is not
 * tried here: the learner notes that the replay failed, and nothing is proposed. The reason is in the answer.
 */
function noRoom(root: string): ReplayPlace {
  return {
    root,
    open: async (): Promise<Room> => {
      throw new RuntimeError(
        "ERR_LEARN_ROOM",
        "a lesson is tried in a copy of the project inside the sandbox, and this build has no such place yet",
      );
    },
  };
}

/** What came of a lesson in the words of the person: the sentence, where it was found, and the proposal with its yes. */
export function learnedLines({ explanation, where, error, proposal }: Learned): string[] {
  const lines = [explanation];
  if (where !== null) lines.push(`found in: ${where}`);
  if (error !== null) lines.push(`error: ${error}`);
  if (proposal !== null) {
    const { artifact_id, sha256, line, is_new, instead_of } = proposal;
    lines.push(`lesson: ${line}`);
    if (instead_of.length > 0) lines.push(`instead of: ${instead_of.join(" | ")}`);
    lines.push(`${is_new ? "new" : "changes"}: ${artifact_id} ${sha256}`);
    lines.push(`counts once you say yes: ${BRAND.command} learn yes ${artifact_id} ${sha256}`);
  }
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
