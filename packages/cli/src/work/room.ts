/**
 * The place where a lesson is tried (D47): a copy of the project that is thrown away, and a run of its own in the kernel with the
 * origin `replay`. The run is put together by the same functions as any run (begin.ts, assemble.ts). It asks nobody: a question
 * that nobody answers is refused, and the refusal is marked, so the learner counts that command as the choice of the model.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import {
  type Artifact,
  Cancelled,
  type Files,
  type Replayer,
  type RunGrant,
  RuntimeError,
  recordedInKernel,
  roundsOf,
} from "@harness/runtime";
import { messageOf } from "../cause.ts";
import { findModel, readModels } from "../models/settings.ts";
import { storedParts } from "../parts/in-use.ts";
import type { Look } from "../show/look.ts";
import { PersonsWord } from "./approver.ts";
import { type WorkOptions, work } from "./assemble.ts";
import { begin, newRunId, TRIAL_SURFACE } from "./begin.ts";
import { fullCopy } from "./bring.ts";
import type { Caps } from "./budget.ts";
import { checksFor } from "./checks.ts";
import type { Copy } from "./copy.ts";
import { hookFoldersLive } from "./hook-places.ts";
import { type FoundProject, projectAt } from "./project.ts";
import { type ChosenModel, chooseModel, meet } from "./provider.ts";
import { chooseForRun, modelOfRun } from "./route.ts";
import { dropTrial, partsOf, sweepTrials, trialName } from "./trial-copy.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** What one try may use: 30,000 tokens, 12 turns and 5 minutes. The budget of the day and of the month is checked by the kernel. */
export const TRIAL_CAPS = {
  max_tokens: 30_000,
  max_turns: 12,
  max_wall_ms: 5 * 60_000,
  max_cost_usd: 0.25,
} as const satisfies Caps;

/** The surface of the command line that a trial needs: the environment, how it looks, and what it says while it works. */
export interface Trial {
  readonly env: Env;
  readonly look: Look;
  readonly note: (text: string) => void;
}

export interface RoomGiven {
  readonly appHome: string;
  readonly system: KernelClient;
  readonly project: { readonly project_id: string; readonly root: string };
  readonly trial: Trial;
}

/** What two tries need: the project with its commit, and the model of the run that went wrong with the limits of its privacy. */
export interface Ground {
  readonly project: FoundProject;
  readonly model: ChosenModel;
  readonly isLocalOnly: boolean;
}

/** Reads it, or says by the code of its error what is missing. It costs nothing, so it is asked before the person hears of a try. */
export async function groundOf(
  { system, appHome, project: { root }, trial }: RoomGiven,
  about: string,
): Promise<Ground> {
  const project = await projectAt(root, trial.env);
  if (!project.isGit || project.base === null)
    throw new RuntimeError("ERR_LEARN_ROOM", `${root} has no commit in git to copy`);
  const [{ contract }, name] = await Promise.all([
    system.call("run.get", { run_id: about }),
    modelOfRun(system, about),
  ]);
  const isLocalOnly = contract.privacy.local_only;
  const file = await readModels(appHome);
  // Another model makes other mistakes, so the one of now cannot stand in for the one that is gone.
  const isThere = name !== null && findModel(file.providers, name) !== null;
  const model = isThere ? chooseModel(file, name) : null;
  if (model === null || (isLocalOnly && !model.isLocal))
    throw new RuntimeError("ERR_LEARN_MODEL", `${name ?? "the model of this run"} is not set up`);
  return { project, model, isLocalOnly };
}

/**
 * The replayer of the learner. Each call is one try: a copy, a run of its own, and its record as the learner reads it. The parts
 * of the run are the store's, with the artifact of the try in place of its copy, so the two tries differ in that one artifact only.
 * The copy and its folder of parts are taken away at the end, also after an error or a stop.
 */
export function roomFor(given: RoomGiven): Replayer {
  return async ({ request, artifact, about }, signal) => {
    signal.throwIfAborted();
    const { appHome, system, trial } = given;
    const ground = await groundOf(given, about);
    const { root } = given.project;
    // The learner has the lock of this project's lessons, so what is there now is of a try that was killed.
    await sweepTrials(system, given.project);
    const name = trialName();
    const copy = await makeCopy(given, ground, name, signal);
    const parts = partsOf(root, name);
    const stop = new AbortController();
    const cancel = () => stop.abort(new Cancelled("user_cancelled"));
    if (signal.aborted) cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const grant = await startRun(given, ground, copy, request, stop.signal);
      await writePartsOf(parts, { system, appHome }, grant.run.run_id, artifact, stop.signal);
      const model = await meet(ground.model, stop.signal);
      const setup = await readProject(copy.project.ref.root);
      const own = await readOwn(appHome);
      // The live ones too: a guard whose folder is not there refuses every call, and then no try could show anything.
      const folders = await hookFoldersLive({ hasHome: true, system: async () => system }, appHome);
      const options: WorkOptions = {
        appHome,
        grant,
        model,
        setup: { ...setup, servers: [] },
        own: { ...own, servers: [] },
        hookFolders: folders,
        asking: {
          // A trial has no owner, and nobody sits at it: no answer can come from anybody (D47).
          owner: () => Promise.reject(new RuntimeError("ERR_LEARN_ROOM", "a trial has no owner")),
          sitting: null,
          look: trial.look,
          patienceMs: 0,
          word: new PersonsWord(),
          trial: true,
        },
        parts,
        note: unsaid,
        signal: stop.signal,
      };
      await work(options);
      signal.throwIfAborted();
      const [round] = await roundsOf(await recordedInKernel(system, grant.run.run_id));
      if (round === undefined)
        throw new RuntimeError("ERR_LEARN_REPLAY", "the trial did not begin");
      return round;
    } finally {
      signal.removeEventListener("abort", cancel);
      await dropTrial(root, name);
    }
  };
}

/**
 * Writes the parts that a run of the store would read, and in place of the store's copy of one artifact, its files as they are
 * given. A part that the store does not serve in this run is not written, as the run would not read it either.
 */
async function writePartsOf(
  folder: string,
  given: Pick<RoomGiven, "appHome" | "system">,
  runId: string,
  artifact: Artifact | null,
  signal: AbortSignal,
): Promise<void> {
  // A store without parts writes no file, and the run still needs the folder.
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const shelf = await storedParts(given.system, given.appHome, runId);
  for (const id of shelf.ids) {
    const part = await shelf.read(id);
    if (part !== null && part.sha256 !== null)
      await writeFiles(join(folder, id), part.files, signal);
  }
  if (artifact === null) return;
  await rm(join(folder, artifact.artifact_id), { recursive: true, force: true });
  await writeFiles(join(folder, artifact.artifact_id), artifact.files, signal);
}

async function writeFiles(folder: string, files: Files, signal: AbortSignal): Promise<void> {
  for (const [path, bytes] of files) {
    signal.throwIfAborted();
    await mkdir(dirname(join(folder, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(folder, path), bytes, { flag: "wx", mode: 0o600 });
  }
}

/** What the program notes for whoever sits before a run. Nobody sits before a try: what a person has to know of it is said before it. */
const unsaid = (): void => undefined;

/** The copy of the project from its commit. */
async function makeCopy(
  { appHome, trial }: RoomGiven,
  { project }: Ground,
  name: string,
  signal: AbortSignal,
): Promise<Copy> {
  signal.throwIfAborted();
  try {
    // What it could not bring, the checks of the try show: nobody sits before it.
    return (await fullCopy({ appHome, env: trial.env, signal }, project, name)).copy;
  } catch (error) {
    signal.throwIfAborted();
    throw new RuntimeError("ERR_LEARN_COPY", messageOf(error));
  }
}

/** The run is begun in the kernel with origin `replay`, in a conversation of its own that is not the person's. */
async function startRun(
  given: RoomGiven,
  { model, isLocalOnly }: Ground,
  copy: Copy,
  goal: string,
  signal: AbortSignal,
): Promise<RunGrant> {
  const { system, appHome } = given;
  const runId = newRunId();
  const chosen = await chooseForRun({
    system,
    appHome,
    file: await readModels(appHome),
    root: copy.project.ref.root,
    goal,
    changes: true,
    places: ["."],
    caps: TRIAL_CAPS,
    preference: "balanced",
    named: model.name,
    localOnly: isLocalOnly,
    wordBytes: 0,
    note: unsaid,
    signal,
  });
  return begin(system, {
    runId,
    project: copy.project,
    goal,
    mode: "accept_edits",
    chosen,
    hasServers: false,
    caps: TRIAL_CAPS,
    // No test of the project is run: the one check that a run without tests has is not required, so it decides nothing.
    checks: checksFor("accept_edits", [], null),
    scope: ["."],
    copy: { folder: copy.folder, branch: copy.branch, original: given.project.root },
    surface: TRIAL_SURFACE,
    origin: "replay",
  });
}
